fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "store_load",
            "store_commit",
            "save_text_dialog",
            "save_binary_dialog",
            "read_text_dialog",
            "snapshot_backup",
            "list_backups",
            "read_backup",
            "speak_text",
            "list_say_voices",
            "ai_key_set",
            "ai_key_status",
            "ai_stream",
            "ai_cancel",
        ]),
    ))
    .expect("Failed to build application permissions");
}
