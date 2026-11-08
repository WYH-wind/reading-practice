import type { ActivityDay } from "../db/repo";

/** ISO 时间 → 本地时区 YYYY-MM-DD（日历与统计共用口径） */
export function localDateKey(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayKey(): string {
  return fmtDate(new Date());
}

/** 活动计数按日期索引 */
export function buildActivityMap(
  days: ActivityDay[],
): Map<string, ActivityDay> {
  return new Map(days.map((d) => [d.date, d]));
}

export function isLearningDay(d: ActivityDay | undefined): boolean {
  // v1.4：完成复习也算学习行为（设计方案 11.1），保持连续打卡口径一致
  return (
    !!d &&
    (d.notes > 0 || d.learned > 0 || d.reviews > 0 || (d.reading ?? 0) > 0)
  );
}

/**
 * 连续学习日（设计方案 4.5）：连续口径 = 任一学习行为；零惩罚——
 * 当天还没有活动时从昨天起算，不打断已有连续。
 */
export function computeStreak(
  map: Map<string, ActivityDay>,
  now = new Date(),
): number {
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!isLearningDay(map.get(fmtDate(cursor)))) {
    cursor.setDate(cursor.getDate() - 1); // 今天还没学：不打断连续
  }
  let streak = 0;
  for (;;) {
    if (!isLearningDay(map.get(fmtDate(cursor)))) break;
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/** 累计学习天数 */
export function totalLearningDays(map: Map<string, ActivityDay>): number {
  let n = 0;
  for (const day of map.values()) if (isLearningDay(day)) n++;
  return n;
}
