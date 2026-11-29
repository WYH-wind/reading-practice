use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode},
    Column, Row, SqlitePool, TypeInfo, ValueRef,
};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tokio::sync::Mutex;

pub struct Store(pub Mutex<Option<SqlitePool>>);
const TABLES: [&str; 8] = [
    "folders",
    "articles",
    "notes",
    "vocabulary",
    "vocab_sources",
    "review_logs",
    "activity_events",
    "article_revisions",
];
fn columns() -> Map<String, Value> {
    serde_json::from_str(include_str!("../../src/db/schema-columns.json")).unwrap()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn open_database(path: &Path) -> Result<SqlitePool, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(10));
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(err)?;
    let exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='articles'",
    )
    .fetch_one(&pool)
    .await
    .map_err(err)?;
    let upgraded: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('articles') WHERE name='revision'",
    )
    .fetch_one(&pool)
    .await
    .map_err(err)?;
    // VACUUM INTO is a consistent SQLite snapshot, including uncheckpointed WAL data.
    if exists > 0 && upgraded == 0 {
        let backups = path.parent().unwrap().join("backups");
        std::fs::create_dir_all(&backups).map_err(err)?;
        let name = backups.join(format!(
            "pre-v2-{}.sqlite",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(err)?
                .as_nanos()
        ));
        sqlx::query("VACUUM INTO ?")
            .bind(name.to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .map_err(err)?;
    }
    let mut tx = pool.begin().await.map_err(err)?;
    if exists == 0 {
        for statement in include_str!("../migrations/0001_init.sql").split(';') {
            if !statement.trim().is_empty() {
                sqlx::query(statement)
                    .execute(&mut *tx)
                    .await
                    .map_err(err)?;
            }
        }
    }
    for (table, column, migration) in [
        (
            "articles",
            "subtitle",
            include_str!("../migrations/0002_add_subtitle.sql"),
        ),
        (
            "vocabulary",
            "fsrs_card",
            include_str!("../migrations/0003_fsrs_review.sql"),
        ),
        (
            "articles",
            "folder_id",
            include_str!("../migrations/0004_folders.sql"),
        ),
        (
            "articles",
            "revision",
            include_str!("../migrations/0005_reliable_learning.sql"),
        ),
        (
            "articles",
            "kind",
            include_str!("../migrations/0006_article_kind.sql"),
        ),
    ] {
        let present: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name=?"
        ))
        .bind(column)
        .fetch_one(&mut *tx)
        .await
        .map_err(err)?;
        if present == 0 {
            for statement in migration.split(';') {
                if !statement.trim().is_empty() {
                    sqlx::query(statement)
                        .execute(&mut *tx)
                        .await
                        .map_err(err)?;
                }
            }
        }
    }
    tx.commit().await.map_err(err)?;
    Ok(pool)
}
async fn pool(app: &tauri::AppHandle, state: &Store) -> Result<SqlitePool, String> {
    let mut guard = state.0.lock().await;
    if guard.is_none() {
        // Same location as tauri-plugin-sql's existing sqlite:reading.db.
        let path = app.path().app_config_dir().map_err(err)?.join("reading.db");
        *guard = Some(open_database(&path).await?);
    }
    Ok(guard.as_ref().unwrap().clone())
}
#[derive(Serialize)]
pub struct Loaded {
    data: Value,
    revision: i64,
}

