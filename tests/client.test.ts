import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { emptyData } from "../src/db/schema.ts";
import {
  captureClientData,
  restoreClientData,
  restoreBackup,
  exportBackup,
  manualSnapshot,
  maybeAutoSnapshot,
} from "../src/lib/snapshots.ts";
import { saveDraft, loadDraft, clearDraft } from "../src/lib/drafts.ts";
import { createMemoryRepo } from "../src/db/memoryRepo.ts";
import {
  aiChatStream,
  setAiConfig,
  aiConfig,
  initializeAi,
  keyAvailable,
  SseDecoder,
} from "../src/lib/ai.ts";
import { buildVocabCsv } from "../src/lib/backup.ts";
const dom = new JSDOM("", { url: "http://localhost/" });
for (const k of ["window", "localStorage", "document", "Event"] as const)
  Object.defineProperty(globalThis, k, {
    value: dom.window[k],
    configurable: true,
    writable: true,
  });
beforeEach(() => localStorage.clear());
test("[CLI-01] 完整备份包含草稿/对话但排除凭据、旧备份与其他应用数据", async () => {
  localStorage.setItem("rp.ai.key", "SENTINEL_NOT_A_REAL_KEY");
  localStorage.setItem("rp.ai.chat.a", "[]");
  localStorage.setItem("reading-practice.draft.a", "draft");
  localStorage.setItem("reading-practice.restore-point", "old backup");
  localStorage.setItem("unrelated", "private");
  const data = await exportBackup(createMemoryRepo());
  assert.deepEqual(data.clientData, {
    "rp.ai.chat.a": "[]",
    "reading-practice.draft.a": "draft",
  });
  assert.equal(JSON.stringify(data).includes("SENTINEL_NOT_A_REAL_KEY"), false);
});
test("[CLI-02] 偏好追加保留当前值，较新采用输入，覆盖清理允许字段", () => {
  const d = emptyData();
  d.clientData = {
    "reading-practice.font": "24",
    "reading-practice.line": "2",
  };
  localStorage.setItem("reading-practice.font", "18");
  localStorage.setItem("reading-practice.rare", "1");
  localStorage.setItem("rp.ai.key", "local-only");
  restoreClientData(d, "merge");
  assert.equal(localStorage.getItem("reading-practice.font"), "18");
  assert.equal(localStorage.getItem("reading-practice.line"), "2");
  restoreClientData(d, "newer");
  assert.equal(localStorage.getItem("reading-practice.font"), "24");
  restoreClientData(d, "overwrite");
  assert.equal(localStorage.getItem("reading-practice.rare"), null);
  assert.equal(localStorage.getItem("rp.ai.key"), "local-only");
});
test("[CLI-03] 偏好恢复中途存储失败时还原先前偏好并报告", () => {
  localStorage.setItem("reading-practice.font", "18");
  const d = emptyData();
  d.clientData = {
    "reading-practice.font": "24",
    "reading-practice.line": "2",
  };
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (k: string, v: string) {
    if (k === "reading-practice.line") throw new Error("quota fixture");
    return original.call(this, k, v);
  };
  try {
    assert.throws(() => restoreClientData(d, "overwrite"), /偏好.*写入失败/);
    assert.deepEqual(captureClientData(), { "reading-practice.font": "18" });
  } finally {
    proto.setItem = original;
  }
});
test("[CLI-04] 不同文章草稿隔离、错身份/损坏 JSON 被忽略", () => {
  const draft = {
    articleId: "a",
    baseRevision: 2,
    title: "draft",
    subtitle: "",
    content: "hello",
    updatedAt: new Date().toISOString(),
  };
  saveDraft(draft);
  assert.deepEqual(loadDraft("a"), draft);
  assert.equal(loadDraft("b"), null);
  localStorage.setItem("reading-practice.draft.b", JSON.stringify(draft));
  assert.equal(loadDraft("b"), null);
  localStorage.setItem("reading-practice.draft.a", "bad");
  assert.equal(loadDraft("a"), null);
  saveDraft(draft);
  clearDraft("a");
  assert.equal(loadDraft("a"), null);
});
test("[CLI-05] 浏览器保护点可解析，自动快照不误调用桌面命令", async () => {
  const repo = createMemoryRepo();
  await repo.create({ title: "backup", subtitle: "", content: "hello" });
  await manualSnapshot(repo, true);
  const point = JSON.parse(
    localStorage.getItem("reading-practice.restore-point")!,
  );
  assert.equal(point.articles.length, 1);
  assert.equal(point.clientData["reading-practice.restore-point"], undefined);
  await maybeAutoSnapshot(repo);
});
async function configure() {
  await setAiConfig({
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "fixture-model",
    enabled: true,
    key: "TEST_ONLY_CREDENTIAL",
  });
}
async function withFetch(fn: typeof fetch, body: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = fn;
  try {
    await body();
  } finally {
    globalThis.fetch = original;
  }
}
test("[AI-04] DONE 必须截断同一网络块内的后续事件", () => {
  let seen = "";
  const parser = new SseDecoder((s) => (seen += s));
  parser.feed(
    'data: {"choices":[{"delta":{"content":"before"}}]}\n\ndata: [DONE]\n\ndata: {"choices":[{"delta":{"content":"after"}}]}\n\n',
  );
  assert.equal(parser.finish(), "before");
  assert.equal(seen, "before");
});
test("[AI-05] 浏览器凭据仅存在内存，旧凭据迁移成功后从持久存储清除", async () => {
  localStorage.setItem("rp.ai.baseUrl", "http://127.0.0.1:11434/v1");
  localStorage.setItem("rp.ai.key", "TEST_ONLY_CREDENTIAL");
  await initializeAi();
  assert.equal(localStorage.getItem("rp.ai.key"), null);
  assert.equal(await keyAvailable(), true);
  assert.equal(aiConfig().key, "");
  assert.equal(
    JSON.stringify(captureClientData()).includes("TEST_ONLY_CREDENTIAL"),
    false,
  );
  await setAiConfig({ key: "" });
  assert.equal(await keyAvailable(), false);
});
test("[AI-06] JSON 网关回退、42 条历史上限、请求不跟随重定向", async () => {
  await configure();
  let seen = "";
  await withFetch(
    async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
      assert.equal(init!.redirect, "error");
      const payload = JSON.parse(String(init!.body));
      assert.equal(payload.messages.length, 42);
      assert.equal(payload.messages[0].content, "8");
      assert.equal(
        (init!.headers as Record<string, string>).Authorization,
        "Bearer TEST_ONLY_CREDENTIAL",
      );
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "fixture answer" } }],
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
    async () => {
      assert.equal(
        await aiChatStream(
          Array.from({ length: 50 }, (_, i) => ({
            role: "user" as const,
            content: String(i),
          })),
          (s) => (seen += s),
        ),
        "fixture answer",
      );
      assert.equal(seen, "fixture answer");
    },
  );
});
test("[AI-07] UTF-8 多字节分片与无结尾换行的 SSE 回应完整", async () => {
  await configure();
  const bytes = new TextEncoder().encode(
    'data: {"choices":[{"delta":{"content":"你好😀"}}]}',
  );
  await withFetch(
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const b of bytes) c.enqueue(new Uint8Array([b]));
            c.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    async () => {
      let seen = "";
      assert.equal(
        await aiChatStream(
          [{ role: "user", content: "fixture" }],
          (s) => (seen += s),
        ),
        "你好😀",
      );
      assert.equal(seen, "你好😀");
    },
  );
});
test("[AI-08] HTTP 错误不回显服务返回的敏感正文", async () => {
  await configure();
  await withFetch(
    async () => new Response("SECRET_SERVER_PAYLOAD", { status: 401 }),
    async () => {
      await assert.rejects(
        () => aiChatStream([{ role: "user", content: "fixture" }], () => {}),
        (e: Error) =>
          e.message.includes("401") &&
          !e.message.includes("SECRET_SERVER_PAYLOAD"),
      );
    },
  );
});
test("[AI-09] 用户取消请求得到 AbortError，不会被误报为超时", async () => {
  await configure();
  const control = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => (started = resolve));
  await withFetch(
    async (_url, init) => {
      started();
      return new Promise((_resolve, reject) =>
        init!.signal!.addEventListener(
          "abort",
          () => reject(new DOMException("fixture stop", "AbortError")),
          { once: true },
        ),
      );
    },
    async () => {
      const pending = aiChatStream(
        [{ role: "user", content: "fixture" }],
        () => {},
        control.signal,
      );
      await ready;
      control.abort();
      await assert.rejects(
        () => pending,
        (e: Error) => e.name === "AbortError" && !e.message.includes("超时"),
      );
    },
  );
});
test("[EXP-02] CSV 正确处理公式开头、引号、逗号、换行和中文 BOM", () => {
  const csv = buildVocabCsv(
    [
      {
        id: "v",
        term: "=SUM(1,2)",
        favorite: true,
        status: "learning",
        createdAt: new Date().toISOString(),
        fsrsCard: null,
        dueAt: null,
        definition: '@fixture,"引号"\n下一行',
        sources: [],
      },
    ],
    [],
  );
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"\'=SUM(1,2)"'));
  assert.ok(csv.includes('"\'@fixture,""引号""\n下一行"'));
  assert.ok(csv.includes("\r\n"));
});
test("[AI-10] SSE 与 JSON 回应均拒绝超过 2MiB 的返回", async () => {
  await configure();
  const content = "x".repeat(2 * 1024 * 1024 + 1);
  for (const format of ["sse", "json"]) {
    await withFetch(
      async () =>
        new Response(
          format === "json"
            ? JSON.stringify({ choices: [{ message: { content } }] })
            : content,
          {
            headers: {
              "content-type":
                format === "json" ? "application/json" : "text/event-stream",
            },
          },
        ),
      async () => {
        await assert.rejects(
          () => aiChatStream([{ role: "user", content: "fixture" }], () => {}),
          /过长/,
        );
      },
    );
  }
});
test("[AI-11] 无效 JSON 不回显服务正文，禁用 AI 不发起请求", async () => {
  await configure();
  await withFetch(
    async () =>
      new Response("PRIVATE_INVALID_JSON", {
        headers: { "content-type": "application/json" },
      }),
    async () => {
      await assert.rejects(
        () => aiChatStream([{ role: "user", content: "fixture" }], () => {}),
        (e: Error) => e.message === "AI 返回格式无效",
      );
    },
  );
  await setAiConfig({ enabled: false });
  let requests = 0;
  await withFetch(
    async () => {
      requests++;
      throw new Error("should not run");
    },
    async () => {
      await assert.rejects(
        () => aiChatStream([{ role: "user", content: "fixture" }], () => {}),
        /启用 AI/,
      );
      assert.equal(requests, 0);
    },
  );
});

