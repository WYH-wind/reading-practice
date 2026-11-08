import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeStreak,
  isLearningDay,
  buildActivityMap,
  localDateKey,
  totalLearningDays,
} from "../src/lib/activity.ts";
import type { ActivityDay } from "../src/db/repo.ts";
const day = (date: string, patch: Partial<ActivityDay> = {}): ActivityDay => ({
  date,
  articles: 0,
  notes: 0,
  learned: 0,
  reviews: 0,
  reading: 0,
  ...patch,
});
test("[ACT-01] 收藏文章不算学习，阅读/标注/完成/复习分别算学习", () => {
  assert.equal(isLearningDay(undefined), false);
  assert.equal(isLearningDay(day("2026-11-08", { articles: 10 })), false);
  for (const key of ["notes", "learned", "reviews", "reading"] as const)
    assert.equal(isLearningDay(day("2026-11-08", { [key]: 1 })), true);
});
test("[ACT-02] 今天尚未学习从昨天累计，断档停止，累计天数排除收藏日", () => {
  const map = buildActivityMap([
    day("2026-11-08", { articles: 3 }),
    day("2026-11-07", { reading: 1 }),
    day("2026-11-06", { reviews: 1 }),
    day("2026-11-04", { notes: 1 }),
  ]);
  assert.equal(computeStreak(map, new Date(2026, 10, 8, 12)), 2);
  assert.equal(totalLearningDays(map), 3);
});
test("[ACT-03] 闰年跨月和跨年连续天数不遗漏", () => {
  const leap = buildActivityMap(
    ["2024-02-28", "2024-02-29", "2024-03-01"].map((date) =>
      day(date, { notes: 1 }),
    ),
  );
  assert.equal(computeStreak(leap, new Date(2024, 2, 1, 12)), 3);
  const year = buildActivityMap(
    ["2025-12-31", "2026-01-01"].map((date) => day(date, { reviews: 1 })),
  );
  assert.equal(computeStreak(year, new Date(2026, 0, 1, 12)), 2);
});
test("[ACT-04] 活动归日使用本地日历日期", () => {
  assert.equal(
    localDateKey(new Date(2026, 10, 8, 0, 15).toISOString()),
    "2026-11-08",
  );
  assert.equal(
    localDateKey(new Date(2026, 10, 7, 23, 59).toISOString()),
    "2026-11-07",
  );
});
