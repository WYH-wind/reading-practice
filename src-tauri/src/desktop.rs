use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

pub fn atomic_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let temp = path.with_extension(format!(
        "tmp-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
    ));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|e| e.to_string())?;
        file.write_all(contents)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        fs::rename(&temp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
fn backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|p| p.join("backups"))
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn save_text_dialog(
    app: tauri::AppHandle,
    default_name: String,
    contents: String,
) -> Result<bool, String> {
    if default_name.contains(['/', '\\'])
        || default_name.len() > 180
        || contents.len() > 50 * 1024 * 1024
    {
        return Err("文件名称或大小不符合要求".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = app
            .dialog()
            .file()
            .set_file_name(&default_name)
            .blocking_save_file();
        match path {
            None => Ok(false),
            Some(p) => {
                let p = p.into_path().map_err(|e| e.to_string())?;
                atomic_write(&p, contents.as_bytes())?;
                Ok(true)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn save_binary_dialog(
    app: tauri::AppHandle,
    default_name: String,
    contents: Vec<u8>,
) -> Result<bool, String> {
    if default_name.contains(['/', '\\'])
        || default_name.len() > 180
        || contents.len() > 50 * 1024 * 1024
    {
        return Err("文件名称或大小不符合要求".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        match app
            .dialog()
            .file()
            .set_file_name(&default_name)
            .blocking_save_file()
        {
            None => Ok(false),
            Some(p) => {
                let path = p.into_path().map_err(|e| e.to_string())?;
                atomic_write(&path, &contents)?;
                Ok(true)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(serde::Serialize)]
pub struct Picked {
    name: String,
    contents: String,
}
#[tauri::command]
pub async fn read_text_dialog(app: tauri::AppHandle) -> Result<Option<Picked>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = app
            .dialog()
            .file()
            .add_filter("阅读资料", &["json", "txt", "md"])
            .blocking_pick_file();
        if let Some(p) = path {
            let path = p.into_path().map_err(|e| e.to_string())?;
            if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 50 * 1024 * 1024 {
                return Err("文件超过 50MB".into());
            }
            let contents = fs::read_to_string(&path).map_err(|e| e.to_string())?;
            Ok(Some(Picked {
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into(),
                contents,
            }))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(serde::Serialize)]
pub struct SnapshotInfo {
    name: String,
    secs: u64,
    size: u64,
}
#[tauri::command]
pub fn snapshot_backup(
    app: tauri::AppHandle,
    contents: String,
    protected: Option<bool>,
) -> Result<String, String> {
    if contents.len() > 50 * 1024 * 1024 {
        return Err("快照超过 50MB".into());
    }
    let data: serde_json::Value = serde_json::from_str(&contents).map_err(|e| e.to_string())?;
    if !data["articles"].is_array() || !data["notes"].is_array() {
        return Err("快照数据无效".into());
    }
    let dir = backup_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let name = format!(
        "{}-{}.json",
        if protected.unwrap_or(false) {
            "restore-point"
        } else {
            "snapshot"
        },
        stamp
    );
    atomic_write(&dir.join(&name), contents.as_bytes())?;
    let mut snaps = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter(|e| {
            e.file_name().to_string_lossy().starts_with("snapshot-")
                && e.path().extension().is_some_and(|e| e == "json")
        })
        .collect::<Vec<_>>();
    snaps.sort_by_key(|e| std::cmp::Reverse(e.metadata().and_then(|m| m.modified()).ok()));
    for e in snaps.into_iter().skip(7) {
        let _ = fs::remove_file(e.path());
    }
    Ok(name)
}
#[tauri::command]
pub fn list_backups(app: tauri::AppHandle) -> Result<Vec<SnapshotInfo>, String> {
    let dir = backup_dir(&app)?;
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    for e in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if (name.starts_with("snapshot-") || name.starts_with("restore-point-"))
            && name.ends_with(".json")
        {
            let m = e.metadata().map_err(|e| e.to_string())?;
            out.push(SnapshotInfo {
                name,
                secs: m
                    .modified()
                    .map_err(|e| e.to_string())?
                    .duration_since(UNIX_EPOCH)
                    .map_err(|e| e.to_string())?
                    .as_secs(),
                size: m.len(),
            });
        }
    }
    out.sort_by_key(|s| std::cmp::Reverse(s.secs));
    Ok(out)
}
#[tauri::command]
pub fn read_backup(app: tauri::AppHandle, name: String) -> Result<String, String> {
    if name.contains(['/', '\\'])
        || name.contains("..")
        || !name.ends_with(".json")
        || !(name.starts_with("snapshot-") || name.starts_with("restore-point-"))
    {
        return Err("非法快照名称".into());
    }
    let path = backup_dir(&app)?.join(&name);
    let root = backup_dir(&app)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if path.canonicalize().map_err(|e| e.to_string())?.parent() != Some(root.as_path()) {
        return Err("快照路径超出允许范围".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn atomic_file_is_complete() {
        let path = std::env::temp_dir().join(format!(
            "reading-atomic-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        atomic_write(&path, b"old").unwrap();
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let _ = fs::remove_file(path);
    }
}
