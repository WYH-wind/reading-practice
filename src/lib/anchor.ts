import { diff_match_patch } from "diff-match-patch";
import type { Note } from "../types";
import type { AppRepo, NoteAnchor } from "../db/repo";
import { blockTexts } from "./html.ts"; // 显式扩展名：node 直跑测试脚本时也可解析（Vite 兼容）

/**
 * 标注锚定与重定位（设计方案 6.1，W3C Web Annotation 双 selector）：
 * 1. 段内 position 精确匹配原文 → 直接应用；
 * 2. 段内在原偏移邻域做模糊对齐（diff-match-patch）；
 * 3. 全文搜索 exact，多命中时用 prefix/suffix 消歧 + 距 hint 最近者优先；
 * 4. 仍失败 → anchor_status='orphan'：不出现在正文中（优雅失败，不丢数据）。
 */

const dmp = new diff_match_patch();

export const QUOTE_CONTEXT = 32; // TextQuoteSelector prefix/suffix 长度
const FUZZY_MAX_EDIT_RATIO = 0.35; // 模糊匹配允许的最大编辑距离比例
const MAX_SENTENCE = 320; // 出处例句截取上限（字符）

export function splitParagraphs(content: string): string[] {
  return content.split(/\n{2,}/).filter((p) => p.trim() !== "");
}

export function computeQuoteContext(
  paraText: string,
  start: number,
  end: number,
): { quotePrefix: string; quoteSuffix: string } {
  return {
    quotePrefix: paraText.slice(Math.max(0, start - QUOTE_CONTEXT), start),
    quoteSuffix: paraText.slice(end, end + QUOTE_CONTEXT),
  };
}

export interface LocateInput {
  paragraphIndex: number;
  endParagraphIndex?: number;
  startOffset: number;
  endOffset: number;
  selectedText: string;
  quotePrefix: string;
  quoteSuffix: string;
}

/** 模糊命中后校验：实际文本与选中原文的编辑距离须足够小 */
function fuzzyEnough(text: string, pos: number, expected: string): boolean {
  const actual = text.slice(pos, pos + expected.length);
  const dist = dmp.diff_levenshtein(dmp.diff_main(actual, expected));
  return dist / Math.max(1, expected.length) <= FUZZY_MAX_EDIT_RATIO;
}

/**
 * dmp.match_main 的长模式包装：bitap 只支持 ≤ Match_MaxBits（32）字符的模式，
 * 超长直接抛错。先用头部窗口定位、失败再用中部窗口定位（回推起点），
 * 最后以完整 diff 校验整个选区。
 */
function matchFuzzy(text: string, pattern: string, loc: number): number {
  const maxBits = dmp.Match_MaxBits;
  if (pattern.length <= maxBits) return dmp.match_main(text, pattern, loc);

  const head = pattern.slice(0, maxBits);
  const posHead = dmp.match_main(text, head, loc);
  if (posHead >= 0 && fuzzyEnough(text, posHead, pattern)) return posHead;

  const midStart = Math.floor((pattern.length - maxBits) / 2);
  const mid = pattern.slice(midStart, midStart + maxBits);
  const posMid = dmp.match_main(text, mid, loc + midStart);
  if (posMid >= 0) {
    const start = posMid - midStart;
    if (start >= 0 && start <= text.length && fuzzyEnough(text, start, pattern))
      return start;
  }
  return -1;
}

/** 候选位置与存储 quote 上下文的共有字符数（prefix 从尾对齐 + suffix 从头对齐） */
function contextAgreement(
  text: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
): number {
  let agree = 0;
  if (prefix) {
    const before = text.slice(Math.max(0, start - prefix.length), start);
    let k = 0;
    while (
      k < before.length &&
      k < prefix.length &&
      before[before.length - 1 - k] === prefix[prefix.length - 1 - k]
    )
      k++;
    agree += k;
  }
  if (suffix) {
    const after = text.slice(end, end + suffix.length);
    let k = 0;
    while (k < after.length && k < suffix.length && after[k] === suffix[k]) k++;
    agree += k;
  }
  return agree;
}

