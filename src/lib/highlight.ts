/**
 * 阅读页词汇提示（v1.5 阅读体验包，设计方案 11.8 v2 候选提前）：
 * - 熟悉词淡高亮（Trancy 式被动曝光）：已收录词汇在正文中出现 → mark-vocab；
 * - 低频生词预判标记（Relingo 式）：词典词频排名靠后的词 → mark-rare 点状提示。
 * 本文件为纯函数（node 可测）；DOM 包裹在 ReaderPage 的渲染管线里，
 * 叠加优先级：笔记标注 > 熟悉词 > 低频提示 > 原文。
 */

export interface TextRange {
  start: number;
  end: number;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 词表匹配正则：全部词条合成一个交替式（大小写不敏感），支持多词短语。
 * 边界用捕获组而非 lookbehind（构建目标 safari15 不支持 lookbehind）：
 * (前界)(词条)(后界)，前界计入 match.index 需在区间计算时扣除。
 * 词条数量为个人级（数百），单正则性能足够；超过 3000 词条返回 null（调用方跳过本 pass）。
 */
export function buildVocabRegex(terms: string[]): RegExp | null {
  const cleaned = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  if (cleaned.length === 0) return null;
  if (cleaned.length > 3000) return null;
  const alternation = cleaned
    .slice()
    .sort((a, b) => b.length - a.length) // 长词优先，避免短词截胡短语
    .map(escapeRegExp)
    .join("|");
  return new RegExp(`(^|[^A-Za-z])(${alternation})(?![A-Za-z])`, "gi");
}

/** 文本中词表命中的区间（非重叠、升序；扣除前界捕获组） */
export function findVocabRanges(text: string, re: RegExp): TextRange[] {
  const ranges: TextRange[] = [];
  for (const m of text.matchAll(re)) {
    if (m.index === undefined) continue;
    const lead = m[1]?.length ?? 0;
    const start = m.index + lead;
    const end = start + (m[2]?.length ?? 0);
    ranges.push({ start, end });
  }
  return ranges;
}

const TOKEN_RE = /[A-Za-z][A-Za-z'’-]*/g;

/**
 * 低频词区间：按 token 扫描，isRare 判定（词典词频阈值由调用方闭包）。
 * 同一 token 只查一次词典（Map 去重）；命中区间非重叠、升序。
 */
export function findRareRanges(
  text: string,
  isRare: (word: string) => boolean,
): TextRange[] {
  const ranges: TextRange[] = [];
  const cache = new Map<string, boolean>();
  for (const m of text.matchAll(TOKEN_RE)) {
    const raw = m[0];
    const w = raw.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, "");
    if (!w || w.length < 5) continue;
    let rare = cache.get(w);
    if (rare === undefined) {
      rare = isRare(w);
      cache.set(w, rare);
    }
    if (!rare) continue;
    const start = m.index ?? 0;
    const end = start + raw.length;
    const last = ranges[ranges.length - 1];
    if (last && start < last.end) continue; // 重叠保护（'токен 相邻时不应发生，防御性）
    ranges.push({ start, end });
  }
  return ranges;
}

/** 默认低频阈值：BNC/COCA 词频排名 ≥20000，或词表排名 0（60000 常用词之外） */
export const RARE_FREQ_THRESHOLD = 20000;

export function makeRareChecker(
  lookup: (w: string) => { freq: number } | null,
): (w: string) => boolean {
  return (w) => {
    const entry = lookup(w);
    if (!entry) return false;
    return entry.freq === 0 || entry.freq >= RARE_FREQ_THRESHOLD;
  };
}

/**
 * 段落序号列（v1.5.1）：跟随文章自带标号——
 * 全部段落以连续字母 A,B,C… 开头 → 用字母；全部以连续数字 1,2,3… 开头 → 用数字；
 * 否则回退 1..n。标号形态兼容：裸字母 "A "、"A."、"(A)"、"（A）"、"(1)"、"1、" 等；
 * 逐段判定 + 全篇连续性校验，避免把 "A wise man…" 这类普通句首误判为标号。
 */
export function paraLabels(texts: string[]): string[] {
  const n = texts.length;
  if (n === 0) return [];
  const fallback = () => Array.from({ length: n }, (_, i) => String(i + 1));
  const cand = texts.map((t) => {
    const s = t.trim();
    // 标号形态：可选括号（半角/全角）+ 字母/数字 + 可选闭括号；
    // 无闭括号时要求后随分隔符（空格/标点），有闭括号时括号本身即分隔（如 "（A）For"）。
    const label = (
      re: RegExp,
      transform: (raw: string) => { kind: "letter" | "number"; value: string },
    ): { kind: "letter" | "number"; value: string } | null => {
      const m = re.exec(s);
      if (!m) return null;
      const closed = /[\)）]/.test(m[0]);
      const after = s[m[0].length];
      if (after !== undefined && !closed && !/[\s.、)．:：,，]/.test(after))
        return null;
      return transform(m[1]);
    };
    const L = label(/^[\(（]?\s*([A-Za-z])(?:\s*[\)）])?/, (raw) => ({
      kind: "letter",
      value: raw.toUpperCase(),
    }));
    if (L) return L;
    const N = label(/^[\(（]?\s*(\d{1,2})(?:\s*[\)）])?/, (raw) => ({
      kind: "number",
      value: raw,
    }));
    if (N) return N;
    return null;
  });
  if (cand.some((c) => c === null)) return fallback();
  if (cand.every((c) => c!.kind === "letter")) {
    const consecutive = cand.every((c, i) => c!.value.charCodeAt(0) === 65 + i);
    if (consecutive && n <= 26) return cand.map((c) => c!.value);
  }
  if (cand.every((c) => c!.kind === "number")) {
    const consecutive = cand.every((c, i) => Number(c!.value) === i + 1);
    if (consecutive) return cand.map((c) => c!.value);
  }
  return fallback();
}

/** Compact consecutive short Chinese blocks for navigation only; source blocks stay intact. */
export function paragraphNavigationGroups(
  blocks: { tag: string; text: string }[],
): number[][] {
  const groups: number[][] = [];
  let length = 0;
  let canAppend = false;
  blocks.forEach((block, index) => {
    const text = block.text.trim();
    const chinese = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
    const compact =
      block.tag === "p" &&
      chinese >= 4 &&
      chinese * 2 >= text.length &&
      text.length <= 80 &&
      !/^(?:[（(]?[0-9]+[）).、]|[一二三四五六七八九十]+[、.）])/.test(text);
    if (compact && canAppend && length < 120) {
      groups[groups.length - 1].push(index);
      length += text.length;
    } else {
      groups.push([index]);
      length = text.length;
    }
    canAppend = compact;
  });
  return groups;
}
