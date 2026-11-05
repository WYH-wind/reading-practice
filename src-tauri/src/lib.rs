use std::fs;
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_sql::{Migration, MigrationKind};

/// 备份导出：把文本写入用户选择的路径（配合 dialog 插件）
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|e| e.to_string())
}

/// 备份导入：读取用户选择的文件
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// v1.4 每日快照（设计方案 11.4）：全量 JSON 写入 app_data/backups/snapshot-{unix秒}.json，
/// 滚动保留最近 7 份；返回文件名。
#[tauri::command]
fn snapshot_backup(app: tauri::AppHandle, contents: String) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backups");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    let name = format!("snapshot-{}.json", secs);
    fs::write(dir.join(&name), contents).map_err(|e| e.to_string())?;

    let mut snaps: Vec<(u64, std::path::PathBuf)> = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let fname = entry.file_name().to_string_lossy().to_string();
        if let Some(num) = fname
            .strip_prefix("snapshot-")
            .and_then(|s| s.strip_suffix(".json"))
            .and_then(|s| s.parse::<u64>().ok())
        {
            snaps.push((num, entry.path()));
        }
    }
    snaps.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in snaps.iter().skip(7) {
        let _ = fs::remove_file(path);
    }
    Ok(name)
}

#[derive(serde::Serialize)]
struct SnapshotInfo {
    name: String,
    secs: u64,
    size: u64,
}

/// 列出快照（设置页恢复入口），新→旧
#[tauri::command]
fn list_backups(app: tauri::AppHandle) -> Result<Vec<SnapshotInfo>, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backups");
    let mut out: Vec<SnapshotInfo> = Vec::new();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(out), // 目录尚不存在 = 还没有快照
    };
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().to_string();
        if let Some(num) = fname
            .strip_prefix("snapshot-")
            .and_then(|s| s.strip_suffix(".json"))
            .and_then(|s| s.parse::<u64>().ok())
        {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(SnapshotInfo { name: fname, secs: num, size });
        }
    }
    out.sort_by(|a, b| b.secs.cmp(&a.secs));
    Ok(out)
}

/// 读取快照内容（恢复用）；只接受 snapshot-*.json 文件名，防路径穿越
#[tauri::command]
fn read_backup(app: tauri::AppHandle, name: String) -> Result<String, String> {
    if name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err("非法文件名".into());
    }
    if !name.starts_with("snapshot-") || !name.ends_with(".json") {
        return Err("非法文件名".into());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backups");
    fs::read_to_string(dir.join(name)).map_err(|e| e.to_string())
}

/// 点词发音进程状态：保留最近一次 `say` 子进程，连续点词先杀旧进程，避免多路叠声
struct SpeakState(Mutex<Option<Child>>);

#[derive(serde::Serialize)]
struct SayVoice {
    name: String,
    locale: String,
    /// 0=compact 1=enhanced 2=premium（`say -v ?` 名字自带 "(Premium)"/"(Enhanced)" 后缀）
    quality: u8,
}

/// 整蛊语音 + 古董 MacinTalk 机器人语音：读单词毫无用处，从列表剔除。
const NOVELTY_VOICES: &[&str] = &[
    "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester",
    "Junior", "Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox",
    "Fred", "Kathy", "Ralph", "Agnes", "Bruce", "Vicki", "Victoria",
];

/// Eloquence 多语变体家族（Eddy (英语（美国）) 等，机器味重），按名字前缀剔除。
const NOVELTY_FAMILIES: &[&str] = &["Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Sandy", "Shelley", "Rocko"];

fn voice_quality(name: &str) -> u8 {
    if name.contains("Premium") {
        2
    } else if name.contains("Enhanced") || name.contains("增强") {
        1
    } else {
        0
    }
}

/// 「标准英语人声」过滤：仅 en_* 区域 + 剔除整蛊/机器人/Eloquence 变体。
fn is_standard_voice(v: &SayVoice) -> bool {
    if !v.locale.starts_with("en") {
        return false;
    }
    if NOVELTY_VOICES.iter().any(|n| v.name == *n) {
        return false;
    }
    !NOVELTY_FAMILIES
        .iter()
        .any(|f| v.name == *f || v.name.starts_with(&format!("{f} (")) || v.name.starts_with(&format!("{f}（")))
}

/// 美音 > 英音 > 其他英语；用于展示排序与自动挑选。
fn accent_rank(locale: &str) -> u8 {
    match locale {
        "en_US" => 0,
        "en_GB" => 1,
        _ => 2,
    }
}

fn standard_voices_sorted() -> Vec<SayVoice> {
    let mut list: Vec<SayVoice> = parse_say_voices().into_iter().filter(is_standard_voice).collect();
    list.sort_by(|a, b| {
        b.quality
            .cmp(&a.quality)
            .then(accent_rank(&a.locale).cmp(&accent_rank(&b.locale)))
            .then(a.name.cmp(&b.name))
    });
    list
}

