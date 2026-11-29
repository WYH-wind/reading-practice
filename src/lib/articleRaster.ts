import type { Article } from "../types";
import { articleBlocks, makeZip, pdfFromJpegs } from "./articleExport";

const WIDTH = 1240,
  HEIGHT = 1754,
  MARGIN = 112,
  BOTTOM = HEIGHT - 112;
const MAX_PAGES = 120;
type Line = {
  text: string;
  font: string;
  height: number;
  gap: number;
  color: string;
};
function linesFor(
  article: Pick<Article, "title" | "subtitle" | "content">,
  context: CanvasRenderingContext2D,
): Line[] {
  const lines: Line[] = [];
  for (const block of articleBlocks(article)) {
    const size =
      block.kind === "title"
        ? 48
        : block.kind === "heading"
          ? 36
          : block.kind === "subtitle"
            ? 27
            : 30;
    const font = `${block.kind === "title" || block.kind === "heading" ? "600 " : ""}${size}px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif`;
    context.font = font;
    const height = Math.round(size * 1.65);
    const marker = block.listMarker ?? (block.kind === "quote" ? ">" : "");
    const text =
      (marker ? marker + " " : "") + block.runs.map((run) => run.text).join("");
    const parts = text.split("\n");
    for (const part of parts) {
      const chars = Array.from(part);
      if (!chars.length)
        lines.push({ text: "", font, height, gap: 0, color: "#292d29" });
      for (let start = 0; start < chars.length;) {
        let low = 1,
          high = Math.min(chars.length - start, 300),
          best = 1;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          if (
            context.measureText(chars.slice(start, start + mid).join(""))
              .width <=
            WIDTH - 2 * MARGIN
          ) {
            best = mid;
            low = mid + 1;
          } else high = mid - 1;
        }
        let end = start + best;
        if (
          end < chars.length &&
          /[A-Za-z0-9]/.test(chars[end - 1]) &&
          /[A-Za-z0-9]/.test(chars[end])
        ) {
          let split = end;
          while (split > start && /[A-Za-z0-9'’-]/.test(chars[split - 1]))
            split--;
          if (split > start) end = split;
        }
        lines.push({
          text: chars.slice(start, end).join(""),
          font,
          height,
          gap: 0,
          color: block.kind === "subtitle" ? "#676e68" : "#292d29",
        });
        start = end;
      }
    }
    if (lines.length)
      lines[lines.length - 1].gap = block.kind === "title" ? 26 : 20;
  }
  return lines;
}
function canvasBytes(
  canvas: HTMLCanvasElement,
  type: string,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error("图片生成失败"));
          return;
        }
        try {
          resolve(new Uint8Array(await blob.arrayBuffer()));
        } catch (error) {
          reject(error);
        }
      },
      type,
      0.92,
    ),
  );
}
export async function renderArticlePages(
  article: Pick<Article, "title" | "subtitle" | "content">,
  type: "png" | "pdf",
): Promise<{ bytes: Uint8Array; extension: string; mime: string }> {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("此环境不支持图片导出");
  const lines = linesFor(article, context);
  const pages: Uint8Array[] = [];
  let y = MARGIN;
  function clear() {
    context!.fillStyle = "#ffffff";
    context!.fillRect(0, 0, WIDTH, HEIGHT);
    context!.textBaseline = "top";
  }
  async function finish() {
    if (pages.length >= MAX_PAGES)
      throw new Error(`文章超过 ${MAX_PAGES} 页，请拆分后导出 PDF 或图片。`);
    pages.push(
      await canvasBytes(canvas, type === "pdf" ? "image/jpeg" : "image/png"),
    );
  }
  clear();
  for (const line of lines) {
    if (y + line.height > BOTTOM) {
      await finish();
      clear();
      y = MARGIN;
    }
    context.font = line.font;
    context.fillStyle = line.color;
    context.fillText(line.text, MARGIN, y);
    y += line.height + line.gap;
  }
  await finish();
  if (type === "pdf")
    return {
      bytes: pdfFromJpegs(pages, WIDTH, HEIGHT),
      extension: "pdf",
      mime: "application/pdf",
    };
  if (pages.length === 1)
    return { bytes: pages[0], extension: "png", mime: "image/png" };
  return {
    bytes: makeZip(
      pages.map((data, i) => ({
        name: `page-${String(i + 1).padStart(3, "0")}.png`,
        data,
      })),
    ),
    extension: "zip",
    mime: "application/zip",
  };
}
