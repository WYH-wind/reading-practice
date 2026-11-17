import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderArticlePages } from "../src/lib/articleRaster.ts";

test("短文输出 PNG，长文输出分页 ZIP 和多页 PDF", async () => {
  const dom = new JSDOM("", { url: "http://localhost" });
  const original = globalThis.document;
  Object.defineProperty(globalThis, "document", {
    value: dom.window.document,
    configurable: true,
  });
  const canvas = dom.window.HTMLCanvasElement.prototype;
  canvas.getContext = (() => ({
    measureText: (text: string) => ({ width: Array.from(text).length * 30 }),
    fillRect() {},
    fillText() {},
  })) as unknown as typeof canvas.getContext;
  canvas.toBlob = function (callback, type) {
    callback(new Blob([new Uint8Array([1, 2, 3])], { type }));
  };
  try {
    const short = { title: "标题", subtitle: "", content: "正文" };
    assert.equal((await renderArticlePages(short, "png")).extension, "png");
    const long = {
      ...short,
      content: Array(100).fill("中文内容".repeat(20)).join("\n\n"),
    };
    const images = await renderArticlePages(long, "png");
    assert.equal(images.extension, "zip");
    assert.equal(Buffer.from(images.bytes).readUInt32LE(0), 0x04034b50);
    const pdf = await renderArticlePages(long, "pdf");
    assert.equal(pdf.extension, "pdf");
    const pdfText = Buffer.from(pdf.bytes).toString("latin1");
    assert.ok(Number(pdfText.match(/\/Count (\d+)/)![1]) > 1);
  } finally {
    Object.defineProperty(globalThis, "document", {
      value: original,
      configurable: true,
      writable: true,
    });
    dom.window.close();
  }
});
