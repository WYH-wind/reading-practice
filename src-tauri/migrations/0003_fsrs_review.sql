-- v1.4：FSRS 间隔复习（设计方案 11.1，ts-fsrs 默认参数免训练）
ALTER TABLE vocabulary ADD COLUMN fsrs_card TEXT;        -- ts-fsrs Card 序列化 JSON（null = 新词未复习）
ALTER TABLE vocabulary ADD COLUMN due_at TEXT;           -- 下次到期时间（null = 新词，立即进队列）
ALTER TABLE vocabulary ADD COLUMN last_review_at TEXT;   -- 最近一次复习完成时间（日历打卡口径）
CREATE INDEX IF NOT EXISTS idx_vocabulary_due ON vocabulary(due_at);
