import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { createStoreRepo, clone } from "../src/db/storeRepo.ts";
import { emptyData } from "../src/db/schema.ts";
import { blockTexts } from "../src/lib/html.ts";
const results = [];
for (const size of [100, 1000, 10000]) {
  const data = emptyData(),
    time = "2026-11-08T00:00:00.000Z";
  for (let i = 0; i < size; i++) {
    const base = {
      id: `a${i}`,
      created_at: time,
      updated_at: time,
      deleted_at: null,
    };
    data.articles.push({
      ...base,
      title: `Reading ${i}`,
      subtitle: "Benchmark",
      content: `<p>Article ${i}: a quiet reading practice helps us understand difficult ideas and build small habits.</p><p>Take time to reflect on the meaning of each sentence.</p>`,
      status: "new",
      learned_at: null,
      folder_id: null,
    });
    data.notes.push({
      ...base,
      id: `n${i}`,
      article_id: `a${i}`,
      paragraph_index: 0,
      start_offset: 0,
      end_offset: 7,
      selected_text: "Article",
      note_text: "文章",
      style: "underline",
    });
    data.vocabulary.push({
      ...base,
      id: `v${i}`,
      term: `term${i}`,
      favorite: 1,
      status: "learning",
      fsrs_card: null,
      due_at: null,
    });
    data.vocab_sources.push({
      vocab_id: `v${i}`,
      note_id: `n${i}`,
      updated_at: time,
    });
  }
  let stored = clone(data);
  const r = createStoreRepo({
    load: async () => ({ data: clone(stored), revision: 0 }),
    commit: async (_before, next, revision) => {
      stored = clone(next);
      return revision + 1;
    },
  });
  async function measure(fn: () => unknown | Promise<unknown>) {
    const start = performance.now();
    await fn();
    return Number((performance.now() - start).toFixed(2));
  }
  const coldLoad = await measure(() => r.list({ query: "", sort: "date" }));
  const list = await measure(() => r.list({ query: "", sort: "date" }));
  const search = await measure(() =>
    r.list({ query: "difficult ideas", sort: "date" }),
  );
  const counts = await measure(() => r.reviewCounts());
  const sources = await measure(() => r.listVocab());
  const first = await r.get("a0");
  const save = await measure(() =>
    r.update("a0", {
      title: "Updated",
      subtitle: "",
      content: first!.content,
      expectedRevision: first!.revision,
    }),
  );
  results.push({
    size,
    coldLoadMs: coldLoad,
    listMs: list,
    searchMs: search,
    reviewCountsMs: counts,
    vocabWithSourcesMs: sources,
    saveWithCloneAdapterMs: save,
  });
}
const dictStart = performance.now();
const dict = JSON.parse(
  readFileSync(new URL("../public/dict-mini.json", import.meta.url), "utf8"),
);
const words = new Map<string, unknown>(
  dict.words.map((w: unknown[]) => [w[0], w]),
);
const dictCold = performance.now() - dictStart;
const lookupStart = performance.now();
for (let i = 0; i < 10000; i++) words.get("reading");
const report = {
  measuredAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  },
  scope:
    "Synthetic repository benchmark in Node, clone adapter; excludes WebView render, disk latency and native IPC. Each row has one article, note, vocabulary and source; 2 short paragraphs per article.",
  results,
  dictionary: {
    entries: words.size,
    coldReadParseMapMs: Number(dictCold.toFixed(2)),
    warmAverageMs: Number(
      ((performance.now() - lookupStart) / 10000).toFixed(6),
    ),
  },
  textCoordinates: blockTexts("<p>A😀 &copy;</p>"),
};
writeFileSync(
  process.argv[2]
    ? resolve(process.argv[2])
    : new URL("../docs/upgrade-2026-11-08/benchmark.json", import.meta.url),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify(report, null, 2));
