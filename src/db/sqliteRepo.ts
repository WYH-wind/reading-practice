import Database from "@tauri-apps/plugin-sql";
import type { Article, Note } from "../types";
import type {
  ActivityDay,
  AppRepo,
  BackupData,
  ImportMode,
  NoteAnchor,
  VocabSourceRef,
  VocabStatus,
} from "./repo";
import { normalizeTerm } from "../lib/anchor";
import { reviewCard } from "../lib/review";
import { localDateKey } from "../lib/activity";
import { countWordsHtml, ensureArticleHtml } from "../lib/html";

interface ArticleRow {
  id: string;
  title: string;
  subtitle: string | null;
  content: string;
  status: string;
  word_count: number;
  created_at: string;
  updated_at: string;
  learned_at: string | null;
  folder_id: string | null;
  note_count?: number;
}

interface NoteRow {
  id: string;
  article_id: string;
  paragraph_index: number;
  start_offset: number;
  end_offset: number;
  selected_text: string;
  note_text: string;
  style: string;
  quote_prefix: string;
  quote_suffix: string;
  anchor_status: string;
  created_at: string;
  updated_at: string;
}

/** 三态推导（设计方案 3）：手动标记已学优先，否则有未删除笔记即「学习中」 */
function deriveStatus(status: string, noteCount: number): Article["status"] {
  if (status === "learned") return "learned";
  return noteCount > 0 ? "learning" : "new";
}

function toArticle(r: ArticleRow): Article {
  return {
    id: r.id,
    title: r.title,
    subtitle: r.subtitle ?? "",
    content: r.content,
    status: deriveStatus(r.status, r.note_count ?? 0),
    wordCount: r.word_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    learnedAt: r.learned_at,
    folderId: r.folder_id ?? null,
  };
}

