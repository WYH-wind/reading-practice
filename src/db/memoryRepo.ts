import type { Article, Note } from "../types";
import type {
  ActivityDay,
  AppRepo,
  BackupData,
  ImportMode,
  VocabSourceRef,
  VocabStatus,
} from "./repo";
import { normalizeTerm } from "../lib/anchor";
import { reviewCard } from "../lib/review";
import { localDateKey } from "../lib/activity";
import { countWordsHtml, ensureArticleHtml } from "../lib/html";

/**
 * 浏览器开发模式实现（localStorage 持久化）。
 * 纯浏览器里没有 Tauri IPC，无法访问 plugin-sql；此实现让 `npm run dev`
 * 可以在没有桌面壳时调试界面与标注交互，行为与 sqliteRepo 保持一致。
 */

const KEY = "reading-practice.dev";

interface MemVocab {
  id: string;
  term: string;
  favorite: boolean;
  status: VocabStatus;
  createdAt: string;
  deletedAt: string | null;
  sources: VocabSourceRef[];
  /** FSRS 卡片（v1.4）：null = 新词，立即进复习队列 */
  fsrsCard: string | null;
  dueAt: string | null;
  lastReviewAt: string | null;
}

interface DevState {
  articles: Article[];
  notes: Note[];
  vocab: MemVocab[];
  /** 文件夹（v1.6），deletedAt 软删 */
  folders: { id: string; name: string; createdAt: string; deletedAt: string | null }[];
}

function load(): DevState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DevState>;
      // 旧数据字段补默认值
      return {
        articles: (parsed.articles ?? []).map((a) => ({ ...a, subtitle: a.subtitle ?? "", folderId: a.folderId ?? null })),
        notes: parsed.notes ?? [],
        vocab: (parsed.vocab ?? []).map((v) => ({
          ...v,
          deletedAt: v.deletedAt ?? null,
          fsrsCard: v.fsrsCard ?? null,
          dueAt: v.dueAt ?? null,
          lastReviewAt: v.lastReviewAt ?? null,
        })),
        folders: parsed.folders ?? [],
      };
    }
  } catch (e) {
    console.error("dev repo: 读取失败，使用空数据", e);
  }
  return { articles: [], notes: [], vocab: [], folders: [] };
}

function nowIso(): string {
  return new Date().toISOString();
}

function uuid(): string {
  return crypto.randomUUID();
}

function countWords(content: string): number {
  return countWordsHtml(content);
}

/** 三态推导（设计方案 3）：手动标记已学优先，否则有未删除笔记即「学习中」 */
function deriveStatus(a: Article, notes: Note[]): Article["status"] {
  if (a.status === "learned") return "learned";
  return notes.some((n) => n.articleId === a.id) ? "learning" : "new";
}

