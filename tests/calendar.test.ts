import { test } from "node:test";
import assert from "node:assert/strict";
import { dayDifference } from "../src/lib/calendar.ts";

test("倒计时按日历日期计算，支持过去、闰日和跨年", () => {
  assert.equal(dayDifference("2026-11-13", "2026-11-13"), 0);
  assert.equal(dayDifference("2026-11-12", "2026-11-13"), -1);
  assert.equal(dayDifference("2027-01-01", "2026-12-31"), 1);
  assert.equal(dayDifference("2024-03-01", "2024-02-28"), 2);
});
