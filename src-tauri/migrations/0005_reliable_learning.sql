ALTER TABLE articles ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE articles ADD COLUMN last_opened_at TEXT;
ALTER TABLE articles ADD COLUMN reading_position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes ADD COLUMN end_paragraph_index INTEGER;
UPDATE notes SET end_paragraph_index = paragraph_index;
ALTER TABLE vocabulary ADD COLUMN review_enabled INTEGER NOT NULL DEFAULT 1;
UPDATE vocabulary SET review_enabled = 0 WHERE status != 'learning';
ALTER TABLE vocabulary ADD COLUMN definition TEXT NOT NULL DEFAULT '';
ALTER TABLE vocabulary ADD COLUMN lemma TEXT NOT NULL DEFAULT '';
ALTER TABLE vocabulary ADD COLUMN surface TEXT NOT NULL DEFAULT '';
UPDATE vocabulary SET lemma = term, surface = term;
ALTER TABLE vocab_sources ADD COLUMN source_snapshot TEXT NOT NULL DEFAULT '{}';
CREATE TABLE review_logs (
 id TEXT PRIMARY KEY NOT NULL,
 vocab_id TEXT NOT NULL REFERENCES vocabulary(id) ON DELETE CASCADE,
 rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 4),
 reviewed_at TEXT NOT NULL,
 before_card TEXT,
 after_card TEXT NOT NULL,
 before_due TEXT,
 after_due TEXT NOT NULL,
 undone_at TEXT
);
CREATE INDEX idx_reviews_date ON review_logs(reviewed_at);
CREATE TABLE activity_events (
 id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('article','note','learned','reading','legacy_review')),
 entity_id TEXT NOT NULL,
 occurred_at TEXT NOT NULL
);
CREATE INDEX idx_events_date ON activity_events(occurred_at);
CREATE TABLE article_revisions (
 id TEXT PRIMARY KEY NOT NULL,
 article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 title TEXT NOT NULL,
 subtitle TEXT NOT NULL,
 content TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE TABLE data_meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
INSERT INTO data_meta (id,revision) VALUES (1,0);