test("日历日记和倒计时随备份导出并恢复", async () => {
  localStorage.setItem(
    "reading-practice.calendar.diary.2026-11-13",
    "今天的记录",
  );
  localStorage.setItem(
    "reading-practice.calendar.countdowns",
    '[{"id":"1","title":"旅行","date":"2027-01-01"}]',
  );
  const backup = await exportBackup(createMemoryRepo());
  localStorage.clear();
  restoreClientData(backup, "overwrite");
  assert.equal(
    localStorage.getItem("reading-practice.calendar.diary.2026-11-13"),
    "今天的记录",
  );
  assert.match(
    localStorage.getItem("reading-practice.calendar.countdowns")!,
    /旅行/,
  );
});

test("旧日记和倒计时可在统一日历记录中读取，保存后不重复导入", async () => {
  const { loadCalendarEntries, ENTRIES_KEY } =
    await import("../src/lib/calendar.ts");
  localStorage.setItem("reading-practice.calendar.diary.2026-11-13", "旧日记");
  localStorage.setItem(
    "reading-practice.calendar.countdowns",
    JSON.stringify([{ id: "old", title: "旅行", date: "2026-12-01" }]),
  );
  const migrated = loadCalendarEntries();
  assert.equal(migrated.length, 2);
  assert.ok(
    migrated.some((entry) => entry.text === "旧日记" && !entry.countdown),
  );
  assert.ok(migrated.some((entry) => entry.text === "旅行" && entry.countdown));
  localStorage.setItem(
    ENTRIES_KEY,
    JSON.stringify(migrated.filter((entry) => entry.countdown)),
  );
  assert.deepEqual(
    loadCalendarEntries().map((entry) => entry.text),
    ["旅行"],
  );
  localStorage.setItem(ENTRIES_KEY, "invalid");
  assert.throws(() => loadCalendarEntries());
});

