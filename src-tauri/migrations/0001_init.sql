-- v1.2 数据模型：全表 UUID 主键 + updated_at + 软删除（deleted_at），为 M5 多端同步预留

CREATE TABLE IF NOT EXISTS articles (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  content     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new',      -- new=未学 / learned=已学（手动标记，可取消）
  word_count  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  learned_at  TEXT,
  deleted_at  TEXT
);

CREATE TABLE IF NOT EXISTS notes (
  id               TEXT PRIMARY KEY,
  article_id       TEXT NOT NULL REFERENCES articles(id),
  paragraph_index  INTEGER NOT NULL,            -- 第几段（从 0 起）
  start_offset     INTEGER NOT NULL,            -- 段内起始字符偏移
  end_offset       INTEGER NOT NULL,            -- 段内结束字符偏移
  selected_text    TEXT NOT NULL,               -- 选中原文（W3C TextQuoteSelector.exact）
  note_text        TEXT NOT NULL DEFAULT '',
  style            TEXT NOT NULL DEFAULT 'underline', -- underline=划线笔记 / highlight=高亮
  quote_prefix     TEXT NOT NULL DEFAULT '',    -- 选中处前 32 字符（重定位消歧）
  quote_suffix     TEXT NOT NULL DEFAULT '',    -- 选中处后 32 字符（重定位消歧）
  anchor_status    TEXT NOT NULL DEFAULT 'anchored', -- anchored=已定位 / orphan=待重定位
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
);

CREATE TABLE IF NOT EXISTS vocabulary (
  id          TEXT PRIMARY KEY,
  term        TEXT NOT NULL UNIQUE,             -- 词条（小写归一化）
  favorite    INTEGER NOT NULL DEFAULT 1,       -- 1=已收藏 / 0=已取消收藏（展示层）
  status      TEXT NOT NULL DEFAULT 'learning', -- learning=复习中 / mastered=已掌握 / ignored=不再收录
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);

CREATE TABLE IF NOT EXISTS vocab_sources (
  vocab_id   TEXT NOT NULL REFERENCES vocabulary(id) ON DELETE CASCADE,
  note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (vocab_id, note_id)
);

CREATE INDEX IF NOT EXISTS idx_articles_created ON articles(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_articles_deleted ON articles(deleted_at);
CREATE INDEX IF NOT EXISTS idx_notes_article ON notes(article_id);
