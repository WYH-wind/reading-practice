import type { Article, Note } from "../types";
import type {
  AppRepo,
  ArticleRevision,
  ImportMode,
  ImportReport,
  NoteCreateInput,
  ReviewResult,
  VocabSourceRef,
  VocabularyItem,
} from "./repo";
import {
  normalizeBackup,
  rowKey,
  TABLES,
  type StoreData,
  type Row,
  type Table,
} from "./schema";
import { blockTexts, countWordsHtml, ensureArticleHtml } from "../lib/html";
import { extractSentence, locateAnchor, normalizeTerm } from "../lib/anchor";
import { localDateKey } from "../lib/activity";
import { isDue, reviewCard } from "../lib/review";
import { recordFailure } from "../lib/diagnostics";
import { lookupDict } from "../lib/dict";

export interface StoreAdapter {
  load(): Promise<{ data: StoreData; revision: number }>;
  commit(
    previous: StoreData,
    next: StoreData,
    revision: number,
    replace?: boolean,
  ): Promise<number>;
}
export const clone = <T>(v: T): T =>
  v === undefined ? v : JSON.parse(JSON.stringify(v));
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const active = (r: Row) => !r.deleted_at;
function article(r: Row, data: StoreData, noted?: Set<unknown>): Article {
  return {
    id: String(r.id),
    title: String(r.title),
    subtitle: String(r.subtitle),
    content: String(r.content),
    kind: r.kind === "practice" ? "practice" : "article",
    status:
      r.status === "learned"
        ? "learned"
        : r.last_opened_at ||
            (noted
              ? noted.has(r.id)
              : data.notes.some((n) => n.article_id === r.id && active(n)))
          ? "learning"
          : "new",
    wordCount: Number(r.word_count),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    learnedAt: r.learned_at as string | null,
    folderId: r.folder_id as string | null,
    revision: Number(r.revision),
    lastOpenedAt: r.last_opened_at as string | null,
    readingPosition: Number(r.reading_position),
    deletedAt: r.deleted_at as string | null,
  };
}
function note(r: Row): Note {
  return {
    id: String(r.id),
    articleId: String(r.article_id),
    paragraphIndex: Number(r.paragraph_index),
    endParagraphIndex: Number(r.end_paragraph_index),
    startOffset: Number(r.start_offset),
    endOffset: Number(r.end_offset),
    selectedText: String(r.selected_text),
    noteText: String(r.note_text),
    style: r.style === "highlight" ? "highlight" : "underline",
    quotePrefix: String(r.quote_prefix),
    quoteSuffix: String(r.quote_suffix),
    anchorStatus: r.anchor_status === "orphan" ? "orphan" : "anchored",
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
function requireRow(data: StoreData, table: Table, id: string): Row {
  const row = data[table].find((r) => r.id === id && active(r));
  if (!row) throw new Error("资料不存在或已移入回收站");
  return row;
}
function event(
  data: StoreData,
  kind: string,
  entityId: string,
  time = now(),
  id: string = uuid(),
) {
  data.activity_events.push({
    id,
    kind,
    entity_id: entityId,
    occurred_at: time,
  });
}
interface SourceIndex {
  articles: Map<unknown, Row>;
  notes: Map<unknown, Row>;
  sources: Map<unknown, Row[]>;
  paras: Map<unknown, string[]>;
}
function source(data: StoreData, n: Row, index?: SourceIndex): VocabSourceRef {
  const a = index
    ? index.articles.get(n.article_id)
    : data.articles.find((a) => a.id === n.article_id);
  let paras = index?.paras.get(n.article_id);
  if (!paras) {
    paras = a ? blockTexts(String(a.content)) : [];
    index?.paras.set(n.article_id, paras);
  }
  const span = note(n);
  return {
    noteId: String(n.id),
    articleId: String(n.article_id),
    articleTitle: String(a?.title ?? "已删除文章"),
    articleDate: String(a?.created_at ?? n.created_at),
    selectedText: String(n.selected_text),
    noteText: String(n.note_text),
    style: span.style,
    paragraphIndex: span.paragraphIndex,
    endParagraphIndex: span.endParagraphIndex,
    startOffset: span.startOffset,
    endOffset: span.endOffset,
    noteDate: String(n.created_at),
    archived: !!n.deleted_at || !!a?.deleted_at,
    sentence:
      span.endParagraphIndex !== span.paragraphIndex
        ? span.selectedText
        : extractSentence(
            paras[span.paragraphIndex] ?? span.selectedText,
            span.startOffset,
            span.endOffset,
          ),
  };
}
function vocab(
  data: StoreData,
  r: Row,
  index?: SourceIndex,
  includeSources = true,
): VocabularyItem {
  const sources = (
    includeSources
      ? index
        ? (index.sources.get(r.id) ?? [])
        : data.vocab_sources.filter((s) => s.vocab_id === r.id)
      : []
  )
    .map((s) => {
      const n = index
        ? index.notes.get(s.note_id)
        : data.notes.find((n) => n.id === s.note_id);
      const a =
        n &&
        (index
          ? index.articles.get(n.article_id)
          : data.articles.find((a) => a.id === n.article_id));
      if (n && active(n) && n.anchor_status === "anchored" && a && active(a))
        return source(data, n, index);
      try {
        const saved = JSON.parse(String(s.source_snapshot));
        if (saved.noteId) return { ...saved, archived: true } as VocabSourceRef;
      } catch {
        /* retained row may predate snapshots */
      }
      return n ? { ...source(data, n, index), archived: true } : null;
    })
    .filter((s): s is VocabSourceRef => s !== null);
  return {
    id: String(r.id),
    term: String(r.term),
    favorite: !!r.favorite,
    status: r.status as VocabularyItem["status"],
    createdAt: String(r.created_at),
    sources,
    dueAt: r.due_at as string | null,
    fsrsCard: r.fsrs_card as string | null,
    reviewEnabled: !!r.review_enabled,
    definition: String(r.definition ?? ""),
    lemma: String(r.lemma ?? r.term),
    surface: String(r.surface ?? r.term),
  };
}
function collect(data: StoreData, n: Row) {
  const surface = String(n.selected_text);
  const term = normalizeTerm(lookupDict(surface)?.lemma ?? surface);
  if (!term) throw new Error("选区无法作为词条收录");
  const t = now();
  let v = data.vocabulary.find((v) => v.term === term);
  if (v?.status === "ignored" && !v.deleted_at)
    throw new Error("此词已关闭自动收录，请先在词汇库恢复");
  if (!v) {
    v = {
      id: uuid(),
      term,
      favorite: 1,
      status: "learning",
      created_at: t,
      updated_at: t,
      deleted_at: null,
      fsrs_card: null,
      due_at: null,
      last_review_at: null,
      review_enabled: 1,
      definition: String(n.note_text),
      lemma: term,
      surface: String(n.selected_text),
    };
    data.vocabulary.push(v);
  } else if (v.deleted_at)
    Object.assign(v, { deleted_at: null, updated_at: t });
  if (
    !data.vocab_sources.some((s) => s.vocab_id === v!.id && s.note_id === n.id)
  )
    data.vocab_sources.push({
      vocab_id: v.id,
      note_id: n.id,
      updated_at: t,
      source_snapshot: JSON.stringify(source(data, n)),
    });
}
function captureSources(data: StoreData, noteIds: Set<unknown>) {
  for (const s of data.vocab_sources)
    if (noteIds.has(s.note_id)) {
      const n = data.notes.find((n) => n.id === s.note_id);
      if (n) s.source_snapshot = JSON.stringify(source(data, n));
    }
}
function selectedRange(
  paras: string[],
  span: {
    paragraphIndex: number;
    endParagraphIndex?: number;
    startOffset: number;
    endOffset: number;
  },
): string | null {
  const { paragraphIndex: start, startOffset, endOffset } = span;
  const end = span.endParagraphIndex ?? start;
  if (
    ![start, end, startOffset, endOffset].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    end < start ||
    end >= paras.length ||
    startOffset > paras[start].length ||
    endOffset > paras[end].length ||
    (start === end && endOffset <= startOffset)
  )
    return null;
  return start === end
    ? paras[start].slice(startOffset, endOffset)
    : [
        paras[start].slice(startOffset),
        ...paras.slice(start + 1, end),
        paras[end].slice(0, endOffset),
      ].join("\n\n");
}
function historyId(kind: string, entity: unknown, time: unknown): string {
  const text = `${kind}|${entity}|${time}`;
  let hash = 0xcbf29ce484222325n;
  for (const c of text)
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt(c.codePointAt(0)!)) * 0x100000001b3n,
    );
  return `legacy-${kind}-${hash.toString(16)}`;
}
function seedHistory(data: StoreData): boolean {
  if (data.activity_events.length || data.review_logs.length) return false;
  const add = (kind: string, entity: unknown, time: unknown) =>
    event(
      data,
      kind,
      String(entity),
      String(time),
      historyId(kind, entity, time),
    );
  for (const a of data.articles) {
    add("article", a.id, a.created_at);
    if (a.learned_at) add("learned", a.id, a.learned_at);
  }
  for (const n of data.notes) add("note", n.id, n.created_at);
  for (const v of data.vocabulary)
    if (v.last_review_at) add("legacy_review", v.id, v.last_review_at);
  return data.activity_events.length > 0;
}
function mergeData(
  base: StoreData,
  incoming: StoreData,
  mode: ImportMode,
): { data: StoreData; report: ImportReport } {
  seedHistory(incoming);
  const report: ImportReport = {
    added: 0,
    updated: 0,
    skipped: 0,
    conflicts: [],
  };
  if (mode === "overwrite")
    return {
      data: clone(incoming),
      report: {
        ...report,
        added: TABLES.reduce((n, t) => n + incoming[t].length, 0),
      },
    };
  const data = clone(base),
    input = clone(incoming),
    remap = new Map<string, string>();
  const terms = new Map(data.vocabulary.map((v) => [v.term, v]));
  for (const v of input.vocabulary) {
    const candidate = terms.get(v.term);
    const same = candidate?.id !== v.id ? candidate : undefined;
    if (same) {
      remap.set(String(v.id), String(same.id));
      report.conflicts.push(`词条「${v.term}」合并到已有条目，保留已有排程`);
    }
  }
  input.vocabulary = input.vocabulary.filter((v) => !remap.has(String(v.id)));
  for (const table of ["vocab_sources", "review_logs"] as const)
    for (const r of input[table])
      r.vocab_id = remap.get(String(r.vocab_id)) ?? r.vocab_id;
  for (const table of TABLES) {
    const index = new Map(data[table].map((r, i) => [rowKey(table, r), i]));
    for (const r of input[table]) {
      const key = rowKey(table, r),
        pos = index.get(key);
      if (pos === undefined) {
        index.set(key, data[table].length);
        data[table].push(r);
        report.added++;
      } else if (
        mode === "newer" &&
        r.updated_at &&
        String(r.updated_at) > String(data[table][pos].updated_at ?? "")
      ) {
        data[table][pos] = r;
        report.updated++;
      } else report.skipped++;
    }
  }
  const previousArticles = new Map(base.articles.map((a) => [a.id, a]));
  const incomingArticles = new Map(incoming.articles.map((a) => [a.id, a]));
  const currentArticles = new Map(data.articles.map((a) => [a.id, a]));
  const changed = new Set(
    data.articles
      .filter((a) => {
        const previous = previousArticles.get(a.id),
          other = incomingArticles.get(a.id);
        return (
          (previous && previous.content !== a.content) ||
          (other && other.content !== a.content)
        );
      })
      .map((a) => a.id),
  );
  for (const n of data.notes)
    if (changed.has(n.article_id) && active(n)) {
      const a = currentArticles.get(n.article_id)!;
      const anchor = locateAnchor(blockTexts(String(a.content)), note(n));
      if (anchor)
        Object.assign(n, {
          paragraph_index: anchor.paragraphIndex,
          end_paragraph_index:
            anchor.endParagraphIndex ?? anchor.paragraphIndex,
          start_offset: anchor.startOffset,
          end_offset: anchor.endOffset,
          quote_prefix: anchor.quotePrefix,
          quote_suffix: anchor.quoteSuffix,
          anchor_status: "anchored",
        });
      else n.anchor_status = "orphan";
    }
  data.clientData = {
    ...base.clientData,
    ...(mode === "newer" ? incoming.clientData : {}),
  };
  return { data: normalizeBackup(data), report };
}

