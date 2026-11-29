import columns from "./schema-columns.json";
import type { BackupData } from "./repo";
import { ensureArticleHtml, countWordsHtml } from "../lib/html";

export type Row = Record<string, unknown>;
export const TABLES = [
  "folders",
  "articles",
  "notes",
  "vocabulary",
  "vocab_sources",
  "review_logs",
  "activity_events",
  "article_revisions",
] as const;
export type Table = (typeof TABLES)[number];
export type StoreData = BackupData & Record<Table, Row[]>;
export const COLUMNS: Record<Table, string[]> = columns;

export function rowKey(table: Table, row: Row): string {
  return table === "vocab_sources"
    ? `${row.vocab_id}\u0000${row.note_id}`
    : String(row.id);
}
export function emptyData(): StoreData {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    articles: [],
    notes: [],
    vocabulary: [],
    vocab_sources: [],
    folders: [],
    review_logs: [],
    activity_events: [],
    article_revisions: [],
  };
}
function fail(message: string): never {
  throw new Error("备份校验失败：" + message);
}
function record(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("数据行必须是对象");
  return value as Row;
}
function str(row: Row, key: string, fallback?: string): string {
  const value = row[key] ?? fallback;
  if (typeof value !== "string" || value.length > 2_000_000)
    fail(`${key} 格式不正确`);
  return value;
}
function id(row: Row, key = "id"): string {
  const value = str(row, key);
  if (!value || value.length > 200 || /[\u0000-\u0020]/.test(value))
    fail(`${key} 无效`);
  return value;
}
function date(row: Row, key: string, optional = false): string | null {
  if (optional && row[key] == null) return null;
  const value = str(row, key);
  if (!Number.isFinite(Date.parse(value))) fail(`${key} 不是有效日期`);
  return new Date(value).toISOString();
}
function number(row: Row, key: string, fallback = 0): number {
  const value = row[key] ?? fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    fail(`${key} 必须是非负整数`);
  return value;
}
function choice(
  row: Row,
  key: string,
  values: string[],
  fallback: string,
): string {
  const value = row[key] ?? fallback;
  if (typeof value !== "string" || !values.includes(value))
    fail(`${key} 值不支持`);
  return value;
}
function bool(row: Row, key: string, fallback = 1): number {
  const value = row[key] ?? fallback;
  if (![0, 1, true, false].includes(value as number))
    fail(`${key} 必须为布尔值`);
  return value ? 1 : 0;
}
function jsonText(
  row: Row,
  key: string,
  fallback: string | null = null,
): string | null {
  if (row[key] == null) return fallback;
  return str(row, key);
}
export function allowedClientKey(key: string): boolean {
  return (
    key.startsWith("rp.ai.chat.") ||
    /^rp\.ai\.(baseUrl|model|enabled)$/.test(key) ||
    key.startsWith("rp.tts.") ||
    key.startsWith("reading-practice.calendar.") ||
    /^reading-practice\.(mode\.|readerSide$|familiar$|rare$|draft\.|noteDraft\.|navCollapsed$|restore-point-do-not-export$|library$|font$|line$|autoCollect$|kbdhint$|review\.)/.test(
      key,
    )
  );
}

