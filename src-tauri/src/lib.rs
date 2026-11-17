mod ai;
mod desktop;
mod store;
use std::process::{Child, Command};
use std::sync::Mutex;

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
    "Albert",
    "Bad News",
    "Bahh",
    "Bells",
    "Boing",
    "Bubbles",
    "Cellos",
    "Good News",
    "Jester",
    "Junior",
    "Organ",
    "Superstar",
    "Trinoids",
    "Whisper",
    "Wobble",
    "Zarvox",
    "Fred",
    "Kathy",
    "Ralph",
    "Agnes",
    "Bruce",
    "Vicki",
    "Victoria",
];

/// Eloquence 多语变体家族（Eddy (英语（美国）) 等，机器味重），按名字前缀剔除。
const NOVELTY_FAMILIES: &[&str] = &[
    "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Sandy", "Shelley", "Rocko",
];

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
    !NOVELTY_FAMILIES.iter().any(|f| {
        v.name == *f
            || v.name.starts_with(&format!("{f} ("))
            || v.name.starts_with(&format!("{f}（"))
    })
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
    let mut list: Vec<SayVoice> = parse_say_voices()
        .into_iter()
        .filter(is_standard_voice)
        .collect();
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
        let Some(head) = line.split('#').next() else {
            continue;
        };
        let head = head.trim_end();
        let Some(sp) = head.rfind(char::is_whitespace) else {
            continue;
        };
        let (name, locale) = (head[..sp].trim(), head[sp..].trim());
        if name.is_empty()
            || !locale
                .chars()
                .all(|c| c.is_ascii_alphabetic() || c == '_' || c == '-')
        {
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
            const COMPACT_PREFERRED: &[&str] = &[
                "Samantha", "Ava", "Zoe", "Allison", "Susan", "Daniel", "Karen", "Moira", "Tessa",
                "Fiona",
            ];
            let voices = parse_say_voices();
            let standard: Vec<&SayVoice> = voices.iter().filter(|v| is_standard_voice(v)).collect();
            let best = |want_quality: u8| {
                standard
                    .iter()
                    .find(|v| v.quality == want_quality && v.locale == "en_US")
                    .or_else(|| {
                        standard
                            .iter()
                            .find(|v| v.quality == want_quality && v.locale.starts_with("en"))
                    })
                    .map(|v| v.name.clone())
            };
            let chosen = best(2)
                .or_else(|| best(1))
                .or_else(|| {
                    COMPACT_PREFERRED.iter().find_map(|p| {
                        standard
                            .iter()
                            .find(|v| &v.name == p)
                            .map(|v| v.name.clone())
                    })
                })
                .or_else(|| {
                    standard
                        .iter()
                        .find(|v| v.locale == "en_US")
                        .map(|v| v.name.clone())
                })
                .or_else(|| {
                    standard
                        .iter()
                        .find(|v| v.locale.starts_with("en"))
                        .map(|v| v.name.clone())
                });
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
    if text.len() > 5000 {
        return Err("朗读内容过长".into());
    }
    args.push("--".into());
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
        .plugin(tauri_plugin_dialog::init())
        .manage(SpeakState(Mutex::new(None)))
        .manage(store::Store(tokio::sync::Mutex::new(None)))
        .manage(ai::AiState(tokio::sync::Mutex::new(
            ai::AiRequests::default(),
        )))
        .invoke_handler(tauri::generate_handler![
            store::store_load,
            store::store_commit,
            desktop::save_text_dialog,
            desktop::save_binary_dialog,
            desktop::read_text_dialog,
            desktop::snapshot_backup,
            desktop::list_backups,
            desktop::read_backup,
            ai::ai_key_set,
            ai::ai_key_status,
            ai::ai_stream,
            ai::ai_cancel,
            speak_text,
            list_say_voices
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