export function createMemoryRepo(): AppRepo {
  let state: DevState = load();

  const commit = () => localStorage.setItem(KEY, JSON.stringify(state));

  return {
    async list({ query, sort }) {
      const q = query.trim().toLowerCase();
      const rows = state.articles.filter(
        (a) => !q || a.title.toLowerCase().includes(q) || a.content.toLowerCase().includes(q)
      );
      rows.sort((a, b) =>
        sort === "title"
          ? a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
          : b.createdAt.localeCompare(a.createdAt)
      );
      return rows.map((r) => ({ ...r, status: deriveStatus(r, state.notes) }));
    },

    async get(id) {
      const a = state.articles.find((r) => r.id === id);
      return a ? { ...a, status: deriveStatus(a, state.notes) } : null;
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
      state = { ...state, articles: [...state.articles, a] };
      commit();
      return { ...a };
    },

    async update(id, { title, subtitle, content }) {
      const html = ensureArticleHtml(content);
      state = {
        ...state,
        articles: state.articles.map((a) =>
          a.id === id
            ? {
                ...a,
                title: title.trim() || "无标题",
                subtitle: subtitle.trim(),
                content: html,
                wordCount: countWords(html),
                updatedAt: nowIso(),
              }
            : a
        ),
      };
      commit();
    },

    async remove(id) {
      // 浏览器开发实现直接物理删除（软删除语义只有云端同步需要）
      state = {
        ...state,
        articles: state.articles.filter((a) => a.id !== id),
        notes: state.notes.filter((n) => n.articleId !== id),
      };
      commit();
    },

    async setStatus(id, learned) {
      const t = nowIso();
      state = {
        ...state,
        articles: state.articles.map((a) =>
          a.id === id ? { ...a, status: learned ? "learned" : "new", learnedAt: learned ? t : null, updatedAt: t } : a
        ),
      };
      commit();
    },

    async listByArticle(articleId) {
      return state.notes
        .filter((n) => n.articleId === articleId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((n) => ({ ...n }));
    },

    async createNote(input) {
      const n: Note = {
        id: uuid(),
        ...input,
        anchorStatus: "anchored",
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      state = { ...state, notes: [...state.notes, n] };
      collectVocabulary(state, n);
      commit();
      return { ...n };
    },

    async updateNote(id, { noteText, style }) {
      state = {
        ...state,
        notes: state.notes.map((n) => (n.id === id ? { ...n, noteText, style, updatedAt: nowIso() } : n)),
      };
      commit();
    },

    async relocateNote(id, anchor) {
      state = {
        ...state,
        notes: state.notes.map((n) =>
          n.id === id
            ? {
                ...n,
                paragraphIndex: anchor.paragraphIndex,
                startOffset: anchor.startOffset,
                endOffset: anchor.endOffset,
                quotePrefix: anchor.quotePrefix,
                quoteSuffix: anchor.quoteSuffix,
                selectedText: anchor.selectedText ?? n.selectedText,
                anchorStatus: "anchored",
                updatedAt: nowIso(),
              }
            : n
        ),
      };
      commit();
    },

    async markNoteOrphan(id) {
      state = {
        ...state,
        notes: state.notes.map((n) => (n.id === id ? { ...n, anchorStatus: "orphan", updatedAt: nowIso() } : n)),
      };
      commit();
    },

    async removeNote(id) {
      state = { ...state, notes: state.notes.filter((n) => n.id !== id) };
      // 词汇联动（设计方案 3）：失去全部出处的词汇自动移除（软删除，同词可复活）
      const t = nowIso();
      state.vocab = state.vocab.map((v) => {
        const sources = v.sources.filter((s) => s.noteId !== id);
        if (sources.length === v.sources.length) return v;
        return { ...v, sources, deletedAt: sources.length === 0 ? t : v.deletedAt };
      });
      commit();
    },

    async listVocab() {
      const byId = new Map(state.articles.map((a) => [a.id, a]));
      return state.vocab
        .filter((v) => v.deletedAt === null)
        .map((v) => ({
          id: v.id,
          term: v.term,
          favorite: v.favorite,
          status: v.status,
          createdAt: v.createdAt,
          sources: v.sources.map((s) => {
            const a = byId.get(s.articleId);
            return { ...s, articleTitle: a?.title ?? "（已删除文章）", articleDate: a?.createdAt ?? s.noteDate };
          }),
          dueAt: v.dueAt,
          fsrsCard: v.fsrsCard,
        }));
    },

    async reviewVocab(id, rating) {
      const t = nowIso();
      state = {
        ...state,
        vocab: state.vocab.map((v) => {
          if (v.id !== id) return v;
          const outcome = reviewCard(v.fsrsCard, rating);
          return { ...v, fsrsCard: outcome.cardJson, dueAt: outcome.dueAt, lastReviewAt: t };
        }),
      };
      commit();
    },

    async updateVocab(id, input) {
      state = {
        ...state,
        vocab: state.vocab.map((v) =>
          v.id === id ? { ...v, favorite: input.favorite ?? v.favorite, status: input.status ?? v.status } : v
        ),
      };
      commit();
    },

    async removeVocab(id) {
      state = { ...state, vocab: state.vocab.filter((v) => v.id !== id) };
      commit();
    },

    // ===== 文件夹（v1.6：左侧分类侧栏 + 拖拽归类） =====

    async listFolders() {
      return state.folders
        .filter((f) => f.deletedAt === null)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((f) => ({ id: f.id, name: f.name }));
    },

    async createFolder(name) {
      const f = { id: uuid(), name: name.trim(), createdAt: nowIso(), deletedAt: null };
      state = { ...state, folders: [...state.folders, f] };
      commit();
      return { id: f.id, name: f.name };
    },

    async renameFolder(id, name) {
      state = {
        ...state,
        folders: state.folders.map((f) => (f.id === id ? { ...f, name: name.trim() } : f)),
      };
      commit();
    },

    async removeFolder(id) {
      const t = nowIso();
      state = {
        ...state,
        folders: state.folders.map((f) => (f.id === id ? { ...f, deletedAt: t } : f)),
        // 文章回到未分类，不随文件夹删除
        articles: state.articles.map((a) => (a.folderId === id ? { ...a, folderId: null } : a)),
      };
      commit();
    },

    async setArticleFolder(articleId, folderId) {
      state = {
        ...state,
        articles: state.articles.map((a) => (a.id === articleId ? { ...a, folderId, updatedAt: nowIso() } : a)),
      };
      commit();
    },

    async listActivity(): Promise<ActivityDay[]> {
      const map = new Map<string, ActivityDay>();
      const touch = (date: string): ActivityDay => {
        let day = map.get(date);
        if (!day) {
          day = { date, articles: 0, notes: 0, learned: 0, reviews: 0 };
          map.set(date, day);
        }
        return day;
      };
      for (const a of state.articles) {
        touch(localDateKey(a.createdAt)).articles++;
        if (a.learnedAt) touch(localDateKey(a.learnedAt)).learned++;
      }
      for (const n of state.notes) touch(localDateKey(n.createdAt)).notes++;
      for (const v of state.vocab) if (v.lastReviewAt) touch(localDateKey(v.lastReviewAt)).reviews++;
      return [...map.values()];
    },

    async exportAll(): Promise<BackupData> {
      const articles = state.articles.map((a) => ({
        id: a.id,
        title: a.title,
        subtitle: a.subtitle,
        content: a.content,
        status: a.status,
        word_count: a.wordCount,
        created_at: a.createdAt,
        updated_at: a.updatedAt,
        learned_at: a.learnedAt,
        deleted_at: null,
        folder_id: a.folderId,
      }));
      const folders = state.folders.map((f) => ({
        id: f.id,
        name: f.name,
        sort_order: 0,
        created_at: f.createdAt,
        updated_at: f.createdAt,
        deleted_at: f.deletedAt,
      }));
      const notes = state.notes.map((n) => ({
        id: n.id,
        article_id: n.articleId,
        paragraph_index: n.paragraphIndex,
        start_offset: n.startOffset,
        end_offset: n.endOffset,
        selected_text: n.selectedText,
        note_text: n.noteText,
        style: n.style,
        quote_prefix: n.quotePrefix,
        quote_suffix: n.quoteSuffix,
        anchor_status: n.anchorStatus,
        created_at: n.createdAt,
        updated_at: n.updatedAt,
        deleted_at: null,
      }));
      const vocabulary: Record<string, unknown>[] = [];
      const vocab_sources: Record<string, unknown>[] = [];
      for (const v of state.vocab) {
        vocabulary.push({
          id: v.id,
          term: v.term,
          favorite: v.favorite ? 1 : 0,
          status: v.status,
          created_at: v.createdAt,
          updated_at: v.createdAt,
          deleted_at: v.deletedAt,
          fsrs_card: v.fsrsCard,
          due_at: v.dueAt,
          last_review_at: v.lastReviewAt,
        });
        for (const s of v.sources) {
          vocab_sources.push({ vocab_id: v.id, note_id: s.noteId, updated_at: s.noteDate });
        }
      }
      return { version: 1, exportedAt: nowIso(), articles, notes, vocabulary, vocab_sources, folders };
    },

    async importAll(data, mode: ImportMode) {
      assertBackupShape(data);
      const articles = data.articles.map(rowToArticle);
      const notes = data.notes.map(rowToNote);
      const folders = (data.folders ?? []).map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ""),
        createdAt: String(r.created_at ?? nowIso()),
        deletedAt: (r.deleted_at as string | null) ?? null,
      }));
      const vocab: MemVocab[] = data.vocabulary.map((r) => ({
        id: String(r.id),
        term: String(r.term),
        favorite: r.favorite === 1,
        status: (["learning", "mastered", "ignored"].includes(String(r.status)) ? r.status : "learning") as VocabStatus,
        createdAt: String(r.created_at),
        deletedAt: (r.deleted_at as string | null) ?? null,
        fsrsCard: (r.fsrs_card as string | null) ?? null,
        dueAt: (r.due_at as string | null) ?? null,
        lastReviewAt: (r.last_review_at as string | null) ?? null,
        sources: [],
      }));
      const byVocab = new Map(vocab.map((v) => [v.id, v]));
      for (const r of data.vocab_sources) {
        const target = byVocab.get(String(r.vocab_id));
        if (!target) continue;
        target.sources.push({
          noteId: String(r.note_id),
          articleId: "",
          articleTitle: "",
          articleDate: "",
          selectedText: "",
          noteText: "",
          style: "underline",
          paragraphIndex: 0,
          startOffset: 0,
          endOffset: 0,
          noteDate: String(r.updated_at ?? ""),
        });
      }

      if (mode === "overwrite") {
        state = { articles, notes, vocab, folders };
      } else {
        // 合并：按 id 去重追加
        const artIds = new Set(state.articles.map((a) => a.id));
        const noteIds = new Set(state.notes.map((n) => n.id));
        const folderIds = new Set(state.folders.map((f) => f.id));
        const vocabIds = new Map(state.vocab.map((v) => [v.id, v]));
        state = {
          articles: [...state.articles, ...articles.filter((a) => !artIds.has(a.id))],
          notes: [...state.notes, ...notes.filter((n) => !noteIds.has(n.id))],
          folders: [...state.folders, ...folders.filter((f) => !folderIds.has(f.id))],
          vocab: [
            ...state.vocab,
            ...vocab.filter((v) => {
              if (vocabIds.has(v.id)) return false;
              vocabIds.set(v.id, v);
              return true;
            }),
          ],
        };
      }
      // 重新联查出处文章信息
      const byId = new Map(state.articles.map((a) => [a.id, a]));
      for (const v of state.vocab) {
        v.sources = v.sources.map((s) => {
          const a = byId.get(s.articleId);
          return { ...s, articleTitle: a?.title ?? "", articleDate: a?.createdAt ?? s.noteDate };
        });
      }
      commit();
    },
  };
}

