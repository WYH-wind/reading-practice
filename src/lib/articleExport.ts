import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import type { Article } from "../types";
import { isArticleHeading, parseBlocks } from "./html";

type Node = DefaultTreeAdapterTypes.Node;
type Style = { bold?: boolean; italic?: boolean; underline?: boolean };
type Run = Style & { text: string };
export type ExportBlock = {
  kind: "title" | "subtitle" | "heading" | "paragraph" | "quote";
  listMarker?: string;
  runs: Run[];
};

function inlineRuns(nodes: Node[], style: Style = {}): Run[] {
  return nodes.flatMap((node): Run[] => {
    if (node.nodeName === "#text")
      return [
        { ...style, text: (node as DefaultTreeAdapterTypes.TextNode).value },
      ];
    if (!("tagName" in node)) return [];
    if (node.tagName === "br") return [{ ...style, text: "\n" }];
    const next = {
      ...style,
      bold: style.bold || node.tagName === "strong",
      italic: style.italic || node.tagName === "em",
      underline: style.underline || node.tagName === "u",
    };
    return inlineRuns(node.childNodes ?? [], next);
  });
}
export function articleBlocks(
  article: Pick<Article, "title" | "subtitle" | "content">,
): ExportBlock[] {
  const result: ExportBlock[] = [
    { kind: "title", runs: [{ text: article.title }] },
  ];
  if (article.subtitle.trim())
    result.push({ kind: "subtitle", runs: [{ text: article.subtitle }] });
  for (const [i, block] of parseBlocks(article.content).entries())
    result.push({
      kind: isArticleHeading(block.tag)
        ? "heading"
        : block.tag === "blockquote"
          ? "quote"
          : "paragraph",
      listMarker: block.list
        ? block.list.tag === "ol"
          ? `${i - block.list.start + 1}.`
          : "-"
        : undefined,
      runs: inlineRuns(parseFragment(block.innerHtml).childNodes),
    });
  return result;
}
const mdEscape = (text: string) =>
  text.replace(/([\\`*_{}\[\]<>#+.!|~-])/g, "\\$1");
export function articleMarkdown(
  article: Pick<Article, "title" | "subtitle" | "content">,
): string {
  return (
    articleBlocks(article)
      .map((block) => {
        const text = block.runs
          .map((run) => {
            let value = mdEscape(run.text).replace(/\n/g, "  \n");
            if (run.underline) value = `<u>${value}</u>`;
            if (run.italic) value = `*${value}*`;
            if (run.bold) value = `**${value}**`;
            return value;
          })
          .join("");
        if (block.listMarker) {
          const indent = " ".repeat(block.listMarker.length + 1);
          return `${block.listMarker} ${text.replaceAll("\n", "\n" + indent)}`;
        }
        if (block.kind === "quote" || block.kind === "subtitle")
          return "> " + text.replaceAll("\n", "\n> ");
        return (
          (block.kind === "title"
            ? "# "
            : block.kind === "heading"
              ? "## "
              : "") + text
        );
      })
      .join("\n\n") + "\n"
  );
}
const enc = new TextEncoder();
const xml = (value: string) =>
  value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const concat = (chunks: Uint8Array[]) => {
  const output = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
};
function header(
  length: number,
  fields: [number, number, number][],
): Uint8Array {
  const data = new Uint8Array(length),
    view = new DataView(data.buffer);
  for (const [offset, size, value] of fields)
    size === 2
      ? view.setUint16(offset, value, true)
      : view.setUint32(offset, value, true);
  return data;
}
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** ZIP stored entries, UTF-8 names; no dynamic paths or executable content. */
export function makeZip(
  entries: { name: string; data: Uint8Array }[],
): Uint8Array {
  const local: Uint8Array[] = [],
    central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name),
      size = entry.data.length,
      crc = crc32(entry.data);
    const h = header(30, [
      [0, 4, 0x04034b50],
      [4, 2, 20],
      [6, 2, 0x800],
      [14, 4, crc],
      [18, 4, size],
      [22, 4, size],
      [26, 2, name.length],
    ]);
    local.push(h, name, entry.data);
    central.push(
      header(46, [
        [0, 4, 0x02014b50],
        [4, 2, 20],
        [6, 2, 20],
        [8, 2, 0x800],
        [16, 4, crc],
        [20, 4, size],
        [24, 4, size],
        [28, 2, name.length],
        [42, 4, offset],
      ]),
      name,
    );
    offset += h.length + name.length + size;
  }
  const directory = concat(central);
  return concat([
    ...local,
    directory,
    header(22, [
      [0, 4, 0x06054b50],
      [8, 2, entries.length],
      [10, 2, entries.length],
      [12, 4, directory.length],
      [16, 4, offset],
    ]),
  ]);
}
export function articleDocx(
  article: Pick<Article, "title" | "subtitle" | "content">,
): Uint8Array {
  const paragraphs = articleBlocks(article)
    .map((block) => {
      const size =
        block.kind === "title" ? 36 : block.kind === "heading" ? 28 : 24;
      const runs = (
        block.listMarker
          ? [{ text: block.listMarker + " " }, ...block.runs]
          : block.runs
      )
        .flatMap((run) =>
          run.text
            .split("\n")
            .flatMap((part, i) => [
              ...(i ? ["<w:r><w:br/></w:r>"] : []),
              `<w:r><w:rPr>${run.bold || block.kind === "title" || block.kind === "heading" ? "<w:b/>" : ""}${run.italic ? "<w:i/>" : ""}${run.underline ? '<w:u w:val="single"/>' : ""}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xml(part)}</w:t></w:r>`,
            ]),
        )
        .join("");
      return `<w:p><w:pPr><w:spacing w:after="200" w:line="360" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
    })
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  return makeZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "word/document.xml", data: enc.encode(document) },
  ]);
}

export function pdfFromJpegs(
  images: Uint8Array[],
  width: number,
  height: number,
): Uint8Array {
  const chunks: Uint8Array[] = [enc.encode("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
  const offsets = [0];
  let length = chunks[0].length;
  const add = (s: string | Uint8Array) => {
    const b = typeof s === "string" ? enc.encode(s) : s;
    chunks.push(b);
    length += b.length;
  };
  const object = (id: number, body: string) => {
    offsets[id] = length;
    add(`${id} 0 obj\n${body}\nendobj\n`);
  };
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(
    2,
    `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`,
  );
  images.forEach((img, i) => {
    const id = 3 + i * 3,
      stream = `q\n595.28 0 0 841.89 0 0 cm\n/Im0 Do\nQ\n`;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`,
    );
    offsets[id + 1] = length;
    add(
      `${id + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`,
    );
    add(img);
    add("\nendstream\nendobj\n");
    object(
      id + 2,
      `<< /Length ${enc.encode(stream).length} >>\nstream\n${stream}endstream`,
    );
  });
  const start = length;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++)
    add(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  add(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  );
  return concat(chunks);
}