test("日历损坏数据与非法日期不会被视作空记录", async () => {
  const { loadCalendarEntries, ENTRIES_KEY } =
    await import("../src/lib/calendar.ts");
  for (const value of [
    JSON.stringify([
      { id: "a", date: "2025-02-29", text: "x", countdown: false },
    ]),
    JSON.stringify([
      { id: "a", date: "2024-02-29", text: "x", countdown: false },
      { id: "a", date: "2024-03-01", text: "y", countdown: false },
    ]),
  ]) {
    localStorage.setItem(ENTRIES_KEY, value);
    assert.throws(() => loadCalendarEntries());
    assert.equal(localStorage.getItem(ENTRIES_KEY), value);
  }
  localStorage.removeItem(ENTRIES_KEY);
  localStorage.setItem("reading-practice.calendar.countdowns", "broken");
  assert.throws(() => loadCalendarEntries());
  assert.equal(
    localStorage.getItem("reading-practice.calendar.countdowns"),
    "broken",
  );
});

test("客户端恢复写入及回滚都失败时明确报告部分成功", () => {
  localStorage.setItem("reading-practice.font", "18");
  const d = emptyData();
  d.clientData = {
    "reading-practice.font": "24",
    "reading-practice.line": "2",
  };
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (k: string, v: string) {
    if (
      k === "reading-practice.line" ||
      (k === "reading-practice.font" && v === "18")
    )
      throw new Error("fixture");
    return original.call(this, k, v);
  };
  try {
    assert.throws(
      () => restoreClientData(d, "overwrite"),
      /学习数据已恢复.*回滚也失败/,
    );
  } finally {
    proto.setItem = original;
  }
});

