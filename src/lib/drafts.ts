import type { ArticleKind } from "../types";

export interface Draft {
  title: string;
  subtitle: string;
  content: string;
  kind?: ArticleKind;
  articleId: string | null;
  baseRevision: number;
  updatedAt: string;
}
const key = (id: string | null) => "reading-practice.draft." + (id ?? "new");
export function loadDraft(id: string | null): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(key(id)) ?? "null");
    if (
      d &&
      d.articleId === id &&
      typeof d.content === "string" &&
      typeof d.title === "string" &&
      typeof d.subtitle === "string"
    ) {
      if (d.kind !== "practice" && d.kind !== "article") delete d.kind;
      return d;
    }
    return null;
  } catch {
    return null;
  }
}
export function saveDraft(draft: Draft) {
  localStorage.setItem(key(draft.articleId), JSON.stringify(draft));
}
export function clearDraft(id: string | null) {
  localStorage.removeItem(key(id));
}
