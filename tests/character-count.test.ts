import { test } from "node:test";
import assert from "node:assert/strict";
import { countCharactersHtml } from "../src/lib/html.ts";
import { createMemoryRepo } from "../src/db/memoryRepo.ts";

test("中文长文统计文字而不是空格分隔的词组", async () => {
  const text = Array(26).fill("中文阅读练习".repeat(8)).join(" ");
  const storage = new Map<string, string>();
  const repo = createMemoryRepo({
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      storage.set(key, value);
    },
  });
  const article = await repo.create({
    title: "测试",
    subtitle: "",
    content: text,
  });
  assert.equal(
    countCharactersHtml((await repo.get(article.id))!.content),
    1248,
  );
});
test("字符数排除空白和 HTML 标签，包含标点并正确处理实体与表情", () => {
  assert.equal(countCharactersHtml("<p>你 好 &amp; A😀</p><p>世 界！</p>"), 8);
});