test("日历新旧键按三种模式恢复，重复导入保持一致", async () => {
  const { ENTRIES_KEY, COUNTDOWNS_KEY, loadCalendarEntries } =
    await import("../src/lib/calendar.ts");
  const oldKey = "reading-practice.calendar.diary.2024-02-29";
  const local = JSON.stringify([
    { id: "local", date: "2024-02-29", text: "本机", countdown: false },
  ]);
  const incoming = JSON.stringify([
    { id: "backup", date: "2024-03-01", text: "备份", countdown: true },
  ]);
  const data = emptyData();
  data.clientData = { [ENTRIES_KEY]: incoming, [COUNTDOWNS_KEY]: "[]" };
  for (const mode of ["merge", "newer", "overwrite"] as const) {
    localStorage.clear();
    localStorage.setItem(ENTRIES_KEY, local);
    localStorage.setItem(oldKey, "旧日记");
    restoreClientData(data, mode);
    const first = captureClientData();
    assert.equal(
      localStorage.getItem(ENTRIES_KEY),
      mode === "merge" ? local : incoming,
    );
    assert.equal(
      localStorage.getItem(oldKey),
      mode === "overwrite" ? null : "旧日记",
    );
    assert.equal(localStorage.getItem(COUNTDOWNS_KEY), "[]");
    assert.equal(
      loadCalendarEntries()[0].text,
      mode === "merge" ? "本机" : "备份",
    );
    restoreClientData(data, mode);
    assert.deepEqual(captureClientData(), first);
  }
});

test("旧备份缺少客户端数据时保留本机，空对象仅在覆盖时清除", () => {
  const key = "reading-practice.calendar.diary.2024-02-29";
  const missing = emptyData();
  localStorage.setItem(key, "保留");
  restoreClientData(missing, "overwrite");
  assert.equal(localStorage.getItem(key), "保留");
  const empty = emptyData();
  empty.clientData = {};
  restoreClientData(empty, "newer");
  assert.equal(localStorage.getItem(key), "保留");
  restoreClientData(empty, "overwrite");
  assert.equal(localStorage.getItem(key), null);
});

