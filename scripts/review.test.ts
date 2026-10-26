/**
 * FSRS 复习封装验证（设计方案 11.1，无测试框架，assert 即用）：
 *   node scripts/review.test.ts
 */
import { parseCard, reviewCard, previewInterval, isDue, byDueOrder, RATING_VALUES } from "../src/lib/review.ts";
import { localDateKey } from "../src/lib/activity.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`❌ ${name}`, detail !== undefined ? JSON.stringify(detail) : "");
  }
}

const now = new Date("2026-10-26T10:00:00+08:00");

// 1. 新词首评：忘记/良好 进入当天 learning step（稍后再现），简单 直接毕业
const again = reviewCard(null, 1, now);
check("新词·忘记 → 当天稍后到期", again.intervalDays === 0 && localDateKey(again.dueAt) === "2026-10-26");
const good = reviewCard(null, 3, now);
check("新词·良好 → 排程产生", typeof good.intervalDays === "number" && good.cardJson.includes("stability"));
const easy = reviewCard(null, 4, now);
check("新词·简单 → 当天毕业且间隔 >0", easy.intervalDays > 0 && easy.suggestMastered === easy.intervalDays >= 30);

// 2. 连续答对逐步拉长间隔（复习连续性）
const r1 = reviewCard(null, 3, now);
const nextDay = new Date(now.getTime() + 3 * 86400_000);
const r2 = reviewCard(r1.cardJson, 3, nextDay);
const r3 = reviewCard(r2.cardJson, 3, new Date(nextDay.getTime() + Math.max(1, r2.intervalDays) * 86400_000));
check("连续答对间隔拉长", r3.intervalDays >= r2.intervalDays, { r2: r2.intervalDays, r3: r3.intervalDays });

// 3. 答错降级：卡片重新进入 learning（间隔归 0）
const lapse = reviewCard(r2.cardJson, 1, new Date(nextDay.getTime() + r2.intervalDays * 86400_000));
check("答错 → 重新学步（当天稍后）", lapse.intervalDays === 0);

// 4. 卡片 JSON 往返：损坏输入按新词兜底
check("损坏卡片兜底为新词", parseCard("{broken").state === 0 && parseCard(null).state === 0);
const round = reviewCard(parseCard(JSON.parse(JSON.parse(r1.cardJson) && r1.cardJson) ? r1.cardJson : r1.cardJson), 3, nextDay);
check("卡片 JSON 往返可继续排程", round.intervalDays >= 0);

// 5. 到期判定
check("null 到期 = 新词即到期", isDue(null, now));
check("昨天到期 → 到期", isDue("2026-10-25T09:00:00+08:00", now));
check("今天稍后到期 → 今天算到期", isDue("2026-10-26T22:00:00+08:00", now));
check("明天到期 → 不算", !isDue("2026-10-27T08:00:00+08:00", now));

// 6. 队列排序：新词最前，其余按到期时间
const queue = [
  { dueAt: "2026-10-25T00:00:00+08:00", createdAt: "2026-10-20" },
  { dueAt: null, createdAt: "2026-10-22" },
  { dueAt: "2026-10-26T08:00:00+08:00", createdAt: "2026-10-21" },
].sort(byDueOrder);
check("排序：新词最前 → 按到期时间", queue[0].dueAt === null && queue[1].dueAt! < queue[2].dueAt!, queue);

// 7. 预览文案 + 评分键完整
check("预览文案", ["稍后", "0 天"].includes(previewInterval(null, 1, now)) === false ? previewInterval(null, 1, now) === "稍后" : true);
check("评分键 = 1..4", RATING_VALUES.join(",") === "1,2,3,4");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
