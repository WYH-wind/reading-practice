/**
 * 词汇提示纯函数验证（v1.5，无测试框架，assert 即用）：
 *   node scripts/highlight.test.ts
 */
import {
  buildVocabRegex,
  findVocabRanges,
  findRareRanges,
  makeRareChecker,
} from "../src/lib/highlight.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(
      `❌ ${name}`,
      detail !== undefined ? JSON.stringify(detail) : "",
    );
  }
}
const rangesOf = (text: string, terms: string[]) =>
  findVocabRanges(text, buildVocabRegex(terms)!);

// 1. 词边界：cat 不命中 category；大小写不敏感
let r = rangesOf("The category of cat.", ["cat"]);
check(
  "词边界不截胡",
  r.length === 1 && r[0].start === 16 && r[0].end === 19,
  r,
);

r = rangesOf("Cat and CAT.", ["cat"]);
check("大小写不敏感", r.length === 2 && r[0].start === 0, r);

// 2. 句首/标点边界
r = rangesOf("Run, running, run.", ["run"]);
check("标点边界", r.length === 2 && r[0].start === 0 && r[1].start === 14, r);

// 3. 多词短语 + 长词优先
r = rangesOf("pulls a thread from the thread.", ["pulls a thread", "thread"]);
check(
  "短语优先于短词",
  r.length === 2 && r[0].start === 0 && r[0].end === 14 && r[1].start === 24,
  r,
);

// 4. 空词表 / 超大词表
check("空词表 → null", buildVocabRegex([]) === null);
check(
  "超 3000 词 → null",
  buildVocabRegex(Array.from({ length: 3001 }, (_, i) => "w" + i)) === null,
);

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
check(
  "token 长度下限",
  r.every((x) => x.end - x.start >= 5),
  r,
);

// 8. 区间升序非重叠
check(
  "区间升序",
  r.every((x, i) => i === 0 || x.start >= r[i - 1].end),
);

// ===== v1.5.1 段落序号跟随文章标号 =====
import { paraLabels } from "../src/lib/highlight.ts";

// 9. 字母标号(A-F 连续)→ 用字母
let labels = paraLabels([
  "A For the casual viewer, the exhibition...",
  "B But this landmark exhibition gives rise...",
  "C Because of colonial history...",
  "D The fusion of traditions...",
  "E So while it may seem...",
  "F Meanwhile, Australian artists...",
]);
check("字母标号跟随文章", labels.join("") === "ABCDEF", labels);

// 10. 数字标号(1-3 连续)→ 用数字
labels = paraLabels(["1. First point", "2. Second point", "3. Third point"]);
check("数字标号跟随文章", labels.join("") === "123", labels);

// 11. 普通句首 "A wise man" 不误判(第二段非 B)→ 回退序号
labels = paraLabels([
  "A wise man once said something.",
  "But few listened carefully.",
]);
check("句首 A 不误判", labels.join("") === "12", labels);

// 12. 标号不连续 → 回退
labels = paraLabels(["A First", "C Third"]);
check("字母不连续回退", labels.join("") === "12", labels);
labels = paraLabels(["1. one", "3. three"]);
check("数字不连续回退", labels.join("") === "12", labels);

// 13. 空数组
check("空文本数组", paraLabels([]).length === 0);

// 14. 带括号标号（用户文章实际格式：（A）（B）…）
labels = paraLabels([
  "（A）For the casual viewer, the exhibition of landscapes...",
  "（B）But this landmark exhibition gives rise to some questions.",
  "（C）Because of colonial history, the choices are contested.",
]);
check("全角括号标号", labels.join("") === "ABC", labels);
labels = paraLabels([
  "(A) For the casual viewer.",
  "(B) But this landmark.",
  "(C) Because of history.",
]);
check("半角括号标号", labels.join("") === "ABC", labels);
labels = paraLabels(["A. First", "B) Second", "C、Third"]);
check("混合分隔形态", labels.join("") === "ABC", labels);
labels = paraLabels(["(1) one", "(2) two", "(3) three"]);
check("括号数字标号", labels.join("") === "123", labels);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
