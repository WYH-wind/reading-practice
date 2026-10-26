/**
 * 文章正文 HTML 块存储（v1.3，文档编辑器调研见 docs/文档编辑器调研.md）：
 * - 存储格式：顶层块标签 <p>/<h2>/<h3>（无属性），行内仅 <strong>/<em>/<u>/<br>；
 * - 锚点坐标系不变：块内纯文本字符偏移（设计方案 3/6.1）——
 *   加粗/斜体不改变 textContent，旧偏移在富文本下依然成立；
 * - 旧版纯文本（空行分段）在读取/保存时自动转换为 HTML 块。
 */

const BLOCK_RE = /<(p|h[1-6])>([\s\S]*?)<\/\1>/gi;

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** 块内 HTML → 纯文本（textContent 语义：剥标签 + 实体解码，保留 \n） */
export function textOf(html: string): string {
  return decodeEntities(stripTags(html));
}

/** 是否已是 HTML 块格式（含顶层块标签） */
function looksLikeHtml(content: string): boolean {
  return /<\s*(p|h[1-6])[\s>]/i.test(content);
}

/**
 * 白名单净化：只保留 p/h1-h6/strong/em/u/br 行内与块结构，
 * 剥掉一切属性；未知标签拆壳留文本；script/style 整块删除。
 */
export function sanitizeArticleHtml(html: string): string {
  let s = html.replace(/<\s*(script|style)[\s\S]*?<\/\s*\1\s*>/gi, "");
  // 剥属性：whitelist 标签统一无属性
  s = s.replace(/<\s*(p|h[1-6]|strong|em|u|b|i)\b[^>]*>/gi, (_m, tag) => `<${tag.toLowerCase()}>`);
  s = s.replace(/<\s*br\s*\/?>/gi, "<br>");
  // 未知标签拆壳（含自闭与结束标签）
  s = s.replace(/<\/?\s*(?!\/?(p|h[1-6]|strong|em|u|b|i|br)\b)[a-zA-Z][^>]*>/g, "");
  // b/i 归一为 strong/em
  s = s.replace(/<b>/g, "<strong>").replace(/<\/b>/g, "</strong>");
  s = s.replace(/<i>/g, "<em>").replace(/<\/i>/g, "</em>");
  return s;
}

/** 旧版纯文本 → HTML 块（转义 + 空行分段；段内 \n 保留，配 pre-wrap 渲染与旧偏移兼容） */
export function ensureArticleHtml(content: string): string {
  const s = content ?? "";
  if (looksLikeHtml(s)) return sanitizeArticleHtml(s);
  return s
    .split(/\n{2,}/)
    .filter((p) => p.trim() !== "")
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join("");
}

export interface ArticleBlock {
  tag: string; // 小写块标签：p / h2 / h3…
  innerHtml: string; // 块内 HTML（不含块标签本身）
  text: string; // 块纯文本（锚点坐标系）
}

/** 顶层块解析（自家受限格式，块内无嵌套块，可安全用正则；node 可测） */
export function parseBlocks(content: string): ArticleBlock[] {
  const s = ensureArticleHtml(content);
  const blocks: ArticleBlock[] = [];
  for (const m of s.matchAll(BLOCK_RE)) {
    blocks.push({ tag: m[1].toLowerCase(), innerHtml: m[2], text: textOf(m[2]) });
  }
  return blocks;
}

/** 全部块的纯文本（重定位算法与例句截取的输入，等价旧 splitParagraphs） */
export function blockTexts(content: string): string[] {
  return parseBlocks(content).map((b) => b.text);
}

/** 词数统计：按块纯文本计（HTML 标签不计入） */
export function countWordsHtml(content: string): number {
  return blockTexts(content)
    .join(" ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}