function assertBackupShape(data: BackupData): void {
  if (!data || typeof data !== "object") throw new Error("不是有效的备份文件");
  for (const key of ["articles", "notes", "vocabulary", "vocab_sources"] as const) {
    if (!Array.isArray(data[key])) throw new Error(`备份缺少 ${key} 字段`);
  }
}

function rowToArticle(r: Record<string, unknown>): Article {
  return {
    id: String(r.id),
    title: String(r.title ?? "无标题"),
    subtitle: String(r.subtitle ?? ""),
    content: String(r.content ?? ""),
    status: r.status === "learned" ? "learned" : "new",
    wordCount: Number(r.word_count ?? 0),
    createdAt: String(r.created_at ?? nowIso()),
    updatedAt: String(r.updated_at ?? nowIso()),
    learnedAt: (r.learned_at as string | null) ?? null,
    folderId: (r.folder_id as string | null) ?? null,
  };
}

function rowToNote(r: Record<string, unknown>): Note {
  return {
    id: String(r.id),
    articleId: String(r.article_id),
    paragraphIndex: Number(r.paragraph_index ?? 0),
    startOffset: Number(r.start_offset ?? 0),
    endOffset: Number(r.end_offset ?? 0),
    selectedText: String(r.selected_text ?? ""),
    noteText: String(r.note_text ?? ""),
    style: r.style === "highlight" ? "highlight" : "underline",
    quotePrefix: String(r.quote_prefix ?? ""),
    quoteSuffix: String(r.quote_suffix ?? ""),
    anchorStatus: r.anchor_status === "orphan" ? "orphan" : "anchored",
    createdAt: String(r.created_at ?? nowIso()),
    updatedAt: String(r.updated_at ?? nowIso()),
  };
}