async fn load(pool: &SqlitePool) -> Result<Loaded, String> {
    let mut tx = pool.begin().await.map_err(err)?;
    let revision: i64 = sqlx::query_scalar("SELECT revision FROM data_meta WHERE id=1")
        .fetch_one(&mut *tx)
        .await
        .map_err(err)?;
    let mut data = Map::new();
    data.insert("version".into(), json!(2));
    data.insert("exportedAt".into(), json!("2026-01-01T00:00:00.000Z"));
    for table in TABLES {
        let rows = sqlx::query(&format!("SELECT * FROM {table}"))
            .fetch_all(&mut *tx)
            .await
            .map_err(err)?;
        let mut values = Vec::with_capacity(rows.len());
        for row in rows {
            let mut value = Map::new();
            for col in row.columns() {
                let raw = row.try_get_raw(col.ordinal()).map_err(err)?;
                let v = if raw.is_null() {
                    Value::Null
                } else if raw.type_info().name() == "INTEGER" {
                    json!(row.try_get::<i64, _>(col.ordinal()).map_err(err)?)
                } else {
                    json!(row.try_get::<String, _>(col.ordinal()).map_err(err)?)
                };
                value.insert(col.name().into(), v);
            }
            values.push(Value::Object(value));
        }
        data.insert(table.into(), Value::Array(values));
    }
    tx.commit().await.map_err(err)?;
    Ok(Loaded {
        data: Value::Object(data),
        revision,
    })
}
#[tauri::command]
pub async fn store_load(
    app: tauri::AppHandle,
    state: tauri::State<'_, Store>,
) -> Result<Loaded, String> {
    let db = pool(&app, &state).await?;
    load(&db).await
}

