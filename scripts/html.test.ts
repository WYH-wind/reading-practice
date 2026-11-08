/**
 * HTML 块存储工具验证脚本：
 *   node scripts/html.test.ts
 * 覆盖旧文迁移、白名单净化、块解析与词数统计（纯字符串实现，node 可测）。
 */
import {
  blockTexts,
  countWordsHtml,
  ensureArticleHtml,
  parseBlocks,
  sanitizeArticleHtml,
} from "../src/lib/html.ts";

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

// ---------- ensureArticleHtml：旧纯文本迁移 ----------
const legacy = "Para one here.\n\nPara two & <more> text.\n\nPara three.";
const migrated = ensureArticleHtml(legacy);
eq("旧文迁移为 p 块", blockTexts(migrated), [
  "Para one here.",
  "Para two & <more> text.",
  "Para three.",
]);
check(
  "迁移时转义特殊字符",
  migrated.includes("&amp;") && migrated.includes("&lt;more&gt;"),
  migrated,
);

// ---------- ensureArticleHtml：已是 HTML 则净化且幂等 ----------
const htmlInput = "<p>hello <strong>world</strong></p><h2>Title</h2><p>ok</p>";
eq("HTML 输入透传净化", ensureArticleHtml(htmlInput), htmlInput);
eq(
  "幂等",
  ensureArticleHtml(ensureArticleHtml(htmlInput)),
  ensureArticleHtml(htmlInput),
);

// ---------- sanitizeArticleHtml 白名单 ----------
const dirty =
  '<p onclick="x()">safe</p><script>alert(1)</script><style>.x{}</style><p>a<span class="q">b</span>c</p>';
const clean = sanitizeArticleHtml(dirty);
check("剥离属性", !clean.includes("onclick"), clean);
check(
  "整块删除 script/style",
  !clean.includes("alert") && !clean.includes(".x{"),
  clean,
);
check("未知标签拆壳留文本", clean.includes("<p>abc</p>"), clean);

const normalized = sanitizeArticleHtml("<p><b>bold</b> and <i>it</i></p>");
eq(
  "b/i 归一 strong/em",
  normalized,
  "<p><strong>bold</strong> and <em>it</em></p>",
);

// ---------- parseBlocks / blockTexts ----------
const doc =
  "<p>first <em>para</em> with <strong>bold</strong></p><h2>Section</h2><p>second</p>";
const blocks = parseBlocks(doc);
eq(
  "块标签序列",
  blocks.map((b) => b.tag),
  ["p", "h2", "p"],
);
eq(
  "块纯文本（行内标签剥离）",
  blocks.map((b) => b.text),
  ["first para with bold", "Section", "second"],
);
eq("blockTexts", blockTexts(doc), [
  "first para with bold",
  "Section",
  "second",
]);

// 旧文多段 + 段内换行保留（与旧偏移坐标兼容）
const legacyWithNewline = "line1\nline2 continues.\n\nSecond para.";
eq("段内 \\n 保留", blockTexts(ensureArticleHtml(legacyWithNewline)), [
  "line1\nline2 continues.",
  "Second para.",
]);

// ---------- countWordsHtml ----------
eq(
  "词数不含标签",
  countWordsHtml("<p>one <strong>two</strong> three</p><p>four</p>"),
  4,
);
eq("中文段落词数", countWordsHtml(ensureArticleHtml("你好世界")), 1);

console.log(
  `\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed`,
);
if (failed > 0) process.exit(1);
