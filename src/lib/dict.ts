/**
 * ECDICT mini 本地词典（设计方案 11.2，数据源 MIT 协议）：
 * public/dict-mini.json 由 scripts/build-dict.mjs 从官方 ecdict.csv 生成
 * （按词频 BNC/COCA ≤60000 + 考纲标签筛选，5.8 万词 + 4.4 万词形映射，约 5.4MB）。
 * 懒加载进内存 Map：点词 <100ms 出释义，零流量、完全离线；
 * 加载失败只降级点词释义，不影响其他功能（有道划词兜底）。
 */

export interface DictEntry {
  word: string;
  phonetic: string;
  translation: string;
  /** 考纲标签：cet4/cet6/ky/toefl/ielts/gk/zk/gre */
  tags: string[];
  /** BNC/COCA 词频排名（0 = 常用表之外） */
  freq: number;
}

export interface DictResult {
  entry: DictEntry;
  /** 经词形反查命中（如 ran→run、better→good）；undefined = 直查命中 */
  lemma?: string;
}

type WordRow = [string, string, string, string, number];

interface DictData {
  count: number;
  words: WordRow[];
  forms: Record<string, string>;
}

let words: Map<string, DictEntry> | null = null;
let forms: Record<string, string> | null = null;
let loading: Promise<boolean> | null = null;

export function dictReady(): boolean {
  return words !== null;
}

export function ensureDict(): Promise<boolean> {
  if (words) return Promise.resolve(true);
  if (!loading) {
    loading = (async () => {
      try {
        const url = new URL("dict-mini.json", document.baseURI).href;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as DictData;
        words = new Map(
          data.words.map((w) => [
            w[0],
            {
              word: w[0],
              phonetic: w[1],
              translation: w[2],
              tags: w[3] ? w[3].split(" ") : [],
              freq: w[4],
            },
          ]),
        );
        forms = data.forms;
        return true;
      } catch (e) {
        console.warn("词典数据加载失败（点词释义降级，不影响其他功能）:", e);
        loading = null;
        return false;
      }
    })();
  }
  return loading;
}

const WORD_RE = /[A-Za-z]/;

/** 查词：直查 → 词形反查（ran→run）→ null。入参去引号/标点、小写。 */
export function lookupDict(raw: string): DictResult | null {
  if (!words || !forms) return null;
  const w = raw
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/^[^a-z']+|[^a-z']+$/g, "");
  if (!w || !WORD_RE.test(w) || w.length > 40) return null;
  const direct = words.get(w);
  if (direct) return { entry: direct };
  const lemma = forms[w];
  if (lemma && lemma !== w) {
    const entry = words.get(lemma);
    if (entry) return { entry, lemma };
  }
  return null;
}
