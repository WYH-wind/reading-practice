import { createStoreRepo, type StoreAdapter } from "./storeRepo";
import { emptyData, normalizeBackup, type StoreData } from "./schema";

const KEY = "reading-practice.dev";
/** Upgrade the legacy browser fixture without throwing away its original representation. */
function legacy(value: Record<string, any>): StoreData {
  const d = emptyData();
  d.articles = (value.articles ?? []).map((a: any) => ({
    id: a.id,
    title: a.title,
    subtitle: a.subtitle ?? "",
    content: a.content,
    status: a.status,
    word_count: a.wordCount,
    created_at: a.createdAt,
    updated_at: a.updatedAt,
    learned_at: a.learnedAt,
    deleted_at: a.deletedAt ?? null,
    folder_id: a.folderId ?? null,
  }));
  d.notes = (value.notes ?? []).map((n: any) => ({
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
  d.folders = (value.folders ?? []).map((f: any) => ({
    id: f.id,
    name: f.name,
    sort_order: 0,
    created_at: f.createdAt,
    updated_at: f.createdAt,
    deleted_at: f.deletedAt,
  }));
  for (const v of value.vocab ?? []) {
    d.vocabulary.push({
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
    for (const s of v.sources ?? []) {
      if (!d.articles.some((a) => a.id === s.articleId))
        d.articles.push({
          id: s.articleId || "archived-" + s.noteId,
          title: s.articleTitle || "已删除文章",
          subtitle: "",
          content: s.selectedText || " ",
          status: "new",
          word_count: 0,
          created_at: s.articleDate || s.noteDate,
          updated_at: s.noteDate,
          deleted_at: s.noteDate,
          learned_at: null,
          folder_id: null,
        });
      if (!d.notes.some((n) => n.id === s.noteId))
        d.notes.push({
          id: s.noteId,
          article_id: s.articleId || "archived-" + s.noteId,
          paragraph_index: 0,
          start_offset: 0,
          end_offset: Math.max(1, (s.selectedText ?? "").length),
          selected_text: s.selectedText ?? "",
          note_text: s.noteText ?? "",
          style: s.style ?? "underline",
          quote_prefix: "",
          quote_suffix: "",
          anchor_status: "orphan",
          created_at: s.noteDate,
          updated_at: s.noteDate,
          deleted_at: s.noteDate,
        });
      d.vocab_sources.push({
        vocab_id: v.id,
        note_id: s.noteId,
        updated_at: s.noteDate,
        source_snapshot: JSON.stringify(s),
      });
    }
  }
  return normalizeBackup(d);
}
export function createMemoryAdapter(
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): StoreAdapter {
  return {
    async load() {
      const raw = storage.getItem(KEY);
      if (!raw) return { data: emptyData(), revision: 0 };
      const parsed = JSON.parse(raw);
      if (parsed.format === 2)
        return {
          data: normalizeBackup(parsed.data),
          revision: parsed.revision,
        };
      storage.setItem(KEY + ".legacy", raw);
      return { data: legacy(parsed), revision: 0 };
    },
    async commit(_previous, next, revision) {
      const raw = storage.getItem(KEY);
      const current = raw ? JSON.parse(raw) : null;
      if ((current?.format === 2 ? current.revision : 0) !== revision)
        throw new Error("数据已在另一窗口更新，请重试");
      const nextRevision = revision + 1;
      storage.setItem(
        KEY,
        JSON.stringify({ format: 2, revision: nextRevision, data: next }),
      );
      return nextRevision;
    },
  };
}
export function createMemoryRepo(
  storage?: Pick<Storage, "getItem" | "setItem">,
) {
  return createStoreRepo(createMemoryAdapter(storage));
}
