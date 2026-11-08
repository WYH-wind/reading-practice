/**
 * 锚定算法验证脚本（无测试框架，assert 即用）：
 *   node scripts/anchor.test.ts
 * 覆盖设计方案 6.1 的四级重定位分支 + 渲染分段 + 例句截取。
 */
import {
  computeQuoteContext,
  extractSentence,
  locateAnchor,
  normalizeTerm,
  relocateNotes,
  splitParagraphs,
} from "../src/lib/anchor.ts";
import type { AnchorStatus, Note, NoteStyle } from "../src/types.ts";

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

function eq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, ok ? undefined : { actual, expected });
}

function mkNote(
  id: string,
  start: number,
  end: number,
  createdAt: string,
  style: NoteStyle = "underline",
  anchorStatus: AnchorStatus = "anchored",
): Note {
  return {
    id,
    articleId: "a1",
    paragraphIndex: 0,
    startOffset: start,
    endOffset: end,
    selectedText: "",
    noteText: "",
    style,
    quotePrefix: "",
    quoteSuffix: "",
    anchorStatus,
    createdAt,
    updatedAt: createdAt,
  };
}

// ---------- splitParagraphs / computeQuoteContext ----------
const content = [
  "Para one about the quiet power of reading slowly.",
  "Second paragraph notes that practice makes progress when done daily, with steady effort and patience.",
  "Third paragraph claims otherwise: practice makes progress only with rest, says this different sentence.",
].join("\n\n");
const paras = splitParagraphs(content);
eq("splitParagraphs → 3 段", paras.length, 3);

const ctx0 = computeQuoteContext(paras[0], 0, 5);
eq("quotePrefix 起点为空", ctx0.quotePrefix, "");
const tail = paras[0].length;
eq(
  "quoteSuffix 截到段尾",
  computeQuoteContext(paras[0], tail - 3, tail).quoteSuffix,
  "",
);
check(
  "quotePrefix 取前 32 字符",
  computeQuoteContext(paras[1], 40, 44).quotePrefix.length <= 32,
);

// ---------- 步骤 1：原位置精确匹配 ----------
const sel1 = "quiet power";
const s1 = paras[0].indexOf(sel1);
const note1 = {
  paragraphIndex: 0,
  startOffset: s1,
  endOffset: s1 + sel1.length,
  selectedText: sel1,
  ...computeQuoteContext(paras[0], s1, s1 + sel1.length),
};
const loc1 = locateAnchor(paras, note1);
check(
  "步骤1 原位置命中",
  loc1 !== null && loc1.paragraphIndex === 0 && loc1.startOffset === s1,
  loc1,
);

// ---------- 步骤 2：段内模糊对齐（词前插入 → 偏移漂移） ----------
const inserted = paras[0].replace(
  "the quiet power",
  "the surprisingly quiet power",
);
const parasIns = [inserted, paras[1], paras[2]];
const loc2 = locateAnchor(parasIns, note1);
const expected2 = inserted.indexOf(sel1);
check(
  "步骤2 偏移漂移后重定位",
  loc2 !== null && loc2.paragraphIndex === 0 && loc2.startOffset === expected2,
  { loc2, expected2 },
);

// 步骤 2b：选中文字本身被改一个字母（真模糊）
const typo = paras[0].replace("quiet power", "quiet pzwer");
const parasTypo = [typo, paras[1], paras[2]];
const loc2b = locateAnchor(parasTypo, note1);
const expected2b = typo.indexOf("quiet pzwer");
check(
  "步骤2b 模糊对齐（一字之差）",
  loc2b !== null && loc2b.startOffset === expected2b,
  { loc2b, expected2b },
);

// ---------- 步骤 3：全文搜索 + prefix/suffix 消歧 ----------
const phrase = "practice makes progress";
const idx1 = paras[1].indexOf(phrase);
const idx2 = paras[2].indexOf(phrase);
const note3 = {
  paragraphIndex: 2,
  startOffset: idx2,
  endOffset: idx2 + phrase.length,
  selectedText: phrase,
  ...computeQuoteContext(paras[2], idx2, idx2 + phrase.length),
};
// 删除第一段 → 段序号前移，两处命中需靠上下文消歧
const parasShift = [paras[1], paras[2]];
const loc3 = locateAnchor(parasShift, note3);
const expected3 = {
  paragraphIndex: 1,
  startOffset: parasShift[1].indexOf(phrase),
};
check(
  "步骤3 消歧选中第二处（suffix 匹配）",
  loc3 !== null &&
    loc3.paragraphIndex === expected3.paragraphIndex &&
    loc3.startOffset === expected3.startOffset,
  { loc3, expected3 },
);

// 消歧反例：锚定在第一处的标注应定位到新的第 0 段
const note3b = {
  paragraphIndex: 1,
  startOffset: idx1,
  endOffset: idx1 + phrase.length,
  selectedText: phrase,
  ...computeQuoteContext(paras[1], idx1, idx1 + phrase.length),
};
const loc3b = locateAnchor(parasShift, note3b);
check(
  "步骤3b 消歧选中第一处",
  loc3b !== null &&
    loc3b.paragraphIndex === 0 &&
    loc3b.startOffset === parasShift[0].indexOf(phrase),
  loc3b,
);

