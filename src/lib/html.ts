import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
type HtmlNode = DefaultTreeAdapterTypes.Node;
const BLOCK = /^(p|h[1-6])$/;
const CONTAINER = /^(div|section|article|blockquote|li|ul|ol|main)$/;
const DROP = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "textarea",
  "noscript",
  "form",
  "input",
  "button",
  "select",
]);
const INLINE: Record<string, string> = {
  strong: "strong",
  b: "strong",
  em: "em",
  i: "em",
  u: "u",
  br: "br",
};
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function children(n: HtmlNode): HtmlNode[] {
  return "childNodes" in n ? n.childNodes : [];
}
function plain(n: HtmlNode): string {
  if (n.nodeName === "#text")
    return (n as DefaultTreeAdapterTypes.TextNode).value;
  if ("tagName" in n && DROP.has(n.tagName)) return "";
  return children(n).map(plain).join("");
}
function inline(n: HtmlNode): string {
  if (n.nodeName === "#text")
    return escapeHtml((n as DefaultTreeAdapterTypes.TextNode).value);
  if (
    !("tagName" in n) ||
    DROP.has(n.tagName) ||
    n.namespaceURI !== "http://www.w3.org/1999/xhtml"
  )
    return "";
  const tag = INLINE[n.tagName];
  const body = children(n).map(inline).join("");
  return tag === "br" ? "<br>" : tag ? `<${tag}>${body}</${tag}>` : body;
}
/** Parse using the HTML standard, then rebuild from a closed vocabulary with zero attributes. */
export function sanitizeArticleHtml(html: string): string {
  const blocks: string[] = [];
  let pending = "";
  const flush = () => {
    if (pending.trim()) blocks.push(`<p>${pending}</p>`);
    pending = "";
  };
  function visit(n: HtmlNode): void {
    if (
      "tagName" in n &&
      (DROP.has(n.tagName) || n.namespaceURI !== "http://www.w3.org/1999/xhtml")
    )
      return;
    if ("tagName" in n && BLOCK.test(n.tagName)) {
      flush();
      blocks.push(
        `<${n.tagName}>${children(n).map(inline).join("")}</${n.tagName}>`,
      );
    } else if ("tagName" in n && CONTAINER.test(n.tagName)) {
      flush();
      children(n).forEach(visit);
      flush();
    } else pending += inline(n);
  }
  parseFragment(html).childNodes.forEach(visit);
  flush();
  return blocks.join("");
}
export function stripTags(html: string): string {
  return plain(parseFragment(html));
}
export function decodeEntities(s: string): string {
  return plain(parseFragment(s));
}
/** Exactly the UTF-16 textContent used by DOM Range offsets, including all HTML entities. */
export function textOf(html: string): string {
  return plain(parseFragment(html));
}
export function ensureArticleHtml(content: string): string {
  const s = content ?? "";
  if (/<\s*(p|h[1-6]|div|section|article|ul|ol|li|blockquote)[\s>]/i.test(s))
    return sanitizeArticleHtml(s);
  return s
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join("");
}
export interface ArticleBlock {
  tag: string;
  innerHtml: string;
  text: string;
}
const blockCache = new Map<string, ArticleBlock[]>();
let cachedChars = 0;
export function parseBlocks(content: string): ArticleBlock[] {
  const cached = blockCache.get(content);
  if (cached) return cached;
  const blocks = parseUncached(content);
  if (content.length <= 500000) {
    while (blockCache.size >= 1000 || cachedChars + content.length > 8000000) {
      const first = blockCache.keys().next().value as string | undefined;
      if (first === undefined) break;
      cachedChars -= first.length;
      blockCache.delete(first);
    }
    blockCache.set(content, blocks);
    cachedChars += content.length;
  }
  return blocks;
}
function parseUncached(content: string): ArticleBlock[] {
  return parseFragment(ensureArticleHtml(content))
    .childNodes.filter(
      (n): n is DefaultTreeAdapterTypes.Element =>
        "tagName" in n && BLOCK.test(n.tagName),
    )
    .map((n) => ({
      tag: n.tagName,
      innerHtml: children(n).map(inline).join(""),
      text: plain(n),
    }));
}
export function blockTexts(content: string): string[] {
  return parseBlocks(content).map((b) => b.text);
}
export function countWordsHtml(content: string): number {
  return blockTexts(content).join(" ").trim().split(/\s+/).filter(Boolean)
    .length;
}

/** 正文字数：忽略空白、计入标点；按 Unicode 码点统计。 */
export function countCharactersHtml(content: string): number {
  return Array.from(blockTexts(content).join("")).filter(
    (character) => !/\s/u.test(character),
  ).length;
}