/** One domain implementation. Persistence must finish before the in-memory state is published. */
export function createStoreRepo(adapter: StoreAdapter): AppRepo {
  let state: StoreData | null = null,
    revision = 0,
    init: Promise<void> | null = null,
    tail: Promise<unknown> = Promise.resolve();
  async function ready() {
    if (!init)
      init = (async () => {
        const loaded = await adapter.load();
        if (!Number.isSafeInteger(loaded.revision) || loaded.revision < 0)
          throw new Error("存储修订信息损坏，请保留原始数据并从有效备份恢复");
        const next = normalizeBackup(loaded.data);
        revision = loaded.revision;
        if (seedHistory(next))
          revision = await adapter.commit(loaded.data, next, revision);
        state = next;
      })().catch((e) => {
        init = null;
        throw e;
      });
    await init;
  }
  async function read<T>(fn: (data: StoreData) => T): Promise<T> {
    await tail.catch(() => {});
    await ready();
    return clone(fn(state!));
  }
  function mutate<T>(fn: (data: StoreData) => T, replace = false): Promise<T> {
    const task = tail
      .catch(() => {})
      .then(async () => {
        await ready();
        const next = clone(state!);
        const result = fn(next);
        try {
          revision = await adapter.commit(state!, next, revision, replace);
        } catch (e) {
          recordFailure("storage-write");
          state = null;
          init = null;
          throw e;
        }
        state = next;
        if (typeof window !== "undefined")
          window.dispatchEvent(new Event("rp-data"));
        return clone(result);
      });
    tail = task;
    return task;
  }
  return {
    list: (opts) =>
      read((d) => {
        const noted = new Set(d.notes.filter(active).map((n) => n.article_id));
        return d.articles
          .filter(active)
          .map((r) => article(r, d, noted))
          .filter(
            (a) =>
              !opts.query ||
              `${a.title}\n${a.subtitle}\n${blockTexts(a.content).join("\n")}`
                .toLowerCase()
                .includes(opts.query.trim().toLowerCase()),
          )
          .sort((a, b) =>
            opts.sort === "title"
              ? a.title.localeCompare(b.title)
              : b.createdAt.localeCompare(a.createdAt),
          );
      }),
    get: (id) =>
      read((d) => {
        const a = d.articles.find((r) => r.id === id && active(r));
        return a ? article(a, d) : null;
      }),
    create: (input) =>
      mutate((d) => {
        if (input.folderId) requireRow(d, "folders", input.folderId);
        const t = now(),
          content = ensureArticleHtml(input.content);
        if (!blockTexts(content).join("").trim())
          throw new Error("正文不能为空");
        const r: Row = {
          id: uuid(),
          title:
            input.title.trim() ||
            blockTexts(content)[0]?.slice(0, 120) ||
            "无标题",
          subtitle: input.subtitle.trim(),
          content,
          kind: input.kind ?? "article",
          status: "new",
          word_count: countWordsHtml(content),
          created_at: t,
          updated_at: t,
          learned_at: null,
          deleted_at: null,
          folder_id: input.folderId ?? null,
          revision: 1,
          last_opened_at: null,
          reading_position: 0,
        };
        d.articles.push(r);
        event(d, "article", String(r.id), t);
        return article(r, d);
      }),
    update: (id, input) =>
      mutate((d) => {
        const a = requireRow(d, "articles", id);
        if (
          input.expectedRevision !== undefined &&
          input.expectedRevision !== a.revision
        )
          throw new Error(
            "文章已在其他编辑会话更新。草稿已保留，请重新载入后比较。",
          );
        const content = ensureArticleHtml(input.content),
          paras = blockTexts(content),
          t = now();
        if (!paras.join("").trim()) throw new Error("正文不能为空");
        captureSources(
          d,
          new Set(d.notes.filter((n) => n.article_id === id).map((n) => n.id)),
        );
        d.article_revisions.push({
          id: uuid(),
          article_id: id,
          revision: a.revision,
          title: a.title,
          subtitle: a.subtitle,
          content: a.content,
          created_at: t,
        });
        for (const n of d.notes.filter(
          (n) => n.article_id === id && active(n),
        )) {
          const relocated = locateAnchor(paras, note(n));
          if (relocated)
            Object.assign(n, {
              paragraph_index: relocated.paragraphIndex,
              end_paragraph_index:
                relocated.endParagraphIndex ?? relocated.paragraphIndex,
              start_offset: relocated.startOffset,
              end_offset: relocated.endOffset,
              quote_prefix: relocated.quotePrefix,
              quote_suffix: relocated.quoteSuffix,
              anchor_status: "anchored",
              updated_at: t,
            });
          else Object.assign(n, { anchor_status: "orphan", updated_at: t });
        }
        Object.assign(a, {
          title: input.title.trim() || paras[0]?.slice(0, 120) || "无标题",
          subtitle: input.subtitle.trim(),
          content,
          kind: input.kind ?? a.kind,
          word_count: countWordsHtml(content),
          revision: Number(a.revision) + 1,
          updated_at: t,
        });
      }),
    remove: (id) =>
      mutate((d) => {
        const a = requireRow(d, "articles", id);
        captureSources(
          d,
          new Set(d.notes.filter((n) => n.article_id === id).map((n) => n.id)),
        );
        a.deleted_at = now();
        a.updated_at = a.deleted_at;
      }),
    setStatus: (id, learned) =>
      mutate((d) => {
        const a = requireRow(d, "articles", id),
          t = now();
        Object.assign(a, {
          status: learned ? "learned" : "new",
          learned_at: learned ? t : null,
          updated_at: t,
        });
        if (learned) event(d, "learned", id, t);
      }),
    markOpened: (id, position) =>
      mutate((d) => {
        const a = requireRow(d, "articles", id);
        const firstToday =
          !a.last_opened_at ||
          localDateKey(String(a.last_opened_at)) !== localDateKey(now());
        a.last_opened_at = now();
        if (position !== undefined)
          a.reading_position = Math.max(0, Math.floor(position));
        if (firstToday) event(d, "reading", id);
      }),
    listRevisions: (id) =>
      read((d) =>
        d.article_revisions
          .filter((r) => r.article_id === id)
          .sort((a, b) => Number(b.revision) - Number(a.revision))
          .map(
            (r) =>
              ({
                id: String(r.id),
                articleId: id,
                revision: Number(r.revision),
                title: String(r.title),
                subtitle: String(r.subtitle),
                content: String(r.content),
                createdAt: String(r.created_at),
              }) as ArticleRevision,
          ),
      ),
    listByArticle: (id) =>
      read((d) =>
        d.notes
          .filter((n) => n.article_id === id && active(n))
          .sort((a, b) =>
            String(a.created_at).localeCompare(String(b.created_at)),
          )
          .map(note),
      ),
    createNote: (input: NoteCreateInput) =>
      mutate((d) => {
        const a = requireRow(d, "articles", input.articleId),
          paras = blockTexts(String(a.content));
        const end = input.endParagraphIndex ?? input.paragraphIndex;
        const selected = selectedRange(paras, input);
        if (!selected || selected !== input.selectedText)
          throw new Error("正文已变化，请重新选择需要标注的原文");
        const t = now(),
          r: Row = {
            id: uuid(),
            article_id: input.articleId,
            paragraph_index: input.paragraphIndex,
            end_paragraph_index: end,
            start_offset: input.startOffset,
            end_offset: input.endOffset,
            selected_text: selected,
            note_text: input.noteText,
            style: input.style,
            quote_prefix: input.quotePrefix,
            quote_suffix: input.quoteSuffix,
            anchor_status: "anchored",
            created_at: t,
            updated_at: t,
            deleted_at: null,
          };
        d.notes.push(r);
        event(d, "note", String(r.id), t);
        if (input.collect) collect(d, r);
        return note(r);
      }),
    updateNote: (id, input) =>
      mutate((d) => {
        const n = requireRow(d, "notes", id);
        Object.assign(n, {
          note_text: input.noteText,
          style: input.style,
          updated_at: now(),
        });
        if (input.collect) collect(d, n);
      }),
    relocateNote: (id, anchor) =>
      mutate((d) => {
        const n = requireRow(d, "notes", id);
        const a = requireRow(d, "articles", String(n.article_id));
        const selected = selectedRange(blockTexts(String(a.content)), anchor);
        if (!selected || selected !== (anchor.selectedText ?? n.selected_text))
          throw new Error("标注范围与正文不一致，请重新选择");
        Object.assign(n, {
          paragraph_index: anchor.paragraphIndex,
          end_paragraph_index:
            anchor.endParagraphIndex ?? anchor.paragraphIndex,
          start_offset: anchor.startOffset,
          end_offset: anchor.endOffset,
          quote_prefix: anchor.quotePrefix,
          quote_suffix: anchor.quoteSuffix,
          selected_text: anchor.selectedText ?? n.selected_text,
          anchor_status: "anchored",
          updated_at: now(),
        });
      }),
    markNoteOrphan: (id) =>
      mutate((d) => {
        const n = requireRow(d, "notes", id);
        Object.assign(n, { anchor_status: "orphan", updated_at: now() });
      }),
    removeNote: (id) =>
      mutate((d) => {
        const n = requireRow(d, "notes", id);
        captureSources(d, new Set([id]));
        Object.assign(n, { deleted_at: now(), updated_at: now() });
      }),
    collectNote: (id) => mutate((d) => collect(d, requireRow(d, "notes", id))),
    listVocab: (opts) =>
      read((d) => {
        const index: SourceIndex = {
          articles: new Map(d.articles.map((a) => [a.id, a])),
          notes: new Map(d.notes.map((n) => [n.id, n])),
          sources: new Map(),
          paras: new Map(),
        };
        if (opts?.sources !== false)
          for (const s of d.vocab_sources) {
            const list = index.sources.get(s.vocab_id) ?? [];
            list.push(s);
            index.sources.set(s.vocab_id, list);
          }
        return d.vocabulary
          .filter(active)
          .map((v) => vocab(d, v, index, opts?.sources !== false));
      }),
    reviewCounts: () =>
      read((d) => {
        const enabled = d.vocabulary.filter(
          (v) => active(v) && v.review_enabled && v.status === "learning",
        );
        return {
          due: enabled.filter((v) => isDue(v.due_at as string | null)).length,
          fresh: enabled.filter((v) => !v.due_at).length,
        };
      }),
    updateVocab: (id, input) =>
      mutate((d) => {
        const v = requireRow(d, "vocabulary", id);
        if (input.favorite !== undefined) v.favorite = input.favorite ? 1 : 0;
        if (input.status !== undefined) v.status = input.status;
        if (input.reviewEnabled !== undefined)
          v.review_enabled = input.reviewEnabled ? 1 : 0;
        if (input.definition !== undefined) v.definition = input.definition;
        if (input.status === "ignored" || input.status === "mastered")
          v.review_enabled = 0;
        v.updated_at = now();
      }),
    reviewVocab: (id, rating, requestId = uuid()) =>
      mutate((d) => {
        const existing = d.review_logs.find((r) => r.id === requestId);
        if (existing) {
          if (existing.vocab_id !== id || existing.rating !== rating)
            throw new Error("重复评分请求不匹配");
          const result = JSON.parse(String(existing.after_card));
          return {
            logId: requestId,
            cardJson: String(existing.after_card),
            dueAt: String(existing.after_due),
            intervalDays: result.scheduled_days,
            suggestMastered: result.scheduled_days >= 30,
          } as ReviewResult;
        }
        const v = requireRow(d, "vocabulary", id);
        if (
          !v.review_enabled ||
          v.status !== "learning" ||
          !isDue(v.due_at as string | null)
        )
          throw new Error("这张卡尚未到期或已暂停，请刷新复习列表");
        const t = now(),
          outcome = reviewCard(
            v.fsrs_card as string | null,
            rating,
            new Date(t),
          );
        d.review_logs.push({
          id: requestId,
          vocab_id: id,
          rating,
          reviewed_at: t,
          before_card: v.fsrs_card,
          after_card: outcome.cardJson,
          before_due: v.due_at,
          after_due: outcome.dueAt,
          undone_at: null,
        });
        Object.assign(v, {
          fsrs_card: outcome.cardJson,
          due_at: outcome.dueAt,
          last_review_at: t,
          updated_at: t,
        });
        return { ...outcome, logId: requestId };
      }),
    undoReview: (logId) =>
      mutate((d) => {
        const log = d.review_logs.find((r) => r.id === logId && !r.undone_at);
        if (!log) throw new Error("此评分已经撤销或不存在");
        const v = requireRow(d, "vocabulary", String(log.vocab_id));
        const logs = d.review_logs.filter(
          (r) => r.vocab_id === v.id && !r.undone_at,
        );
        if (logs.at(-1)?.id !== logId)
          throw new Error("只能撤销该词最近一次评分");
        log.undone_at = now();
        Object.assign(v, {
          fsrs_card: log.before_card,
          due_at: log.before_due,
          last_review_at: logs.at(-2)?.reviewed_at ?? null,
          updated_at: now(),
        });
      }),
    listReviewLog: () =>
      read((d) =>
        d.review_logs.map((r) => ({
          id: String(r.id),
          vocabId: String(r.vocab_id),
          rating: Number(r.rating) as 1 | 2 | 3 | 4,
          reviewedAt: String(r.reviewed_at),
          undoneAt: r.undone_at as string | null,
          newCard: r.before_card === null,
        })),
      ),
    removeVocab: (id) =>
      mutate((d) => {
        const v = requireRow(d, "vocabulary", id);
        v.deleted_at = now();
        v.updated_at = now();
      }),
    listFolders: () =>
      read((d) =>
        d.folders
          .filter(active)
          .sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
          .map((r) => ({ id: String(r.id), name: String(r.name) })),
      ),
    createFolder: (name) =>
      mutate((d) => {
        const text = name.trim();
        if (!text) throw new Error("文件夹名称不能为空");
        if (d.folders.some((f) => active(f) && f.name === text))
          throw new Error("已有同名文件夹");
        const t = now(),
          r = {
            id: uuid(),
            name: text,
            sort_order: d.folders.length,
            created_at: t,
            updated_at: t,
            deleted_at: null,
          };
        d.folders.push(r);
        return { id: r.id, name: r.name };
      }),
    renameFolder: (id, name) =>
      mutate((d) => {
        const text = name.trim();
        if (!text) throw new Error("名称不能为空");
        if (d.folders.some((f) => active(f) && f.id !== id && f.name === text))
          throw new Error("已有同名文件夹");
        Object.assign(requireRow(d, "folders", id), {
          name: text,
          updated_at: now(),
        });
      }),
    removeFolder: (id) =>
      mutate((d) => {
        Object.assign(requireRow(d, "folders", id), {
          deleted_at: now(),
          updated_at: now(),
        });
        for (const a of d.articles)
          if (a.folder_id === id)
            Object.assign(a, { folder_id: null, updated_at: now() });
      }),
    setArticleFolder: (id, folderId) =>
      mutate((d) => {
        if (folderId) requireRow(d, "folders", folderId);
        Object.assign(requireRow(d, "articles", id), {
          folder_id: folderId,
          updated_at: now(),
        });
      }),
    setArticlesFolder: (ids, folderId) =>
      mutate((d) => {
        if (folderId) requireRow(d, "folders", folderId);
        const articles = ids.map((id) => requireRow(d, "articles", id));
        for (const a of articles)
          Object.assign(a, { folder_id: folderId, updated_at: now() });
      }),
    listActivity: () =>
      read((d) => {
        const map = new Map<
          string,
          {
            date: string;
            articles: number;
            notes: number;
            learned: number;
            reviews: number;
            reading: number;
          }
        >();
        const touch = (iso: string) => {
          const date = localDateKey(iso);
          if (!map.has(date))
            map.set(date, {
              date,
              articles: 0,
              notes: 0,
              learned: 0,
              reviews: 0,
              reading: 0,
            });
          return map.get(date)!;
        };
        for (const e of d.activity_events) {
          const day = touch(String(e.occurred_at));
          const key = (
            {
              article: "articles",
              note: "notes",
              learned: "learned",
              reading: "reading",
              legacy_review: "reviews",
            } as const
          )[String(e.kind) as "article"];
          if (key) day[key]++;
        }
        for (const r of d.review_logs)
          if (!r.undone_at) touch(String(r.reviewed_at)).reviews++;
        return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
      }),
    exportAll: () => read((d) => ({ ...d, version: 2, exportedAt: now() })),
    previewImport: (input, mode) =>
      read((d) => mergeData(d, normalizeBackup(input), mode).report),
    importAll: async (input, mode) => {
      const incoming = normalizeBackup(input);
      return mutate((d) => {
        const merged = mergeData(d, incoming, mode);
        Object.assign(d, merged.data);
        seedHistory(d);
        return merged.report;
      }, mode === "overwrite");
    },
    listTrash: () =>
      read((d) =>
        (["articles", "notes", "vocabulary"] as const).flatMap((t) =>
          d[t]
            .filter((r) => !!r.deleted_at)
            .map((r) => ({
              id: String(r.id),
              kind: (
                {
                  articles: "article",
                  notes: "note",
                  vocabulary: "vocabulary",
                } as const
              )[t],
              label: String(r.title ?? r.selected_text ?? r.term),
              deletedAt: String(r.deleted_at),
            })),
        ),
      ),
    restore: (kind, id) =>
      mutate((d) => {
        const table = (
            {
              article: "articles",
              note: "notes",
              vocabulary: "vocabulary",
            } as const
          )[kind],
          r = d[table].find((r) => r.id === id);
        if (!r) throw new Error("资料不存在");
        r.deleted_at = null;
        r.updated_at = now();
        if (kind === "note") {
          const a = d.articles.find((a) => a.id === r.article_id);
          if (a) {
            a.deleted_at = null;
            a.updated_at = now();
          }
        }
      }),
    purge: (kind, id) =>
      mutate((d) => {
        if (kind === "article") {
          const a = d.articles.find((a) => a.id === id && a.deleted_at);
          if (!a) throw new Error("只能彻底删除回收站资料");
          const ns = new Set(
            d.notes.filter((n) => n.article_id === id).map((n) => n.id),
          );
          captureSources(d, ns);
          d.vocab_sources = d.vocab_sources.filter((s) => !ns.has(s.note_id));
          d.notes = d.notes.filter((n) => !ns.has(n.id));
          d.article_revisions = d.article_revisions.filter(
            (r) => r.article_id !== id,
          );
          d.articles = d.articles.filter((a) => a.id !== id);
        } else if (kind === "note") {
          const n = d.notes.find((n) => n.id === id && n.deleted_at);
          if (!n) throw new Error("只能彻底删除回收站资料");
          d.notes = d.notes.filter((n) => n.id !== id);
          d.vocab_sources = d.vocab_sources.filter((s) => s.note_id !== id);
        } else {
          const v = d.vocabulary.find((v) => v.id === id && v.deleted_at);
          if (!v) throw new Error("只能彻底删除回收站资料");
          d.vocabulary = d.vocabulary.filter((v) => v.id !== id);
          d.vocab_sources = d.vocab_sources.filter((s) => s.vocab_id !== id);
          for (const log of d.review_logs)
            if (log.vocab_id === id && !log.undone_at)
              event(
                d,
                "legacy_review",
                id,
                String(log.reviewed_at),
                historyId("review", log.id, log.reviewed_at),
              );
          d.review_logs = d.review_logs.filter((r) => r.vocab_id !== id);
        }
      }),
  };
}