/// 解析 `say -v ?` 输出（macOS 已装语音）。行形如「Samantha            en_US    # …」，
/// 名字与区域码间以多空格分隔；名字本身可含空格（如 Bad News），故取 `#` 前的最后一个 token 作区域码。
fn parse_say_voices() -> Vec<SayVoice> {
    let out = match Command::new("say").arg("-v").arg("?").output() {
        Ok(o) => o,
        Err(_) => return Vec::new(),
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let mut voices = Vec::new();
    for line in text.lines() {
        let Some(head) = line.split('#').next() else { continue };
        let head = head.trim_end();
        let Some(sp) = head.rfind(char::is_whitespace) else { continue };
        let (name, locale) = (head[..sp].trim(), head[sp..].trim());
        if name.is_empty() || !locale.chars().all(|c| c.is_ascii_alphabetic() || c == '_' || c == '-') {
            continue;
        }
        voices.push(SayVoice {
            name: name.to_string(),
            locale: locale.to_string(),
            quality: voice_quality(name),
        });
    }
    voices
}

/// 未配置语音时的默认选择：发音品质 premium > enhanced > compact，同档内美音 > 英音 > 其他英语，
/// 避免中文系统默认语音读英文。结果缓存，只查一次 `say -v ?`。
fn default_english_voice() -> Option<String> {
    static CACHE: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    CACHE
        .get_or_init(|| {
            // compact 档仍需按名字挑（此档无质量后缀）：Samantha 是 macOS 默认美音，最"标准"。
            const COMPACT_PREFERRED: &[&str] = &["Samantha", "Ava", "Zoe", "Allison", "Susan", "Daniel", "Karen", "Moira", "Tessa", "Fiona"];
            let voices = parse_say_voices();
            let standard: Vec<&SayVoice> = voices.iter().filter(|v| is_standard_voice(v)).collect();
            let best = |want_quality: u8| {
                standard
                    .iter()
                    .find(|v| v.quality == want_quality && v.locale == "en_US")
                    .or_else(|| standard.iter().find(|v| v.quality == want_quality && v.locale.starts_with("en")))
                    .map(|v| v.name.clone())
            };
            let chosen = best(2)
                .or_else(|| best(1))
                .or_else(|| {
                    COMPACT_PREFERRED
                        .iter()
                        .find_map(|p| standard.iter().find(|v| &v.name == p).map(|v| v.name.clone()))
                })
                .or_else(|| standard.iter().find(|v| v.locale == "en_US").map(|v| v.name.clone()))
                .or_else(|| standard.iter().find(|v| v.locale.starts_with("en")).map(|v| v.name.clone()));
            if chosen.is_none() {
                eprintln!("say: 未找到英文语音，回退系统默认");
            }
            chosen
        })
        .clone()
}

/// v1.4 点词发音（设计方案 11.8）：macOS 本地 `say`，零成本离线。
/// v1.6：支持指定语音与语速（wpm，0=默认）；未指定语音时自动挑英文语音。
#[tauri::command]
fn speak_text(
    text: String,
    voice: Option<String>,
    rate: Option<f64>,
    state: tauri::State<'_, SpeakState>,
) -> Result<(), String> {
    let mut args: Vec<String> = Vec::new();
    let chosen = voice
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .or_else(default_english_voice);
    if let Some(v) = chosen {
        args.push("-v".into());
        args.push(v);
    }
    if let Some(r) = rate {
        if r > 0.0 {
            args.push("-r".into());
            args.push(format!("{}", r.round() as i64));
        }
    }
    args.push(text);
    {
        let mut prev = state.0.lock().map_err(|e| e.to_string())?;
        if let Some(old) = prev.as_mut() {
            let _ = old.kill();
            let _ = old.wait();
        }
        *prev = None;
    }
    let child = Command::new("say")
        .args(&args)
        .spawn()
        .map_err(|e| e.to_string())?;
    *state.0.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

/// v1.6 设置页「查词发音」：仅列出标准英语人声（premium/enhanced 排前）。
/// 高品质语音在 系统设置 → 辅助功能 → 朗读内容 → 管理语音 下载后自动出现。
#[tauri::command]
fn list_say_voices() -> Result<Vec<SayVoice>, String> {
    Ok(standard_voices_sorted())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(
                    "sqlite:reading.db",
                    vec![
                        Migration {
                            version: 1,
                            description: "init_schema".into(),
                            sql: include_str!("../migrations/0001_init.sql").into(),
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 2,
                            description: "add_subtitle".into(),
                            sql: include_str!("../migrations/0002_add_subtitle.sql").into(),
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 3,
                            description: "fsrs_review".into(),
                            sql: include_str!("../migrations/0003_fsrs_review.sql").into(),
                            kind: MigrationKind::Up,
                        },
                        Migration {
                            version: 4,
                            description: "folders".into(),
                            sql: include_str!("../migrations/0004_folders.sql").into(),
                            kind: MigrationKind::Up,
                        },
                    ],
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .manage(SpeakState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            write_text_file,
            read_text_file,
            snapshot_backup,
            list_backups,
            read_backup,
            speak_text,
            list_say_voices
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