/** One normalization path for imports and both storage adapters. Unknown columns never become SQL. */
export function normalizeBackup(input: unknown): StoreData {
  const source = record(input);
  const version = source.version ?? 1;
  if (version !== 1 && version !== 2)
    fail("不支持该备份版本，请使用与备份兼容的应用");
  const out = emptyData();
  out.exportedAt = date(source, "exportedAt")!;
  for (const table of TABLES) {
    const required = [
      "articles",
      "notes",
      "vocabulary",
      "vocab_sources",
    ].includes(table);
    const values = source[table] ?? (required ? null : []);
    if (!Array.isArray(values) || values.length > 200_000)
      fail(`${table} 缺失或数量过多`);
    const keys = new Set<string>();
    out[table] = values.map((v): Row => {
      const r = record(v);
      let row: Row;
      if (table === "vocab_sources") {
        row = {
          vocab_id: id(r, "vocab_id"),
          note_id: id(r, "note_id"),
          updated_at: date(r, "updated_at"),
          source_snapshot: jsonText(r, "source_snapshot", "{}"),
        };
        try {
          record(JSON.parse(String(row.source_snapshot)));
        } catch {
          fail("出处快照不正确");
        }
      } else if (table === "review_logs") {
        row = {
          id: id(r),
          vocab_id: id(r, "vocab_id"),
          rating: number(r, "rating"),
          reviewed_at: date(r, "reviewed_at"),
          before_card: jsonText(r, "before_card"),
          after_card: str(r, "after_card"),
          before_due: date(r, "before_due", true),
          after_due: date(r, "after_due"),
          undone_at: date(r, "undone_at", true),
        };
        if (![1, 2, 3, 4].includes(Number(row.rating))) fail("评分必须为 1–4");
      } else if (table === "activity_events") {
        row = {
          id: id(r),
          kind: choice(
            r,
            "kind",
            ["article", "note", "learned", "reading", "legacy_review"],
            "article",
          ),
          entity_id: id(r, "entity_id"),
          occurred_at: date(r, "occurred_at"),
        };
      } else if (table === "article_revisions") {
        row = {
          id: id(r),
          article_id: id(r, "article_id"),
          revision: number(r, "revision", 1),
          title: str(r, "title"),
          subtitle: str(r, "subtitle", ""),
          content: ensureArticleHtml(str(r, "content")),
          created_at: date(r, "created_at"),
        };
      } else {
        row = {
          id: id(r),
          created_at: date(r, "created_at"),
          updated_at: date(r, "updated_at"),
          deleted_at: date(r, "deleted_at", true),
        };
        if (table === "folders")
          Object.assign(row, {
            name: str(r, "name"),
            sort_order: number(r, "sort_order"),
          });
        if (table === "articles") {
          const content = ensureArticleHtml(str(r, "content"));
          Object.assign(row, {
            title: str(r, "title"),
            subtitle: str(r, "subtitle", ""),
            content,
            kind: choice(r, "kind", ["article", "practice"], "article"),
            status: choice(r, "status", ["new", "learning", "learned"], "new"),
            word_count: countWordsHtml(content),
            learned_at: date(r, "learned_at", true),
            folder_id: r.folder_id == null ? null : id(r, "folder_id"),
            revision: number(r, "revision", 1),
            last_opened_at: date(r, "last_opened_at", true),
            reading_position: number(r, "reading_position"),
          });
        }
        if (table === "notes") {
          const start = number(r, "paragraph_index");
          const end = number(r, "end_paragraph_index", start);
          Object.assign(row, {
            article_id: id(r, "article_id"),
            paragraph_index: start,
            end_paragraph_index: end,
            start_offset: number(r, "start_offset"),
            end_offset: number(r, "end_offset"),
            selected_text: str(r, "selected_text"),
            note_text: str(r, "note_text", ""),
            style: choice(r, "style", ["underline", "highlight"], "underline"),
            quote_prefix: str(r, "quote_prefix", ""),
            quote_suffix: str(r, "quote_suffix", ""),
            anchor_status: choice(
              r,
              "anchor_status",
              ["anchored", "orphan"],
              "anchored",
            ),
          });
          if (
            end < start ||
            (end === start &&
              Number(row.end_offset) <= Number(row.start_offset))
          )
            fail("标注范围不正确");
        }
        if (table === "vocabulary")
          Object.assign(row, {
            term: str(r, "term").trim().toLowerCase(),
            favorite: bool(r, "favorite"),
            status: choice(
              r,
              "status",
              ["learning", "mastered", "ignored"],
              "learning",
            ),
            fsrs_card: jsonText(r, "fsrs_card"),
            due_at: date(r, "due_at", true),
            last_review_at: date(r, "last_review_at", true),
            review_enabled: bool(
              r,
              "review_enabled",
              r.status === "ignored" || r.status === "mastered" ? 0 : 1,
            ),
            definition: str(r, "definition", ""),
            lemma: str(r, "lemma", str(r, "term")),
            surface: str(r, "surface", str(r, "term")),
          });
      }
      const key = rowKey(table, row);
      if (keys.has(key)) fail(`${table} 存在重复标识`);
      keys.add(key);
      return Object.fromEntries(COLUMNS[table].map((k) => [k, row[k] ?? null]));
    });
  }
  const ids = (t: Table) => new Set(out[t].map((r) => String(r.id)));
  const articles = ids("articles"),
    notes = ids("notes"),
    vocab = ids("vocabulary"),
    folders = ids("folders");
  for (const a of out.articles)
    if (a.folder_id && !folders.has(String(a.folder_id)))
      fail("文章引用了缺失的文件夹");
  for (const n of out.notes)
    if (!articles.has(String(n.article_id))) fail("笔记引用了缺失的文章");
  for (const r of out.article_revisions)
    if (!articles.has(String(r.article_id))) fail("修订引用了缺失的文章");
  for (const s of out.vocab_sources)
    if (!notes.has(String(s.note_id)) || !vocab.has(String(s.vocab_id)))
      fail("词汇出处引用缺失");
  for (const log of out.review_logs)
    if (!vocab.has(String(log.vocab_id))) fail("复习日志引用缺失");
  const terms = new Set<string>();
  for (const v of out.vocabulary) {
    const term = String(v.term);
    if (!term || terms.has(term)) fail("词条为空或重复");
    terms.add(term);
  }
  if (source.clientData !== undefined) {
    out.clientData = {};
    for (const [key, value] of Object.entries(record(source.clientData))) {
      if (
        !allowedClientKey(key) ||
        typeof value !== "string" ||
        value.length > 5_000_000
      )
        fail("备份偏好/对话字段无效");
      out.clientData[key] = value;
    }
  }
  return out;
}
