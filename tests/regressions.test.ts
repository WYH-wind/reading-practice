import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeArticleHtml, blockTexts } from "../src/lib/html.ts";
import { isDue, reviewCard, cardValid } from "../src/lib/review.ts";

test("[REG-01] HTML 事件属性不得进入规范正文", () => {
  const clean = sanitizeArticleHtml('<p>x<BR onmouseover="alert(1)">y</p>');
  assert.equal(clean, "<p>x<br>y</p>");
  assert.deepEqual(blockTexts("<p>A&#x1f600; &copy; &#8217;</p>"), ["A😀 © ’"]);
});

test("[REG-02] 可解析但损坏的卡片不会让复习崩溃", () => {
  assert.doesNotThrow(() =>
    reviewCard("{}", 3, new Date("2026-11-07T10:00:00Z")),
  );
});

test("[REG-03] 稍后到期的学习步不能立即回答", () => {
  const now = new Date("2026-11-07T10:00:00Z");
  assert.equal(isDue("2026-11-07T10:10:00Z", now), false);
  assert.equal(isDue("2026-11-07T09:59:00Z", now), true);
});

test("[REG-04] 损坏卡片重建使用调用方时钟，校验覆盖所有数值", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const expected = reviewCard(null, 3, now);
  assert.deepEqual(reviewCard("{}", 3, now), expected);
  const damaged = JSON.parse(expected.cardJson);
  damaged.reps = -1;
  assert.equal(cardValid(JSON.stringify(damaged)), false);
});
