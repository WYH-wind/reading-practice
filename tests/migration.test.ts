import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStorage } from "./helpers/store.ts";
import { createMemoryRepo } from "../src/db/memoryRepo.ts";
import { emptyData, normalizeBackup } from "../src/db/schema.ts";
const time = "2026-10-01T00:00:00Z";
test("[MIG-01] 旧浏览器格式迁移保留原始副本与标注出处", async () => {
  const storage = memoryStorage();
  const raw = JSON.stringify({
    articles: [
      {
        id: "a",
        title: "old",
        subtitle: "",
        content: "hello world",
        status: "learning",
        wordCount: 2,
        createdAt: time,
        updatedAt: time,
      },
    ],
    notes: [
      {
        id: "n",
        articleId: "a",
        paragraphIndex: 0,
        startOffset: 0,
        endOffset: 5,
        selectedText: "hello",
        noteText: "你好",
        style: "underline",
        quotePrefix: "",
        quoteSuffix: " world",
        anchorStatus: "anchored",
        createdAt: time,
        updatedAt: time,
      },
    ],
    vocab: [
      {
        id: "v",
        term: "hello",
        favorite: true,
        status: "learning",
        createdAt: time,
        sources: [
          {
            noteId: "n",
            articleId: "a",
            articleTitle: "old",
            articleDate: time,
            noteDate: time,
            selectedText: "hello",
            noteText: "你好",
            style: "underline",
            paragraphIndex: 0,
            startOffset: 0,
            endOffset: 5,
          },
        ],
      },
    ],
  });
  storage.setItem("reading-practice.dev", raw);
  const r = createMemoryRepo(storage);
  assert.equal((await r.list({ query: "hello", sort: "date" })).length, 1);
  assert.equal((await r.listVocab())[0].sources[0].noteText, "你好");
  assert.equal(storage.getItem("reading-practice.dev.legacy"), raw);
  assert.equal(JSON.parse(storage.getItem("reading-practice.dev")!).format, 2);
  const backup = await r.exportAll();
  assert.doesNotThrow(() => normalizeBackup(backup));
});
test("[MIG-02] 旧词汇的原文已经丢失时仍迁移成归档出处", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "reading-practice.dev",
    JSON.stringify({
      articles: [],
      notes: [],
      vocab: [
        {
          id: "v",
          term: "hello",
          favorite: false,
          status: "mastered",
          createdAt: time,
          sources: [
            {
              noteId: "lost-note",
              articleId: "lost-article",
              articleTitle: "archived",
              articleDate: time,
              noteDate: time,
              selectedText: "hello",
              noteText: "旧释义",
              style: "underline",
              paragraphIndex: 0,
              startOffset: 0,
              endOffset: 5,
            },
          ],
        },
      ],
    }),
  );
  const r = createMemoryRepo(storage);
  assert.equal((await r.list({ query: "", sort: "date" })).length, 0);
  const [v] = await r.listVocab();
  assert.equal(v.sources[0].archived, true);
  assert.equal(v.sources[0].noteText, "旧释义");
  assert.equal(v.reviewEnabled, false);
});
test("[MIG-03] 损坏浏览器数据拒绝打开，不能伪装成空库或覆盖原文", async () => {
  const storage = memoryStorage();
  storage.setItem("reading-practice.dev", "{broken");
  const r = createMemoryRepo(storage);
  await assert.rejects(() => r.list({ query: "", sort: "date" }));
  assert.equal(storage.getItem("reading-practice.dev"), "{broken");
});
test("[MIG-04] 持久化修订元数据损坏时拒绝打开", async () => {
  for (const revision of [undefined, null, -1, 0.5, "1"]) {
    const storage = memoryStorage();
    storage.setItem(
      "reading-practice.dev",
      JSON.stringify({ format: 2, data: emptyData(), revision }),
    );
    const r = createMemoryRepo(storage);
    await assert.rejects(() => r.list({ query: "", sort: "date" }), /修订/);
  }
});
