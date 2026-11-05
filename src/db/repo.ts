import type { Article, Note, NoteStyle } from "../types";

/** 词汇状态（设计方案 3）：复习中 / 已掌握 / 不再收录 */
export type VocabStatus = "learning" | "mastered" | "ignored";

/**
 * 数据访问接口：屏蔽「本地 SQLite / 云端 Postgres」差异。
 * M5 三端同步时为 Supabase 增加第二个实现，页面代码不变（设计方案 10.3）。
 */
export interface ArticleRepo {
  list(opts: { query: string; sort: "date" | "title" }): Promise<Article[]>;
  get(id: string): Promise<Article | null>;
  create(input: { title: string; subtitle: string; content: string; folderId?: string | null }): Promise<Article>;
  update(id: string, input: { title: string; subtitle: string; content: string }): Promise<void>;
  remove(id: string): Promise<void>;
  setStatus(id: string, learned: boolean): Promise<void>;
}

export interface NoteCreateInput {
  articleId: string;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  selectedText: string;
  noteText: string;
  style: NoteStyle;
  quotePrefix: string;
  quoteSuffix: string;
}

/** 重定位成功后的新锚点（TextPosition + 新的 quote 上下文） */
export interface NoteAnchor {
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  quotePrefix: string;
  quoteSuffix: string;
  /** 手动重定位且正文被改写时，同步更新选中原文（自动重定位不传，保留原值） */
  selectedText?: string;
}

export interface NoteRepo {
  listByArticle(articleId: string): Promise<Note[]>;
  createNote(input: NoteCreateInput): Promise<Note>;
  updateNote(id: string, input: { noteText: string; style: NoteStyle }): Promise<void>;
  /** 重定位：回写新的 position 与 quote 上下文，anchor_status 置回 anchored */
  relocateNote(id: string, anchor: NoteAnchor): Promise<void>;
  /** 重定位失败：anchor_status='orphan'，不出现在正文（设计方案 6.1） */
  markNoteOrphan(id: string): Promise<void>;
  removeNote(id: string): Promise<void>;
}

export type AppRepo = ArticleRepo & NoteRepo & VocabRepo & ActivityRepo & BackupRepo & FolderRepo;

/** 文件夹（v1.6：文章库左侧分类侧栏，拖拽归类） */
export interface Folder {
  id: string;
  name: string;
}

export interface FolderRepo {
  listFolders(): Promise<Folder[]>;
  createFolder(name: string): Promise<Folder>;
  renameFolder(id: string, name: string): Promise<void>;
  /** 删除文件夹：其中文章回到未分类（folder_id = NULL），不删文章 */
  removeFolder(id: string): Promise<void>;
  /** 拖拽归类：folderId 传 null = 移入未分类 */
  setArticleFolder(articleId: string, folderId: string | null): Promise<void>;
}

/** 单日活动计数（本地时区日期，日历/统计共用，设计方案 4.5/4.6；v1.4 起含复习） */
export interface ActivityDay {
  /** YYYY-MM-DD（本地时区） */
  date: string;
  /** 当天新增文章数（花瓣数） */
  articles: number;
  /** 当天新增笔记/高亮数 */
  notes: number;
  /** 当天标记已学篇数 */
  learned: number;
  /** 当天完成复习的词汇数（v1.4：复习也算学习行为，保持连续打卡） */
  reviews: number;
}

export interface ActivityRepo {
  /** 仅返回有活动的日期；时间按本地时区归日 */
  listActivity(): Promise<ActivityDay[]>;
}

/** 全量备份（设计方案 4.7）：原始行级数据，含软删除行；folders 为 v1.6 新增（旧备份文件无此字段） */
export interface BackupData {
  version: number;
  exportedAt: string;
  articles: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  vocabulary: Record<string, unknown>[];
  vocab_sources: Record<string, unknown>[];
  folders?: Record<string, unknown>[];
}

export type ImportMode = "overwrite" | "merge";

export interface BackupRepo {
  exportAll(): Promise<BackupData>;
  importAll(data: BackupData, mode: ImportMode): Promise<void>;
}

/** 词汇出处：一条笔记在某篇文章中的锚点（设计方案 4.4） */
export interface VocabSourceRef {
  noteId: string;
  articleId: string;
  articleTitle: string;
  articleDate: string;
  selectedText: string;
  noteText: string;
  style: NoteStyle;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
  noteDate: string;
}

export interface VocabularyItem {
  id: string;
  term: string;
  favorite: boolean;
  status: VocabStatus;
  createdAt: string;
  sources: VocabSourceRef[];
  /** FSRS 下次到期时间（null = 新词，立即进复习队列；设计方案 11.1） */
  dueAt: string | null;
  /** ts-fsrs 卡片状态 JSON（null = 新词） */
  fsrsCard: string | null;
}

/** FSRS 评分（ts-fsrs Rating：1 忘记 / 2 困难 / 3 良好 / 4 简单） */
export type ReviewRating = 1 | 2 | 3 | 4;

export interface VocabRepo {
  /** 全量词汇 + 出处（数据量个人级，页面本地筛选/排序） */
  listVocab(): Promise<VocabularyItem[]>;
  updateVocab(id: string, input: { favorite?: boolean; status?: VocabStatus }): Promise<void>;
  /** FSRS 复习：按评分更新卡片状态与到期时间（设计方案 11.1） */
  reviewVocab(id: string, rating: ReviewRating): Promise<void>;
  /** 彻底删除（区别于取消收藏 / 不再收录） */
  removeVocab(id: string): Promise<void>;
}
