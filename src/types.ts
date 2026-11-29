export type ArticleStatus = "new" | "learning" | "learned"; // learning = 有笔记推导（设计方案 3）
export type ArticleKind = "article" | "practice";
export const ARTICLE_KIND_LABEL: Record<ArticleKind, string> = {
  article: "文章",
  practice: "练习",
};

export interface Article {
  id: string;
  title: string;
  subtitle: string;
  content: string;
  kind: ArticleKind;
  status: ArticleStatus;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  learnedAt: string | null;
  /** 所属文件夹（null = 未分类，v1.6） */
  folderId: string | null;
  revision?: number;
  lastOpenedAt?: string | null;
  readingPosition?: number;
  deletedAt?: string | null;
}

export type NoteStyle = "underline" | "highlight";
export type AnchorStatus = "anchored" | "orphan";

/** 笔记标注：W3C 双 selector（TextPosition + TextQuote，设计方案 3 / 6.1） */
export interface Note {
  id: string;
  articleId: string;
  paragraphIndex: number; // 第几段（从 0 起）
  endParagraphIndex?: number;
  startOffset: number; // 段内起始字符偏移
  endOffset: number; // 段内结束字符偏移
  selectedText: string; // 选中原文（TextQuoteSelector.exact）
  noteText: string;
  style: NoteStyle;
  quotePrefix: string; // 选中处前 32 字符（重定位消歧）
  quoteSuffix: string; // 选中处后 32 字符（重定位消歧）
  anchorStatus: AnchorStatus;
  createdAt: string;
  updatedAt: string;
}
