import { normalizeBackup } from "../db/schema";
import type { Article } from "../types";
import type { BackupData, VocabularyItem } from "../db/repo";
import { extractSentence } from "./anchor";
import { blockTexts } from "./html";
import { fmtDate } from "../fmt";

/** 解析并校验备份 JSON（设计方案 4.7） */
export function parseBackup(json: string): BackupData {
  if (json.length > 50 * 1024 * 1024)
    throw new Error("备份超过 50MB，请拆分后导入");
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("文件不是有效的 JSON");
  }
  return normalizeBackup(data);
}

function csvField(v: string): string {
  const safe = /^(?:[\t\r]|\s*[=+@-])/.test(v) ? "\'" + v : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

const STATUS_LABEL: Record<string, string> = {
  learning: "复习中",
  mastered: "已掌握",
  ignored: "不再收录",
};

/**
 * 词汇 CSV（可直接导入 Anki，设计方案 4.7）：
 * 列 = 词条 / 笔记 / 例句 / 状态 / 出处（文章名·日期）。
 */
export function buildVocabCsv(
  items: VocabularyItem[],
  articles: Article[],
): string {
  const parasByArticle = new Map<string, string[]>(
    articles.map((a) => [a.id, blockTexts(a.content)]),
  );
  const lines: string[] = ["词条,笔记,例句,状态,出处"];
  for (const v of items) {
    const notes: string[] = v.definition?.trim() ? [v.definition.trim()] : [];
    const sentences: string[] = [];
    const sources: string[] = [];
    for (const s of v.sources) {
      if (s.noteText.trim() !== "" && !notes.includes(s.noteText.trim()))
        notes.push(s.noteText.trim());
      const paras = parasByArticle.get(s.articleId);
      sentences.push(
        s.sentence
          ? s.sentence
          : paras && paras[s.paragraphIndex] !== undefined
            ? extractSentence(
                paras[s.paragraphIndex],
                s.startOffset,
                s.endOffset,
              )
            : s.selectedText,
      );
      sources.push(`${s.articleTitle}（${fmtDate(s.articleDate)}）`);
    }
    lines.push(
      [
        csvField(v.term),
        csvField(notes.join(" | ")),
        csvField(sentences.join(" | ")),
        csvField(STATUS_LABEL[v.status] ?? v.status),
        csvField(sources.join("；")),
      ].join(","),
    );
  }
  // BOM：保证 Excel 正确识别 UTF-8 中文
  return "\uFEFF" + lines.join("\r\n");
}
