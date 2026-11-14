import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { emptyData } from "../src/db/schema.ts";
import {
  captureClientData,
  restoreClientData,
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