test("恢复失败时只回滚受影响的键，即使一项回滚失败仍尝试其他键", () => {
  const first = "reading-practice.font",
    second = "reading-practice.line",
    untouched = "reading-practice.calendar.entries";
  localStorage.setItem(first, "18");
  localStorage.setItem(second, "1.8");
  localStorage.setItem(untouched, "unaffected");
  const backup = emptyData();
  backup.clientData = { [first]: "24", [second]: "2" };
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (key: string, value: string) {
    if (
      (key === second && value === "2") ||
      (key === second && value === "1.8")
    )
      throw new Error("fixture");
    return original.call(this, key, value);
  };
  try {
    assert.throws(() => restoreClientData(backup, "newer"), /回滚也失败/);
    assert.equal(localStorage.getItem(first), "18");
    assert.equal(localStorage.getItem(untouched), "unaffected");
  } finally {
    proto.setItem = original;
  }
});

test("保护点创建失败时不应执行数据恢复", async () => {
  const repo = createMemoryRepo();
  const article = await repo.create({
    title: "原文",
    subtitle: "",
    content: "原内容",
  });
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (key: string, value: string) {
    if (key === "reading-practice.restore-point")
      throw new Error("fixture quota");
    return original.call(this, key, value);
  };
  try {
    const backup = emptyData();
    backup.clientData = { "reading-practice.font": "30" };
    await assert.rejects(
      () => restoreBackup(repo, backup, "overwrite"),
      /fixture quota/,
    );
    assert.equal((await repo.get(article.id))?.title, "原文");
    assert.equal(localStorage.getItem("reading-practice.font"), null);
  } finally {
    proto.setItem = original;
  }
});

test("数据库恢复失败时保留保护点且不写客户端数据", async () => {
  const repo = createMemoryRepo();
  await repo.create({ title: "恢复前", subtitle: "", content: "内容" });
  localStorage.setItem("reading-practice.font", "18");
  const backup = emptyData();
  backup.clientData = { "reading-practice.font": "24" };
  repo.importAll = async () => {
    throw new Error("database fixture");
  };
  await assert.rejects(
    () => restoreBackup(repo, backup, "overwrite"),
    /database fixture/,
  );
  assert.equal(localStorage.getItem("reading-practice.font"), "18");
  const point = JSON.parse(
    localStorage.getItem("reading-practice.restore-point")!,
  );
  assert.equal(point.articles[0].title, "恢复前");
  assert.equal(point.clientData["reading-practice.font"], "18");
});

test("客户端恢复失败时数据库已更新，保护点仍保存恢复前数据", async () => {
  const repo = createMemoryRepo();
  await repo.create({ title: "恢复前", subtitle: "", content: "内容" });
  localStorage.setItem("reading-practice.font", "18");
  const isolated = new Map<string, string>();
  const other = createMemoryRepo({
    getItem: (key) => isolated.get(key) ?? null,
    setItem: (key, value) => {
      isolated.set(key, value);
    },
  });
  await other.create({ title: "备份文章", subtitle: "", content: "内容" });
  const backup = await exportBackup(other);
  backup.clientData = { "reading-practice.font": "24" };
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (key: string, value: string) {
    if (key === "reading-practice.font" && value === "24")
      throw new Error("client fixture");
    return original.call(this, key, value);
  };
  try {
    await assert.rejects(
      () => restoreBackup(repo, backup, "overwrite"),
      /学习数据已恢复.*客户端数据已回滚/,
    );
    assert.equal(
      (await repo.list({ query: "", sort: "date" }))[0].title,
      "备份文章",
    );
    assert.equal(localStorage.getItem("reading-practice.font"), "18");
    const point = JSON.parse(
      localStorage.getItem("reading-practice.restore-point")!,
    );
    assert.equal(point.articles[0].title, "恢复前");
    assert.equal(point.clientData["reading-practice.font"], "18");
  } finally {
    proto.setItem = original;
  }
});