/**
 * 模糊命中处的上下文校验：共有字符须占存储上下文总长的 40% 以上。
 * 段内正常漂移通常保留大半上下文；段落增删导致段序漂移时，
 * 占据原段号的其他段落上下文吻合度趋近 0，会被拒绝并交给步骤 3 全文消歧。
 */
function contextAgrees(
  text: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
): boolean {
  if (!prefix && !suffix) return true;
  const total = prefix.length + suffix.length;
  if (total === 0) return true;
  return contextAgreement(text, start, end, prefix, suffix) / total >= 0.4;
}

function toAnchor(
  paras: string[],
  paraIndex: number,
  start: number,
  len: number,
): NoteAnchor {
  const paraText = paras[paraIndex];
  return {
    paragraphIndex: paraIndex,
    startOffset: start,
    endOffset: start + len,
    ...computeQuoteContext(paraText, start, start + len),
  };
}

function locateSingleAnchor(
  paras: string[],
  n: LocateInput,
): NoteAnchor | null {
  if (!n.selectedText) return null;

  // 1. 段内 position 精确匹配
  const cur = paras[n.paragraphIndex];
  if (
    cur !== undefined &&
    cur.slice(n.startOffset, n.endOffset) === n.selectedText
  ) {
    return toAnchor(
      paras,
      n.paragraphIndex,
      n.startOffset,
      n.selectedText.length,
    );
  }

  // 2. 段内邻域模糊对齐，并通过 quote 上下文吻合度校验
  if (cur !== undefined) {
    const hint = Math.min(
      Math.max(0, n.startOffset),
      Math.max(0, cur.length - 1),
    );
    const pos = matchFuzzy(cur, n.selectedText, hint);
    if (pos >= 0 && fuzzyEnough(cur, pos, n.selectedText)) {
      const end = pos + n.selectedText.length;
      if (contextAgrees(cur, pos, end, n.quotePrefix, n.quoteSuffix)) {
        return toAnchor(paras, n.paragraphIndex, pos, n.selectedText.length);
      }
    }
  }

  // 3. 全文搜索 exact，prefix/suffix 消歧，距 hint 最近者优先
  interface Candidate {
    para: number;
    start: number;
    score: number;
  }
  const candidates: Candidate[] = [];
  paras.forEach((text, para) => {
    let from = 0;
    for (;;) {
      const idx = text.indexOf(n.selectedText, from);
      if (idx < 0) break;
      candidates.push({
        para,
        start: idx,
        score: contextAgreement(
          text,
          idx,
          idx + n.selectedText.length,
          n.quotePrefix,
          n.quoteSuffix,
        ),
      });
      from = idx + 1;
    }
  });
  if (candidates.length === 1) {
    const c = candidates[0];
    return toAnchor(paras, c.para, c.start, n.selectedText.length);
  }
  if (candidates.length > 1) {
    const best = candidates.reduce((a, b) => {
      if (a.score !== b.score) return a.score > b.score ? a : b;
      const da = Math.abs(a.para - n.paragraphIndex);
      const db = Math.abs(b.para - n.paragraphIndex);
      if (da !== db) return da < db ? a : b;
      const sa = Math.abs(a.start - n.startOffset);
      const sb = Math.abs(b.start - n.startOffset);
      return sa <= sb ? a : b;
    });
    return toAnchor(paras, best.para, best.start, n.selectedText.length);
  }

  // 4. 失败 → orphan
  return null;
}