// 同段两处命中、无上下文：距 hint 最近者优先
const paraDup = "alpha TARGET beta TARGET gamma";
const dupStart = paraDup.indexOf("TARGET", 10); // 第二处
const note3c = {
  paragraphIndex: 0,
  startOffset: dupStart,
  endOffset: dupStart + 6,
  selectedText: "TARGET",
  quotePrefix: "",
  quoteSuffix: "",
};
const parasDup = ["alpha TARGET beta INSERTED TARGET gamma"];
const loc3c = locateAnchor(parasDup, note3c);
eq(
  "步骤3c 无上下文取距 hint 最近者",
  loc3c?.startOffset,
  parasDup[0].lastIndexOf("TARGET"),
);

// ---------- 步骤 4：彻底找不到 → orphan（null） ----------
const parasGone = ["Nothing relevant remains here at all."];
check("步骤4 失败返回 null", locateAnchor(parasGone, note1) === null);

// ---------- relocateNotes 批量：一个 orphan 一个重定位 ----------
const asNote = (n: typeof note1): Note => ({
  id: "n1",
  articleId: "a1",
  paragraphIndex: n.paragraphIndex,
  startOffset: n.startOffset,
  endOffset: n.endOffset,
  selectedText: n.selectedText,
  noteText: "",
  style: "underline",
  quotePrefix: n.quotePrefix,
  quoteSuffix: n.quoteSuffix,
  anchorStatus: "anchored",
  createdAt: "2026-10-24T00:00:00.000Z",
  updatedAt: "2026-10-24T00:00:00.000Z",
});
// note1 的文字（quiet power）已不存在 → orphan；note3 的短语仍在 → 重定位
const ups = relocateNotes(parasShift, [asNote(note1), asNote(note3)]);
check(
  "relocateNotes: 一个 orphan 一个重定位",
  ups[0].anchor === null && ups[1].anchor !== null,
  ups,
);

// ---------- extractSentence ----------
const sent =
  "First sentence here. The quiet power of reading slowly matters a lot. Third one.";
const qs = sent.indexOf("quiet power");
eq(
  "extractSentence 完整句",
  extractSentence(sent, qs, qs + 11),
  "The quiet power of reading slowly matters a lot.",
);
eq(
  "extractSentence 段首无前句",
  extractSentence("Starts right away, no period before. Another.", 0, 6),
  "Starts right away, no period before.",
);
const long = "A ".repeat(300) + "KEYWORD " + "b ".repeat(300);
const kStart = long.indexOf("KEYWORD");
const clipped = extractSentence(long, kStart, kStart + 7);
check(
  "extractSentence 超长截断含省略号",
  clipped.includes("…") && clipped.includes("KEYWORD") && clipped.length < 500,
);

// ---------- 长模式（> dmp Match_MaxBits=32）回归：不能抛 "Pattern too long" ----------
const longSel = "the quiet power of reading slowly"; // 33 字符
const lsStart = paras[0].indexOf(longSel);
const noteLong = {
  paragraphIndex: 0,
  startOffset: lsStart,
  endOffset: lsStart + longSel.length,
  selectedText: longSel,
  ...computeQuoteContext(paras[0], lsStart, lsStart + longSel.length),
};
// 长选区 + 前面插入新段落（段序漂移）→ 步骤 3 全文搜索
const parasPrepended = ["Editorial note added later.", ...paras];
const locLong = locateAnchor(parasPrepended, noteLong);
check(
  "长模式：段序漂移后经步骤3重定位",
  locLong !== null &&
    locLong.paragraphIndex === 1 &&
    locLong.startOffset === parasPrepended[1].indexOf(longSel),
  locLong,
);

// 长选区 + 选区内一处 typo → 步骤 2 经头部窗口模糊对齐
const typoLong = longSel.replace("reading", "readng");
const parasTypoLong = [paras[0].replace(longSel, typoLong), paras[1], paras[2]];
const locLongB = locateAnchor(parasTypoLong, noteLong);
check(
  "长模式：头部窗口模糊对齐",
  locLongB !== null &&
    locLongB.startOffset === parasTypoLong[0].indexOf(typoLong),
  locLongB,
);

// ---------- normalizeTerm ----------
eq(
  "normalizeTerm 去标点转小写",
  normalizeTerm("  Accomplish!! "),
  "accomplish",
);
eq("normalizeTerm 引号包裹", normalizeTerm("“Well-being,”"), "well-being");
eq("normalizeTerm 保留内部连字符", normalizeTerm("Well-Known"), "well-known");
eq("normalizeTerm 纯标点为空", normalizeTerm("..."), "");

console.log(
  `\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed`,
);
if (failed > 0) process.exit(1);