/** 保存笔记时归一化收录词汇（设计方案 3「词汇自动收录」） */
function collectVocabulary(state: DevState, n: Note): void {
  const term = normalizeTerm(n.selectedText);
  if (!term) return;
  const ref: VocabSourceRef = {
    noteId: n.id,
    articleId: n.articleId,
    articleTitle: "", // listVocab 时与文章联查填充
    articleDate: "",
    selectedText: n.selectedText,
    noteText: n.noteText,
    style: n.style,
    paragraphIndex: n.paragraphIndex,
    startOffset: n.startOffset,
    endOffset: n.endOffset,
    noteDate: n.createdAt,
  };
  let vocab = state.vocab.find((v) => v.term === term);
  if (!vocab) {
    vocab = {
      id: uuid(), term, favorite: true, status: "learning", createdAt: nowIso(),
      deletedAt: null, sources: [], fsrsCard: null, dueAt: null, lastReviewAt: null,
    };
    state.vocab.push(vocab);
  } else if (vocab.deletedAt !== null) {
    // 同词再做笔记：复活该行（设计方案 10.3）
    vocab.deletedAt = null;
    vocab.favorite = true;
  }
  if (!vocab.sources.some((s) => s.noteId === n.id)) {
    vocab.sources.push(ref);
  }
}

export const repo: AppRepo = createMemoryRepo();
