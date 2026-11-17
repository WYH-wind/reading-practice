import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  type Card,
  type Grade,
} from "ts-fsrs";
import type { ReviewRating } from "../db/repo";

/**
 * FSRS 间隔复习封装（设计方案 11.1，第二轮调研结论：ts-fsrs 零依赖、默认参数免训练即优于 SM-2）。
 * 新词（无卡片）视为立即到期，进入「先复习后新读」队列；
 * 同词再做笔记自动复活已有卡片（schedule 连续性保留）。
 */

const scheduler = fsrs(
  generatorParameters({ learning_steps: ["10m"], relearning_steps: ["10m"] }),
);

export const RATING_LABEL: Record<ReviewRating, string> = {
  1: "忘记",
  2: "困难",
  3: "良好",
  4: "简单",
};

/** 存储的卡片 JSON → ts-fsrs Card（损坏/缺失按新词兜底，不阻断复习） */
function readCard(json: string): Card {
  const c = JSON.parse(json) as Card;
  if (!c || typeof c !== "object" || ![0, 1, 2, 3].includes(c.state))
    throw new Error("Invalid card");
  for (const k of [
    "stability",
    "difficulty",
    "elapsed_days",
    "scheduled_days",
    "reps",
    "lapses",
    "learning_steps",
  ] as const) {
    if (k === "learning_steps" && c[k] === undefined) {
      c[k] = 0;
      continue;
    }
    if (typeof c[k] !== "number" || !Number.isFinite(c[k]) || c[k] < 0)
      throw new Error("Invalid card");
  }
  c.due = new Date(c.due);
  if (!Number.isFinite(c.due.getTime())) throw new Error("Invalid date");
  if (c.last_review) {
    c.last_review = new Date(c.last_review);
    if (!Number.isFinite(c.last_review.getTime()))
      throw new Error("Invalid date");
  }
  return c;
}
export function parseCard(
  json: string | null | undefined,
  now = new Date(),
): Card {
  if (!json) return createEmptyCard(now);
  try {
    return readCard(json);
  } catch {
    return createEmptyCard(now);
  }
}

export interface ReviewOutcome {
  /** 新卡片状态（序列化 JSON，直接落库 fsrs_card） */
  cardJson: string;
  /** 下次到期时间 ISO（落库 due_at） */
  dueAt: string;
  /** 排程间隔天数（0 = 当天稍后，learning step） */
  intervalDays: number;
  /** 记忆已稳定（间隔 ≥30 天），可在词汇库标为已掌握 */
  suggestMastered: boolean;
}

/** 复习评分 → 下一状态。cardJson 传 null 表示首次复习（新词）。 */
export function reviewCard(
  cardJson: string | null,
  rating: ReviewRating,
  now = new Date(),
): ReviewOutcome {
  const card = cardJson ? parseCard(cardJson, now) : createEmptyCard(now);
  const { card: next } = scheduler.next(card, now, rating as Grade);
  return {
    cardJson: JSON.stringify(next),
    dueAt: next.due.toISOString(),
    intervalDays: next.scheduled_days,
    suggestMastered: next.scheduled_days >= 30,
  };
}

/** 评分按钮的预览间隔文案：当天稍后 / N 天 */
export function previewInterval(
  cardJson: string | null,
  rating: ReviewRating,
  now = new Date(),
): string {
  const { intervalDays, dueAt } = reviewCard(cardJson, rating, now);
  return intervalDays === 0
    ? `${Math.max(1, Math.round((Date.parse(dueAt) - now.getTime()) / 60000))} 分钟`
    : `${intervalDays} 天`;
}

/** 到期判定：以实际时刻放行，未来的学习步留在等待队列 */
export function isDue(dueAt: string | null, now = new Date()): boolean {
  if (!dueAt) return true;
  return (
    Number.isFinite(Date.parse(dueAt)) && Date.parse(dueAt) <= now.getTime()
  );
}

/** 复习进度标签（词汇库列表展示，v1.5）：仅对 learning 词有意义 */
export function dueLabel(
  item: { dueAt: string | null },
  now = new Date(),
): string {
  if (!item.dueAt) return "待首次复习";
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  const due = new Date(item.dueAt).getTime();
  if (due <= now.getTime()) return "现在到期";
  if (due <= endOfToday)
    return `${Math.max(1, Math.ceil((due - now.getTime()) / 60000))} 分钟后`;
  return `${Math.ceil((due - endOfToday) / 86400000)} 天后复习`;
}

/** 记忆稳定（间隔 ≥30 天）：词汇库 🌱 提示，可标已掌握 */
export function isStable(cardJson: string | null): boolean {
  if (!cardJson) return false;
  try {
    const c = JSON.parse(cardJson) as { scheduled_days?: number };
    return (c.scheduled_days ?? 0) >= 30;
  } catch {
    return false;
  }
}

/** 复习队列排序：旧卡按到期时间升序，新词排在后面 */
export function byDueOrder(
  a: { dueAt: string | null; createdAt?: string },
  b: { dueAt: string | null; createdAt?: string },
): number {
  if (!a.dueAt && b.dueAt) return 1;
  if (a.dueAt && !b.dueAt) return -1;
  if (!a.dueAt && !b.dueAt)
    return (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
  return a.dueAt!.localeCompare(b.dueAt!);
}

export const RATING_VALUES: ReviewRating[] = [
  Rating.Again,
  Rating.Good,
  Rating.Easy,
] as ReviewRating[];

export function isToday(dueAt: string | null, now = new Date()): boolean {
  return (
    !dueAt ||
    Date.parse(dueAt) <=
      new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        23,
        59,
        59,
        999,
      ).getTime()
  );
}
export function cardValid(json: string | null): boolean {
  if (!json) return true;
  try {
    readCard(json);
    return true;
  } catch {
    return false;
  }
}
