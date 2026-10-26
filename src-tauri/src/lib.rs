use std::fs;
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

/// v1.4 点词发音（设计方案 11.8）：macOS 本地 `say`，零成本离线
#[tauri::command]
fn speak_text(text: String) -> Result<(), String> {
    std::process::Command::new("say")
        .arg(&text)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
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
                    ],
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            write_text_file,
            read_text_file,
            snapshot_backup,
            list_backups,
            read_backup,
            speak_text
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
