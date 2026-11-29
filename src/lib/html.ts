import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type ListTag = "ul" | "ol";
const BLOCK = /^(p|h[1-6]|blockquote)$/;
const CONTAINER = /^(div|section|article|li|main)$/;
export const isArticleHeading = (tag: string) => /^h[1-6]$/.test(tag);
const isList = (tag: string): tag is ListTag => tag === "ul" || tag === "ol";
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
  function visitList(list: HtmlElement, tag: ListTag) {
    let items: string[] = [];
    const flushList = () => {
      if (items.length) blocks.push(`<${tag}>${items.join("")}</${tag}>`);
      items = [];
    };
    for (const item of list.childNodes) {
      if (!("tagName" in item) || item.tagName !== "li") continue;
      let body = "";
      let emitted = false;
      const flushItem = () => {
        items.push(`<li>${body}</li>`);
        body = "";
        emitted = true;
      };
      for (const child of item.childNodes) {
        if ("tagName" in child && isList(child.tagName)) {
          if (body.trim()) flushItem();
          flushList();
          visitList(child, child.tagName);
          emitted = true;
        } else body += inline(child);
      }
      if (body.trim() || !emitted) flushItem();
    }
    flushList();
  }
  function visit(n: HtmlNode): void {
    if (
      "tagName" in n &&
      (DROP.has(n.tagName) || n.namespaceURI !== "http://www.w3.org/1999/xhtml")
    )
      return;
    if ("tagName" in n && isList(n.tagName)) {
      flush();
      visitList(n, n.tagName);
    } else if ("tagName" in n && n.tagName === "blockquote") {
      flush();
      const hasBlocks = n.childNodes.some(
        (child) => "tagName" in child && BLOCK.test(child.tagName),
      );
      if (hasBlocks) {
        for (const child of n.childNodes) {
          const body = inline(child);
          if (body.trim()) blocks.push(`<blockquote>${body}</blockquote>`);
        }
      } else {
        blocks.push(
          `<blockquote>${n.childNodes.map(inline).join("")}</blockquote>`,
        );
      }
    } else if ("tagName" in n && BLOCK.test(n.tagName)) {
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
  list?: { tag: ListTag; start: number };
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
  const blocks: ArticleBlock[] = [];
  const block = (n: HtmlElement): ArticleBlock => ({
    tag: n.tagName,
    innerHtml: children(n).map(inline).join(""),
    text: plain(n),
  });
  for (const n of parseFragment(ensureArticleHtml(content)).childNodes) {
    if (!("tagName" in n)) continue;
    if (BLOCK.test(n.tagName)) blocks.push(block(n));
    else if (isList(n.tagName)) {
      const list = { tag: n.tagName, start: blocks.length };
      for (const item of n.childNodes)
        if ("tagName" in item && item.tagName === "li")
          blocks.push({ ...block(item), list });
    }
  }
  return blocks;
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
