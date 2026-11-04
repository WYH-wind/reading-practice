/**
 * 词汇提示纯函数验证（v1.5，无测试框架，assert 即用）：
 *   node scripts/highlight.test.ts
 */
import { buildVocabRegex, findVocabRanges, findRareRanges, makeRareChecker } from "../src/lib/highlight.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`❌ ${name}`, detail !== undefined ? JSON.stringify(detail) : "");
  }
}
const rangesOf = (text: string, terms: string[]) =>
  findVocabRanges(text, buildVocabRegex(terms)!);

// 1. 词边界：cat 不命中 category；大小写不敏感
let r = rangesOf("The category of cat.", ["cat"]);
check("词边界不截胡", r.length === 1 && r[0].start === 16 && r[0].end === 19, r);

r = rangesOf("Cat and CAT.", ["cat"]);
check("大小写不敏感", r.length === 2 && r[0].start === 0, r);

// 2. 句首/标点边界
r = rangesOf("Run, running, run.", ["run"]);
check("标点边界", r.length === 2 && r[0].start === 0 && r[1].start === 14, r);

// 3. 多词短语 + 长词优先
r = rangesOf("pulls a thread from the thread.", ["pulls a thread", "thread"]);
check("短语优先于短词", r.length === 2 && r[0].start === 0 && r[0].end === 14 && r[1].start === 24, r);

// 4. 空词表 / 超大词表
check("空词表 → null", buildVocabRegex([]) === null);
check("超 3000 词 → null", buildVocabRegex(Array.from({ length: 3001 }, (_, i) => "w" + i)) === null);

// 5. 正则特殊字符词条不炸
r = rangesOf("a (b) c", ["(b"]);
check("特殊字符词条安全", r.length === 1 && r[0].start === 2, r);

// 6. 低频词判定：阈值与去重
const dict: Record<string, { freq: number }> = {
  ubiquitous: { freq: 0 },
  serendipity: { freq: 25000 },
  apple: { freq: 3000 },
};
const isRare = makeRareChecker((w) => dict[w] ?? null);
r = findRareRanges("An apple and ubiquitous serendipity word.", isRare);
check("低频判定(阈值+0 词)", r.length === 2, r);
check("常用词不标记", !isRare("apple"));

// 7. 短 token（<5 字符）跳过
r = findRareRanges("zz qqqq rare rare", () => true);
check("token 长度下限", r.every((x) => x.end - x.start >= 5), r);

// 8. 区间升序非重叠
check("区间升序", r.every((x, i) => i === 0 || x.start >= r[i - 1].end));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
