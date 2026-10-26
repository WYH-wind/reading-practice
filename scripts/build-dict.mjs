#!/usr/bin/env node
/**
 * 构建 ECDICT mini 词典数据（设计方案 11.2，数据源 MIT 协议）：
 *   1. 下载官方词表：https://github.com/skywind3000/ECDICT （ecdict.csv，~63MB）
 *   2. 按词频（BNC/COCA ≤60000）+ 考纲标签（四六级/考研/雅思/托福/高考/中考/GRE）筛选常用词
 *   3. 输出 public/dict-mini.json：words = [word, phonetic, translation, tag, freq] 紧凑数组
 *      + forms = 词形变化反查表（ran→run），供点词查询命中变形
 *
 * 用法：node scripts/build-dict.mjs /path/to/ecdict.csv
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const input = process.argv[2] ?? "/tmp/ecdict.csv";
const output = resolve(root, "public/dict-mini.json");

const EXAM_TAGS = new Set(["zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre"]);
const WORD_RE = /^[A-Za-z][A-Za-z'’-]*$/;
const FREQ_MAX = 60000;

/** RFC4180 解析（处理引号内逗号/换行） */
function* parseCsv(text) {
  let row = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      yield row;
      row = [];
      field = "";
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    yield row;
  }
}

function cleanTranslation(raw) {
  const lines = raw
    .split(/\\n|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.startsWith("[网络]"));
  let out = lines.slice(0, 3).join("\n");
  if (out.length > 240) out = out.slice(0, 236).trimEnd() + "…";
  return out;
}

function freqRank(bnc, frq) {
  const b = bnc > 0 && bnc <= FREQ_MAX ? bnc : Infinity;
  const f = frq > 0 && frq <= FREQ_MAX ? frq : Infinity;
  const m = Math.min(b, f);
  return Number.isFinite(m) ? m : 0;
}

const text = readFileSync(input, "utf8");
const iter = parseCsv(text);
iter.next(); // 表头

const words = [];
const forms = Object.create(null);
let total = 0;

for (const row of iter) {
  total++;
  const [word, phonetic, , translation, , , , tag, bnc, frq, exchange] = row;
  if (!word || word.length > 30 || !WORD_RE.test(word)) continue;
  if (!translation) continue;
  const tags = (tag ?? "").split(" ").filter(Boolean);
  const f = freqRank(Number(bnc) || 0, Number(frq) || 0);
  const isExam = tags.some((t) => EXAM_TAGS.has(t));
  if (!isExam && f === 0) continue;
  words.push([word, phonetic ?? "", cleanTranslation(translation), tags.filter((t) => EXAM_TAGS.has(t)).join(" "), f]);

  // 词形反查表：p 过去式 / d 过去分词 / i 现在分词 / 3 三单 / s 复数 / 0 原形提示
  if (exchange && exchange !== "0") {
    for (const pair of exchange.split("/")) {
      const idx = pair.indexOf(":");
      if (idx <= 0) continue;
      const [key, value] = [pair.slice(0, idx), pair.slice(idx + 1)];
      if (!/^(p|d|i|3|s|0|r|t)$/.test(key)) continue;
      for (const form of value.split("↔")) {
        if (!form || form === word || !WORD_RE.test(form) || forms[form] !== undefined) continue;
        forms[form] = word;
      }
    }
  }
}

mkdirSync(dirname(output), { recursive: true });
const json = JSON.stringify({ v: 1, built: new Date().toISOString().slice(0, 10), count: words.length, words, forms });
writeFileSync(output, json);
const mb = (Buffer.byteLength(json) / 1024 / 1024).toFixed(1);
console.log(`扫描 ${total} 行 → 收录 ${words.length} 词 + ${Object.keys(forms).length} 个词形映射 → ${output}（${mb} MB）`);