#[derive(Deserialize, Clone)]
pub struct Change {
    table: String,
    row: Map<String, Value>,
    deleted: bool,
}
fn validate_change(c: &Change, cols: &Map<String, Value>) -> Result<Vec<String>, String> {
    let allowed = cols
        .get(&c.table)
        .and_then(Value::as_array)
        .ok_or("不允许访问此数据表")?;
    let names: Vec<String> = allowed
        .iter()
        .filter_map(Value::as_str)
        .map(String::from)
        .collect();
    if c.row.keys().any(|k| !names.contains(k)) {
        return Err("包含未支持的字段".into());
    }
    if c.row
        .values()
        .any(|v| !v.is_null() && !v.is_string() && !v.is_i64())
    {
        return Err("字段类型不支持".into());
    }
    for key in if c.table == "vocab_sources" {
        vec!["vocab_id", "note_id"]
    } else {
        vec!["id"]
    } {
        let id = c
            .row
            .get(key)
            .and_then(Value::as_str)
            .ok_or("缺少数据标识")?;
        if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
            return Err("数据标识无效".into());
        }
    }
    if !c.deleted && names.iter().any(|n| !c.row.contains_key(n)) {
        return Err("缺少数据字段".into());
    }
    Ok(names)
}
async fn commit(pool: &SqlitePool, expected: i64, mut changes: Vec<Change>) -> Result<i64, String> {
    if changes.len() > 500_000 {
        return Err("一次写入过大".into());
    }
    let cols = columns();
    for c in &changes {
        validate_change(c, &cols)?;
    }
    // Children delete first; parents insert first. All operations use this one transaction.
    changes.sort_by_key(|c| {
        let index = TABLES.iter().position(|t| *t == c.table).unwrap();
        if c.deleted {
            7 - index
        } else {
            8 + index
        }
    });
    let mut tx = pool.begin().await.map_err(err)?;
    let result = sqlx::query("UPDATE data_meta SET revision=revision+1 WHERE id=1 AND revision=?")
        .bind(expected)
        .execute(&mut *tx)
        .await
        .map_err(err)?;
    if result.rows_affected() != 1 {
        return Err("数据已在其他窗口更新，请重试；当前修改尚未保存".into());
    }
    for c in changes {
        let names = validate_change(&c, &cols)?;
        if c.deleted {
            let keys = if c.table == "vocab_sources" {
                vec!["vocab_id", "note_id"]
            } else {
                vec!["id"]
            };
            let sql = format!(
                "DELETE FROM {} WHERE {}",
                c.table,
                keys.iter()
                    .map(|k| format!("{k}=?"))
                    .collect::<Vec<_>>()
                    .join(" AND ")
            );
            let mut query = sqlx::query(&sql);
            for key in keys {
                query = query.bind(c.row.get(key).and_then(Value::as_str));
            }
            query.execute(&mut *tx).await.map_err(err)?;
        } else {
            let keys = if c.table == "vocab_sources" {
                "vocab_id,note_id"
            } else {
                "id"
            };
            let updates = names
                .iter()
                .filter(|n| n.as_str() != "id")
                .map(|n| format!("{n}=excluded.{n}"))
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "INSERT INTO {} ({}) VALUES ({}) ON CONFLICT ({}) DO UPDATE SET {}",
                c.table,
                names.join(","),
                vec!["?"; names.len()].join(","),
                keys,
                updates
            );
            let mut query = sqlx::query(&sql);
            for name in names {
                match c.row.get(&name).unwrap_or(&Value::Null) {
                    Value::String(v) => {
                        query = query.bind(v.clone());
                    }
                    Value::Number(v) => {
                        query = query.bind(v.as_i64());
                    }
                    _ => {
                        query = query.bind(Option::<String>::None);
                    }
                }
            }
            query.execute(&mut *tx).await.map_err(err)?;
        }
    }
    let violations = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(&mut *tx)
        .await
        .map_err(err)?;
    if !violations.is_empty() {
        return Err("数据引用校验失败，已取消本次写入".into());
    }
    tx.commit().await.map_err(err)?;
    Ok(expected + 1)
}
#[tauri::command]
pub async fn store_commit(
    app: tauri::AppHandle,
    state: tauri::State<'_, Store>,
    expected_revision: i64,
    changes: Vec<Change>,
) -> Result<i64, String> {
    let db = pool(&app, &state).await?;
    commit(&db, expected_revision, changes).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn upgrading_legacy_database_keeps_rows_and_creates_consistent_backup() {
        let root = std::env::temp_dir().join(format!(
            "reading-upgrade-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("reading.db");
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        for script in [
            include_str!("../migrations/0001_init.sql"),
            include_str!("../migrations/0002_add_subtitle.sql"),
            include_str!("../migrations/0003_fsrs_review.sql"),
            include_str!("../migrations/0004_folders.sql"),
        ] {
            for statement in script.split(';') {
                if !statement.trim().is_empty() {
                    sqlx::query(statement).execute(&db).await.unwrap();
                }
            }
        }
        sqlx::query("INSERT INTO articles(id,title,content,status,word_count,created_at,updated_at) VALUES ('legacy','Kept','<p>Original</p>','new',1,'2026-11-07T00:00:00Z','2026-11-07T00:00:00Z')").execute(&db).await.unwrap();
        db.close().await;
        let upgraded = open_database(&path).await.unwrap();
        let loaded = load(&upgraded).await.unwrap();
        assert_eq!(loaded.data["articles"][0]["title"], "Kept");
        assert_eq!(loaded.data["articles"][0]["revision"], 1);
        assert_eq!(loaded.data["articles"][0]["kind"], "article");
        let backups = std::fs::read_dir(root.join("backups"))
            .unwrap()
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), 1);
        upgraded.close().await;
        let _ = std::fs::remove_dir_all(root);
    }
    #[tokio::test]
    async fn rejected_batch_rolls_back_and_revision_is_optimistic() {
        let path = std::env::temp_dir().join(format!(
            "reading-test-{}.db",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let pool = open_database(&path).await.unwrap();
        let good=Change{table:"folders".into(),row:serde_json::from_value(json!({"id":"folder-a","name":"test","sort_order":0,"created_at":"2026-11-07T00:00:00Z","updated_at":"2026-11-07T00:00:00Z","deleted_at":null})).unwrap(),deleted:false};
        let mut bad = good.clone();
        bad.row.insert("id".into(), json!("folder-b"));
        bad.row.insert("name".into(), Value::Null);
        assert!(commit(&pool, 0, vec![good.clone(), bad]).await.is_err());
        assert_eq!(load(&pool).await.unwrap().revision, 0);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM folders")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
        assert_eq!(commit(&pool, 0, vec![good.clone()]).await.unwrap(), 1);
        assert!(commit(&pool, 0, vec![good]).await.is_err());
        pool.close().await;
        let _ = std::fs::remove_file(path);
    }
}
