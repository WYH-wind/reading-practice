-- v1.6：文章文件夹分类（左侧文件夹侧栏 + 拖拽归类）
CREATE TABLE IF NOT EXISTS folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
ALTER TABLE articles ADD COLUMN folder_id TEXT;
CREATE INDEX IF NOT EXISTS idx_articles_folder ON articles(folder_id);
