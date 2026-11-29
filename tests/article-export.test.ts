import { test } from "node:test";
import assert from "node:assert/strict";
import {
  articleMarkdown,
  articleDocx,
  makeZip,
  pdfFromJpegs,
} from "../src/lib/articleExport.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const article = {
  title: "中文 & English",
  subtitle: "副标题",
  content:
    "<h2>第一节</h2><p>你好 <strong>world</strong><br>下一行 &amp; more</p>",
};
test("Markdown 导出标题、正文、格式与换行", () => {
  const md = articleMarkdown(article);
  assert.match(md, /# 中文 & English/);
  assert.match(md, /## 第一节/);
  assert.match(md, /\*\*world\*\*/);
  assert.match(md, /下一行 & more/);
});
test("Word 包含可读取的中文正文与样式，ZIP 包能正确解压", () => {
  const dir = mkdtempSync(join(tmpdir(), "article-export-"));
  try {
    const doc = join(dir, "article.docx");
    writeFileSync(doc, articleDocx(article));
    execFileSync("unzip", ["-t", doc]);
    const xml = execFileSync("unzip", ["-p", doc, "word/document.xml"], {
      encoding: "utf8",
    });
    assert.match(xml, /中文 &amp; English/);
    assert.match(xml, /<w:b\/>/);
    assert.match(xml, /下一行 &amp; more/);
    assert.match(xml, /<w:br\/>/);
    const zip = join(dir, "pages.zip");
    writeFileSync(
      zip,
      makeZip([{ name: "page-001.png", data: new Uint8Array([1, 2, 3]) }]),
    );
    execFileSync("unzip", ["-t", zip]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("Markdown 保留项目符号、编号列表和多行引用", () => {
  const content =
    "<ul><li>要点</li></ul><ol><li>第一步</li><li>第二步</li></ol><blockquote>引文<br>续行</blockquote>";
  const md = articleMarkdown({ title: "提纲", subtitle: "", content });
  assert.match(md, /- 要点\n\n1\. 第一步\n\n2\. 第二步/);
  assert.match(md, /> 引文 {2}\n> 续行/);
});
test("多页 PDF 交叉引用指向每个对象", () => {
  const bytes = pdfFromJpegs(
    [
      new Uint8Array([255, 216, 255, 217]),
      new Uint8Array([255, 216, 255, 217]),
    ],
    1240,
    1754,
  );
  const text = Buffer.from(bytes).toString("latin1");
  assert.match(text, /\/Count 2/);
  const xrefOffset = Number(text.match(/startxref\n(\d+)/)![1]);
  assert.equal(text.slice(xrefOffset, xrefOffset + 4), "xref");
  const entries = text.slice(xrefOffset).split("\n");
  for (let id = 1; id <= 8; id++) {
    const offset = Number(entries[id + 2].slice(0, 10));
    assert.ok(text.startsWith(`${id} 0 obj`, offset));
  }
});