function toNote(r: NoteRow): Note {
  return {
    id: r.id,
    articleId: r.article_id,
    paragraphIndex: r.paragraph_index,
    startOffset: r.start_offset,
    endOffset: r.end_offset,
    selectedText: r.selected_text,
    noteText: r.note_text,
    style: r.style === "highlight" ? "highlight" : "underline",
    quotePrefix: r.quote_prefix,
    quoteSuffix: r.quote_suffix,
    anchorStatus: r.anchor_status === "orphan" ? "orphan" : "anchored",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

let dbPromise: Promise<Database> | null = null;
function db(): Promise<Database> {
  if (!dbPromise) dbPromise = Database.load("sqlite:reading.db");
  return dbPromise;
}

function nowIso(): string {
  return new Date().toISOString();
}

function uuid(): string {
  return crypto.randomUUID();
}

/** 词数统计：按块纯文本计（HTML 标签不计入）；存取统一归一为 HTML 块 */
function countWords(content: string): number {
  return countWordsHtml(content);
}

export function createSqliteRepo(): AppRepo {
  return {
    async list({ query, sort }) {
      const params: string[] = [];
      let like = "";
      const q = query.trim();
      if (q) {
        like = " AND (a.title LIKE ? OR a.content LIKE ?)";
        const pat = `%${q}%`;
        params.push(pat, pat);
      }
      const order = sort === "title" ? "a.title COLLATE NOCASE ASC" : "a.created_at DESC";
      const rows = await (
        await db()
      ).select<ArticleRow[]>(
        `SELECT a.*, (SELECT COUNT(*) FROM notes n WHERE n.article_id = a.id AND n.deleted_at IS NULL) AS note_count
         FROM articles a WHERE a.deleted_at IS NULL${like} ORDER BY ${order}`,
        params
      );
      return rows.map(toArticle);
    },

    async get(id) {
      const rows = await (
        await db()
      ).select<ArticleRow[]>("SELECT * FROM articles WHERE id = ? AND deleted_at IS NULL", [id]);
      return rows[0] ? toArticle(rows[0]) : null;
    },

    async create({ title, subtitle, content, folderId }) {
      const html = ensureArticleHtml(content);
      const a: Article = {
        id: uuid(),
        title: title.trim() || "无标题",
        subtitle: subtitle.trim(),
        content: html,
        status: "new",
        wordCount: countWords(html),
        createdAt: nowIso(),
        updatedAt: nowIso(),
        learnedAt: null,
        folderId: folderId ?? null,
      };
      await (
        await db()
      ).execute(
        "INSERT INTO articles (id, title, subtitle, content, status, word_count, created_at, updated_at, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [a.id, a.title, a.subtitle, a.content, a.status, a.wordCount, a.createdAt, a.updatedAt, a.folderId]
      );
      return a;
    },

    async update(id, { title, subtitle, content }) {
      const html = ensureArticleHtml(content);
      await (
        await db()
      ).execute(
        "UPDATE articles SET title = ?, subtitle = ?, content = ?, word_count = ?, updated_at = ? WHERE id = ?",
        [title.trim() || "无标题", subtitle.trim(), html, countWords(html), nowIso(), id]
      );
    },

    async remove(id) {
      await (await db()).execute("UPDATE articles SET deleted_at = ?, updated_at = ? WHERE id = ?", [
        nowIso(),
        nowIso(),
        id,
      ]);
    },

    async setStatus(id, learned) {
      const t = nowIso();
      await (
        await db()
      ).execute("UPDATE articles SET status = ?, learned_at = ?, updated_at = ? WHERE id = ?", [
        learned ? "learned" : "new",
        learned ? t : null,
        t,
        id,
      ]);
    },

    async listByArticle(articleId) {
      const rows = await (
        await db()
      ).select<NoteRow[]>(
        "SELECT * FROM notes WHERE article_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC",
        [articleId]
      );
      return rows.map(toNote);
    },

    async createNote(input) {
      const n: Note = {
        id: uuid(),
        ...input,
        anchorStatus: "anchored",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      await (
        await db()
      ).execute(
        `INSERT INTO notes (
           id, article_id, paragraph_index, start_offset, end_offset,
           selected_text, note_text, style, quote_prefix, quote_suffix,
           anchor_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'anchored', ?, ?)`,
        [
          n.id,
          n.articleId,
          n.paragraphIndex,
          n.startOffset,
          n.endOffset,
          n.selectedText,
          n.noteText,
          n.style,
          n.quotePrefix,
          n.quoteSuffix,
          n.createdAt,
          n.updatedAt,
        ]
      );
      await collectVocabulary(input.selectedText, n.id);
      return n;
    },

    async updateNote(id, { noteText, style }) {
      await (await db()).execute("UPDATE notes SET note_text = ?, style = ?, updated_at = ? WHERE id = ?", [
        noteText,
        style,
        nowIso(),
        id,
      ]);
    },

    async relocateNote(id, anchor: NoteAnchor) {
      const sets = [
        "paragraph_index = ?", "start_offset = ?", "end_offset = ?",
        "quote_prefix = ?", "quote_suffix = ?", "anchor_status = 'anchored'", "updated_at = ?",
      ];
      const params: (string | number)[] = [
        anchor.paragraphIndex, anchor.startOffset, anchor.endOffset,
        anchor.quotePrefix, anchor.quoteSuffix, nowIso(),
      ];
      if (anchor.selectedText !== undefined) {
        sets.splice(5, 0, "selected_text = ?");
        params.splice(5, 0, anchor.selectedText);
      }
      params.push(id);
      await (await db()).execute(`UPDATE notes SET ${sets.join(", ")} WHERE id = ?`, params);
    },

    async markNoteOrphan(id) {
      await (await db()).execute("UPDATE notes SET anchor_status = 'orphan', updated_at = ? WHERE id = ?", [
        nowIso(),
        id,
      ]);
    },

    async removeNote(id) {
      const d = nowIso();
      await (await db()).execute("UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?", [d, d, id]);
      // 词汇联动（设计方案 3）：移除出处链接，失去全部出处的词汇自动移除（软删除）
      const srcs = await (
        await db()
      ).select<{ vocab_id: string }[]>("SELECT vocab_id FROM vocab_sources WHERE note_id = ?", [id]);
      await (await db()).execute("DELETE FROM vocab_sources WHERE note_id = ?", [id]);
      for (const s of srcs) {
        const cnt = await (
          await db()
        ).select<{ c: number }[]>(
          `SELECT COUNT(*) AS c FROM vocab_sources vs JOIN notes n ON n.id = vs.note_id AND n.deleted_at IS NULL
           WHERE vs.vocab_id = ?`,
          [s.vocab_id]
        );
        if ((cnt[0]?.c ?? 0) === 0) {
          await (await db()).execute("UPDATE vocabulary SET deleted_at = ?, updated_at = ? WHERE id = ?", [d, d, s.vocab_id]);
        }
      }
    },

    async listVocab() {
      const d = await db();
      const vocabRows = await d.select<{
        id: string;
        term: string;
        favorite: number;
        status: string;
        created_at: string;
        due_at: string | null;
        fsrs_card: string | null;
      }[]>("SELECT * FROM vocabulary WHERE deleted_at IS NULL");
      // SQL 列为 snake_case：显式映射成 VocabSourceRef（此前直接断言类型，运行时字段全 undefined，
      // 复习/词汇库渲染 noteText.trim 即崩 → 整页空白）
      const sourceRows = await d.select<Record<string, unknown>[]>(
        `SELECT vs.vocab_id, vs.note_id,
                n.article_id, n.selected_text, n.note_text, n.style,
                n.paragraph_index, n.start_offset, n.end_offset,
                n.created_at AS note_date,
                a.title AS article_title, a.created_at AS article_date
         FROM vocab_sources vs
         JOIN notes n ON n.id = vs.note_id AND n.deleted_at IS NULL
         JOIN articles a ON a.id = n.article_id AND a.deleted_at IS NULL
         ORDER BY n.created_at ASC`
      );
      const byVocab = new Map<string, VocabSourceRef[]>();
      for (const row of sourceRows) {
        const ref: VocabSourceRef = {
          noteId: String(row.note_id),
          articleId: String(row.article_id),
          articleTitle: String(row.article_title ?? ""),
          articleDate: String(row.article_date ?? ""),
          selectedText: String(row.selected_text ?? ""),
          noteText: String(row.note_text ?? ""),
          style: row.style === "highlight" ? "highlight" : "underline",
          paragraphIndex: Number(row.paragraph_index ?? 0),
          startOffset: Number(row.start_offset ?? 0),
          endOffset: Number(row.end_offset ?? 0),
          noteDate: String(row.note_date ?? ""),
        };
        const list = byVocab.get(String(row.vocab_id)) ?? [];
        list.push(ref);
        byVocab.set(String(row.vocab_id), list);
      }
      return vocabRows.map((v) => ({
        id: v.id,
        term: v.term,
        favorite: v.favorite === 1,
        status: (["learning", "mastered", "ignored"].includes(v.status) ? v.status : "learning") as VocabStatus,
        createdAt: v.created_at,
        sources: byVocab.get(v.id) ?? [],
        dueAt: v.due_at ?? null,
        fsrsCard: v.fsrs_card ?? null,
      }));
    },

    async reviewVocab(id, rating) {
      const d = await db();
      const rows = await d.select<{ fsrs_card: string | null }[]>("SELECT fsrs_card FROM vocabulary WHERE id = ?", [id]);
      const outcome = reviewCard(rows[0]?.fsrs_card ?? null, rating);
      const t = nowIso();
      await d.execute(
        "UPDATE vocabulary SET fsrs_card = ?, due_at = ?, last_review_at = ?, updated_at = ? WHERE id = ?",
        [outcome.cardJson, outcome.dueAt, t, t, id]
      );
    },

    async updateVocab(id, input) {
      const sets: string[] = [];
      const params: (number | string)[] = [];
      if (input.favorite !== undefined) {
        sets.push("favorite = ?");
        params.push(input.favorite ? 1 : 0);
      }
      if (input.status !== undefined) {
        sets.push("status = ?");
        params.push(input.status);
      }
      if (sets.length === 0) return;
      sets.push("updated_at = ?");
      params.push(nowIso(), id);
      await (await db()).execute(`UPDATE vocabulary SET ${sets.join(", ")} WHERE id = ?`, params);
    },

    async removeVocab(id) {
      // 彻底删除：vocab_sources 由外键 ON DELETE CASCADE 一并清除
      await (await db()).execute("DELETE FROM vocabulary WHERE id = ?", [id]);
    },

    // ===== 文件夹（v1.6：左侧分类侧栏 + 拖拽归类） =====

    async listFolders() {
      const rows = await (
        await db()
      ).select<{ id: string; name: string }[]>(
        "SELECT id, name FROM folders WHERE deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC"
      );
      return rows;
    },

    async createFolder(name) {
      const d = await db();
      const maxRow = await d.select<{ m: number | null }[]>("SELECT MAX(sort_order) AS m FROM folders WHERE deleted_at IS NULL");
      const f = { id: uuid(), name: name.trim(), createdAt: nowIso() };
      await d.execute(
        "INSERT INTO folders (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [f.id, f.name, (maxRow[0]?.m ?? 0) + 1, f.createdAt, f.createdAt]
      );
      return { id: f.id, name: f.name };
    },

    async renameFolder(id, name) {
      await (await db()).execute("UPDATE folders SET name = ?, updated_at = ? WHERE id = ?", [name.trim(), nowIso(), id]);
    },

    async removeFolder(id) {
      const d = await db();
      const t = nowIso();
      await d.execute("UPDATE folders SET deleted_at = ?, updated_at = ? WHERE id = ?", [t, t, id]);
      // 文章回到未分类，不随文件夹删除
      await d.execute("UPDATE articles SET folder_id = NULL, updated_at = ? WHERE folder_id = ?", [t, id]);
    },

    async setArticleFolder(articleId, folderId) {
      await (await db()).execute("UPDATE articles SET folder_id = ?, updated_at = ? WHERE id = ?", [
        folderId,
        nowIso(),
        articleId,
      ]);
    },

    async listActivity(): Promise<ActivityDay[]> {
      const d = await db();
      const arts = await d.select<{ created_at: string; learned_at: string | null }[]>(
        "SELECT created_at, learned_at FROM articles WHERE deleted_at IS NULL"
      );
      const noteRows = await d.select<{ created_at: string }[]>(
        "SELECT created_at FROM notes WHERE deleted_at IS NULL"
      );
      const reviewRows = await d.select<{ last_review_at: string }[]>(
        "SELECT last_review_at FROM vocabulary WHERE last_review_at IS NOT NULL AND deleted_at IS NULL"
      );
      return bucketActivity(
        arts.map((a) => ({ created: a.created_at, learned: a.learned_at })),
        noteRows.map((n) => n.created_at),
        reviewRows.map((r) => r.last_review_at)
      );
    },

    async exportAll(): Promise<BackupData> {
      const d = await db();
      const [articles, notes, vocabulary, vocab_sources, folders] = await Promise.all([
        d.select<Record<string, unknown>[]>("SELECT * FROM articles"),
        d.select<Record<string, unknown>[]>("SELECT * FROM notes"),
        d.select<Record<string, unknown>[]>("SELECT * FROM vocabulary"),
        d.select<Record<string, unknown>[]>("SELECT * FROM vocab_sources"),
        d.select<Record<string, unknown>[]>("SELECT * FROM folders"),
      ]);
      return { version: 1, exportedAt: nowIso(), articles, notes, vocabulary, vocab_sources, folders };
    },

    async importAll(data, mode: ImportMode) {
      assertBackupShape(data);
      const d = await db();
      if (mode === "overwrite") {
        // 先清子表再清主表；folders 在 articles 之后清（articles.folder_id 引用它）
        await d.execute("DELETE FROM vocab_sources");
        await d.execute("DELETE FROM notes");
        await d.execute("DELETE FROM vocabulary");
        await d.execute("DELETE FROM articles");
        await d.execute("DELETE FROM folders");
      }
      const ignore = mode === "merge";
      for (const r of data.folders ?? []) {
        const { sql, params } = insertRow("folders", FOLDER_COLS, r, ignore);
        await d.execute(sql, params);
      }
      for (const r of data.articles) {
        const { sql, params } = insertRow("articles", ARTICLE_COLS, r, ignore);
        await d.execute(sql, params);
      }
      for (const r of data.notes) {
        const { sql, params } = insertRow("notes", NOTE_COLS, r, ignore);
        await d.execute(sql, params);
      }
      for (const r of data.vocabulary) {
        const { sql, params } = insertRow("vocabulary", VOCAB_COLS, r, ignore);
        await d.execute(sql, params);
      }
      for (const r of data.vocab_sources) {
        const { sql, params } = insertRow("vocab_sources", SOURCE_COLS, r, ignore);
        await d.execute(sql, params);
      }
    },
  };
}

const ARTICLE_COLS = [
  "id", "title", "subtitle", "content", "status", "word_count",
  "created_at", "updated_at", "learned_at", "deleted_at", "folder_id",
];
const FOLDER_COLS = ["id", "name", "sort_order", "created_at", "updated_at", "deleted_at"];
const NOTE_COLS = [
  "id", "article_id", "paragraph_index", "start_offset", "end_offset",
  "selected_text", "note_text", "style", "quote_prefix", "quote_suffix",
  "anchor_status", "created_at", "updated_at", "deleted_at",
];
const VOCAB_COLS = [
  "id", "term", "favorite", "status", "created_at", "updated_at", "deleted_at",
  "fsrs_card", "due_at", "last_review_at",
];
const SOURCE_COLS = ["vocab_id", "note_id", "updated_at"];

/** 单行插入（值经参数化；merge 模式用 INSERT OR IGNORE 去重） */
function insertRow(table: string, cols: string[], row: Record<string, unknown>, orIgnore: boolean) {
  const sql = `INSERT ${orIgnore ? "OR IGNORE " : ""}INTO ${table} (${cols.join(", ")}) VALUES (${cols
    .map(() => "?")
    .join(", ")})`;
  return { sql, params: cols.map((c) => row[c] ?? null) };
}

function assertBackupShape(data: BackupData): void {
  if (!data || typeof data !== "object") throw new Error("不是有效的备份文件");
  for (const key of ["articles", "notes", "vocabulary", "vocab_sources"] as const) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少 ${key} 字段`);
  }
}

/** 按本地日期归桶活动计数（设计方案 4.5：花瓣=新增文章，打卡=任一学习行为；v1.4 起含复习） */
function bucketActivity(
  articles: { created: string; learned: string | null }[],
  noteDates: string[],
  reviewDates: string[] = []
): ActivityDay[] {
  const map = new Map<string, ActivityDay>();
  const touch = (date: string): ActivityDay => {
    let day = map.get(date);
    if (!day) {
      day = { date, articles: 0, notes: 0, learned: 0, reviews: 0 };
      map.set(date, day);
    }
    return day;
  };
  for (const a of articles) {
    touch(localDateKey(a.created)).articles++;
    if (a.learned) touch(localDateKey(a.learned)).learned++;
  }
  for (const n of noteDates) touch(localDateKey(n)).notes++;
  for (const r of reviewDates) touch(localDateKey(r)).reviews++;
  return [...map.values()];
}

/** 保存笔记时归一化收录词汇（设计方案 3「词汇自动收录」） */
async function collectVocabulary(selectedText: string, noteId: string): Promise<void> {
  const term = normalizeTerm(selectedText);
  if (!term) return;
  const d = await db();
  const t = nowIso();
  const existing = await d.select<{ id: string; deleted_at: string | null }[]>(
    "SELECT id, deleted_at FROM vocabulary WHERE term = ?",
    [term]
  );
  let vocabId: string;
  if (existing[0]) {
    vocabId = existing[0].id;
    if (existing[0].deleted_at) {
      // 彻底删除（软删）后同词再做笔记：复活该行（设计方案 10.3）
      await d.execute("UPDATE vocabulary SET deleted_at = NULL, favorite = 1, updated_at = ? WHERE id = ?", [t, vocabId]);
    }
  } else {
    vocabId = uuid();
    await d.execute(
      "INSERT INTO vocabulary (id, term, favorite, status, created_at, updated_at) VALUES (?, ?, 1, 'learning', ?, ?)",
      [vocabId, term, t, t]
    );
  }
  await d.execute("INSERT OR IGNORE INTO vocab_sources (vocab_id, note_id, updated_at) VALUES (?, ?, ?)", [
    vocabId,
    noteId,
    t,
  ]);
}

export const repo: AppRepo = createSqliteRepo();
