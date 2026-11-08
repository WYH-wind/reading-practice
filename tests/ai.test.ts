import { test } from "node:test";
import assert from "node:assert/strict";
import { SseDecoder, articleContext, validateAiUrl } from "../src/lib/ai.ts";
test("[AI-01] SSE 支持拆包、CRLF、多行 data 与无换行尾部", () => {
  let text = "";
  const d = new SseDecoder((s) => (text += s));
  for (const part of [
    'data: {"choices":[\r',
    "\n",
    'data: {"delta":{"content":"你"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}',
  ])
    d.feed(part);
  assert.equal(d.finish(), "你好");
  assert.equal(text, "你好");
});
test("[AI-02] 长文末尾选区进入上下文，不被前 9000 字截断", () => {
  const body = "a".repeat(20000) + "The final sentence about memory.";
  const context = articleContext(
    body,
    "请解释「The final sentence about memory.」",
  );
  assert.ok(context.text.includes("final sentence"));
  assert.ok(context.scope.includes("非全文"));
});
test("[AI-03] AI 地址不允许明文远端或内嵌凭据", () => {
  for (const bad of [
    "http://example.com",
    "file:///tmp/a",
    "https://user:key@x.com",
    "https://x.com?key=secret",
  ])
    assert.throws(() => validateAiUrl(bad));
  assert.equal(
    validateAiUrl("http://127.0.0.1:11434/v1/"),
    "http://127.0.0.1:11434/v1",
  );
});