/** Multi-block anchors use the same quote matching rules in a canonical paragraph stream. */
export function locateAnchor(
  paras: string[],
  n: LocateInput,
): NoteAnchor | null {
  const end = n.endParagraphIndex ?? n.paragraphIndex;
  if (end === n.paragraphIndex) {
    const found = locateSingleAnchor(paras, n);
    return found ? { ...found, endParagraphIndex: found.paragraphIndex } : null;
  }
  const starts: number[] = [];
  let offset = 0;
  for (const p of paras) {
    starts.push(offset);
    offset += p.length + 2;
  }
  const joined = paras.join("\n\n");
  const found = locateSingleAnchor([joined], {
    ...n,
    paragraphIndex: 0,
    startOffset: (starts[n.paragraphIndex] ?? 0) + n.startOffset,
    endOffset: (starts[end] ?? 0) + n.endOffset,
  });
  if (!found) return null;
  function position(value: number) {
    let p = starts.length - 1;
    while (p > 0 && starts[p] > value) p--;
    return {
      p,
      offset: Math.min(paras[p]?.length ?? 0, Math.max(0, value - starts[p])),
    };
  }
  const start = position(found.startOffset),
    last = position(found.endOffset);
  return {
    paragraphIndex: start.p,
    endParagraphIndex: last.p,
    startOffset: start.offset,
    endOffset: last.offset,
    quotePrefix: (paras[start.p] ?? "").slice(
      Math.max(0, start.offset - QUOTE_CONTEXT),
      start.offset,
    ),
    quoteSuffix: (paras[last.p] ?? "").slice(
      last.offset,
      last.offset + QUOTE_CONTEXT,
    ),
  };
}
export function rangesForNote(
  n: Pick<
    Note,
    "paragraphIndex" | "endParagraphIndex" | "startOffset" | "endOffset"
  >,
  paras: string[],
) {
  const end = n.endParagraphIndex ?? n.paragraphIndex;
  const result: { paragraphIndex: number; start: number; end: number }[] = [];
  for (let p = n.paragraphIndex; p <= end && p < paras.length; p++)
    result.push({
      paragraphIndex: p,
      start: p === n.paragraphIndex ? n.startOffset : 0,
      end: p === end ? n.endOffset : paras[p].length,
    });
  return result;
}

export interface RelocationUpdate {
  id: string;
  anchor: NoteAnchor | null; // null = orphan
}

export function relocateNotes(
  paras: string[],
  notes: Note[],
): RelocationUpdate[] {
  return notes.map((n) => {
    let anchor: NoteAnchor | null = null;
    try {
      anchor = locateAnchor(paras, n);
    } catch (e) {
      // 单条异常不拖垮整批，按 orphan 兜底（优雅失败，不丢数据）
      console.error("标注重定位异常，按 orphan 处理:", n.id, e);
    }
    return { id: n.id, anchor };
  });
}

/** 编辑正文保存后调用：对该文章全部标注执行重定位并回写（content 为 HTML 块或旧纯文本） */
export async function relocateArticleNotes(
  repo: AppRepo,
  articleId: string,
  content: string,
): Promise<void> {
  const notes = await repo.listByArticle(articleId);
  if (notes.length === 0) return;
  const paras = blockTexts(content);
  for (const u of relocateNotes(paras, notes)) {
    if (u.anchor) await repo.relocateNote(u.id, u.anchor);
    else await repo.markNoteOrphan(u.id);
  }
}

/** 词汇归一化：去首尾标点/空白、转小写（设计方案 3「词汇自动收录」） */
export function normalizeTerm(selectedText: string): string {
  return selectedText
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();
}

/** 出处例句：由标注锚点从正文截取整句（不重复存储，设计方案 3） */
export function extractSentence(
  paraText: string,
  start: number,
  end: number,
): string {
  const sentEnd = /[.!?]/;
  let s = 0;
  for (let i = Math.min(start, paraText.length) - 1; i >= 0; i--) {
    if (
      sentEnd.test(paraText[i]) &&
      (i + 1 >= paraText.length || /\s/.test(paraText[i + 1]))
    ) {
      s = i + 1;
      break;
    }
  }
  while (s < start && /\s/.test(paraText[s])) s++;
  let e = paraText.length;
  for (let i = Math.max(end, s); i < paraText.length; i++) {
    if (sentEnd.test(paraText[i])) {
      e = i + 1;
      break;
    }
  }
  const raw = paraText.slice(s, e).trim();
  if (raw.length <= MAX_SENTENCE) return raw;
  const from = Math.max(s, start - MAX_SENTENCE / 2);
  const to = Math.min(e, end + MAX_SENTENCE / 2);
  return (
    (from > s ? "…" : "") +
    paraText.slice(from, to).trim() +
    (to < e ? "…" : "")
  );
}
