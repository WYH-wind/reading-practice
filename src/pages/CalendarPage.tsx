import { useEffect, useMemo, useState } from "react";
import type { ActivityDay } from "../db/repo";
import { repo } from "../db";
import {
  COUNTDOWNS_KEY,
  DIARY_PREFIX,
  dayDifference,
  loadCountdowns,
} from "../lib/calendar";
import type { Countdown } from "../lib/calendar";
import {
  buildActivityMap,
  computeStreak,
  isLearningDay,
  todayKey,
} from "../lib/activity";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 五瓣小花（设计方案 4.5）：花瓣数 = 当天学习活动次数（≤5），今天更亮 */
function Flower({
  petals,
  today,
  delay,
}: {
  petals: number;
  today: boolean;
  delay: number;
}) {
  const groups = [];
  for (let i = 0; i < petals; i++) {
    groups.push(
      <g key={i} transform={`rotate(${i * 72})`}>
        <ellipse
          className="petal"
          cx="0"
          cy="-13"
          rx="7"
          ry="13"
          style={{ animationDelay: `${delay + i * 45}ms` }}
        />
      </g>,
    );
  }
  return (
    <svg
      className={"flower" + (today ? " flower-today" : "")}
      viewBox="-30 -30 60 60"
      width="38"
      height="38"
      aria-hidden
    >
      {groups}
      <circle
        className="flower-core"
        r="6.5"
        style={{ animationDelay: `${delay + petals * 45}ms` }}
      />
    </svg>
  );
}

interface Tip {
  x: number;
  y: number;
  text: string;
}

export default function CalendarPage() {
  const [days, setDays] = useState<ActivityDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const now = new Date();
  const [view, setView] = useState({
    year: now.getFullYear(),
    month: now.getMonth(),
  });
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [tip, setTip] = useState<Tip | null>(null);
  const [diaries, setDiaries] = useState<Record<string, string>>(() => {
    const entries: Record<string, string> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(DIARY_PREFIX))
          entries[key.slice(DIARY_PREFIX.length)] =
            localStorage.getItem(key) ?? "";
      }
    } catch {
      /* The save action reports storage failures. */
    }
    return entries;
  });
  const [countdowns, setCountdowns] = useState<Countdown[]>(loadCountdowns);
  const [countdownTitle, setCountdownTitle] = useState("");
  const [countdownDate, setCountdownDate] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [storageError, setStorageError] = useState("");

  function updateDiary(value: string) {
    setDiaries((old) => ({ ...old, [selectedDate]: value }));
    try {
      if (value) localStorage.setItem(DIARY_PREFIX + selectedDate, value);
      else localStorage.removeItem(DIARY_PREFIX + selectedDate);
      setStorageError("");
    } catch {
      setStorageError("日记保存失败，请检查本地存储空间。当前内容仍在页面中。");
    }
  }

  function saveCountdowns(next: Countdown[]): boolean {
    try {
      localStorage.setItem(COUNTDOWNS_KEY, JSON.stringify(next));
      setCountdowns(next);
      setStorageError("");
      return true;
    } catch {
      setStorageError("倒计时保存失败，请检查本地存储空间。");
      return false;
    }
  }

  function submitCountdown(e: React.FormEvent) {
    e.preventDefault();
    const title = countdownTitle.trim();
    if (!title || !countdownDate) return;
    const item = {
      id: editingId ?? crypto.randomUUID(),
      title,
      date: countdownDate,
    };
    const next = editingId
      ? countdowns.map((c) => (c.id === editingId ? item : c))
      : [...countdowns, item];
    if (saveCountdowns(next)) {
      setCountdownTitle("");
      setCountdownDate("");
      setEditingId(null);
    }
  }

  useEffect(() => {
    (async () => {
      try {
        setDays(await repo.listActivity());
      } catch (e) {
        console.error(e);
        setError("读取失败：" + String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const activityMap = useMemo(() => buildActivityMap(days), [days]);
  const streak = useMemo(() => computeStreak(activityMap), [activityMap]);
  const today = todayKey();

  const cells = useMemo(() => {
    const first = new Date(view.year, view.month, 1);
    const lead = (first.getDay() + 6) % 7; // 周一为第一列
    const count = new Date(view.year, view.month + 1, 0).getDate();
    const list: { day: number; dateKey: string }[] = [];
    for (let d = 1; d <= count; d++) {
      list.push({
        day: d,
        dateKey: `${view.year}-${pad2(view.month + 1)}-${pad2(d)}`,
      });
    }
    // 固定 6 行 42 格：无论月份大小，日历卡片尺寸一致
    const trailing = 42 - lead - count;
    return { lead, list, trailing };
  }, [view]);

  const monthLabel = `${view.year} 年 ${view.month + 1} 月`;
  const monthPrefix = `${view.year}-${pad2(view.month + 1)}`;
  const monthArticleTotal = days
    .filter((d) => d.date.startsWith(monthPrefix))
    .reduce((sum, d) => sum + d.articles, 0);
  const monthLearnDays = days.filter(
    (d) => d.date.startsWith(monthPrefix) && isLearningDay(d),
  ).length;
  const monthNotes = days
    .filter((d) => d.date.startsWith(monthPrefix))
    .reduce((sum, d) => sum + d.notes, 0);

  function shiftMonth(delta: number) {
    setView(({ year, month }) => {
      const next = new Date(year, month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  function showTip(
    e: { currentTarget: HTMLElement },
    dateKey: string,
    day: number,
  ) {
    const acts = activityMap.get(dateKey);
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const text = acts
      ? `${monthLabel} ${day} 日 · 新增 ${acts.articles} 篇 · 标记已学 ${acts.learned} 篇 · 新增笔记 ${acts.notes} 条 · 阅读 ${acts.reading ?? 0} 次` +
        (acts.reviews > 0 ? ` · 复习 ${acts.reviews} 词` : "")
      : `${monthLabel} ${day} 日 · 无学习记录`;
    setTip({ x: rect.left + rect.width / 2, y: rect.bottom + 6, text });
  }

  let bloomIndex = 0; // 切月时花朵依次绽放（错峰 80ms）

  return (
    <div className="main-inner">
      <h1 className="page-h2">学习日历</h1>
      <p className="page-sub">
        {loading ? (
          "加载中…"
        ) : (
          <>
            <span className="streak-badge">🔥 连续 {streak} 天</span>
            <span className="cal-sub-sep">·</span>
            本月新增 {monthArticleTotal} 篇
          </>
        )}
      </p>

      {error && <p className="form-error">{error}</p>}
      {storageError && (
        <p className="form-error" role="alert">
          {storageError}
        </p>
      )}

      <div className="cal-layout">
        <div className="cal-main">
          <div className="cal-card">
            <div className="cal-head">
              <button
                className="btn btn-ghost"
                onClick={() => shiftMonth(-1)}
                aria-label="上个月"
              >
                ‹
              </button>
              <span className="cal-month">{monthLabel}</span>
              <button
                className="btn btn-ghost"
                onClick={() => shiftMonth(1)}
                aria-label="下个月"
              >
                ›
              </button>
            </div>

            <div className="cal-grid cal-weekdays">
              {WEEKDAYS.map((w) => (
                <span key={w} className="cal-weekday">
                  {w}
                </span>
              ))}
            </div>
            <div className="cal-grid">
              {Array.from({ length: cells.lead }).map((_, i) => (
                <span key={`b${i}`} className="cal-cell cal-blank" />
              ))}
              {cells.list.map(({ day, dateKey }) => {
                const acts = activityMap.get(dateKey);
                const isToday = dateKey === today;
                const count = acts
                  ? acts.notes +
                    acts.learned +
                    acts.reviews +
                    (acts.reading ?? 0)
                  : 0;
                const hasArticles = count > 0;
                const hasAny = isLearningDay(acts);
                if (hasArticles) bloomIndex++;
                return (
                  <div
                    key={dateKey}
                    role="button"
                    tabIndex={0}
                    aria-label={
                      dateKey +
                      "，学习活动 " +
                      count +
                      " 次" +
                      (diaries[dateKey]?.trim() ? "，有日记" : "")
                    }
                    aria-pressed={selectedDate === dateKey}
                    onClick={() => setSelectedDate(dateKey)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedDate(dateKey);
                      }
                    }}
                    onFocus={(e) => showTip(e, dateKey, day)}
                    onBlur={() => setTip(null)}
                    className={"cal-cell" + (isToday ? " cal-today" : "")}
                    onMouseEnter={(e) => showTip(e, dateKey, day)}
                    onMouseLeave={() => setTip(null)}
                  >
                    <span className="cal-day">{day}</span>
                    {diaries[dateKey]?.trim() && (
                      <span className="cal-diary-dot" title="有日记" />
                    )}
                    {hasArticles ? (
                      <span className="cal-flower">
                        <Flower
                          petals={Math.min(count, 5)}
                          today={isToday}
                          delay={bloomIndex * 80}
                        />
                        {count > 5 && (
                          <span className="cal-over">×{count}</span>
                        )}
                      </span>
                    ) : hasAny ? (
                      <span
                        className="cal-bud"
                        title="有学习行为（阅读 / 标注 / 完成 / 复习）"
                      />
                    ) : null}
                  </div>
                );
              })}
              {Array.from({ length: cells.trailing }).map((_, i) => (
                <span key={`t${i}`} className="cal-cell cal-blank" />
              ))}
            </div>
          </div>
        </div>

        <aside className="cal-side" aria-label="日历详情">
          <section className="cal-stat-card cal-diary">
            <h3>随手记 · {selectedDate}</h3>
            <label className="cal-field-label" htmlFor="calendar-diary">
              记录今天的想法
            </label>
            <textarea
              id="calendar-diary"
              value={diaries[selectedDate] ?? ""}
              onChange={(e) => updateDiary(e.target.value)}
              placeholder="这一刻，想记下什么？"
              rows={5}
            />
            <span className="cal-stat-label">输入后自动保存</span>
          </section>
          <section className="cal-stat-card cal-countdowns">
            <h3>倒计时</h3>
            {countdowns.length === 0 && <p>为期待的日子添加倒计时。</p>}
            {[...countdowns]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((item) => {
                const difference = dayDifference(item.date, today);
                return (
                  <div className="cal-countdown-item" key={item.id}>
                    <div>
                      <strong>{item.title}</strong>
                      <span className="cal-stat-label">{item.date}</span>
                    </div>
                    <span className="cal-countdown-days">
                      {difference > 0
                        ? `还有 ${difference} 天`
                        : difference === 0
                          ? "就是今天"
                          : `已过 ${-difference} 天`}
                    </span>
                    <div className="cal-countdown-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setEditingId(item.id);
                          setCountdownTitle(item.title);
                          setCountdownDate(item.date);
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          if (
                            window.confirm(`删除“${item.title}”倒计时？`) &&
                            saveCountdowns(
                              countdowns.filter((c) => c.id !== item.id),
                            ) &&
                            editingId === item.id
                          ) {
                            setEditingId(null);
                            setCountdownTitle("");
                            setCountdownDate("");
                          }
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            <form onSubmit={submitCountdown} className="cal-countdown-form">
              <label htmlFor="countdown-title">
                {editingId ? "编辑倒计时" : "添加倒计时"}
              </label>
              <input
                id="countdown-title"
                value={countdownTitle}
                onChange={(e) => setCountdownTitle(e.target.value)}
                placeholder="例如：考试、旅行"
                maxLength={80}
                required
              />
              <label className="cal-field-label" htmlFor="countdown-date">
                目标日期
              </label>
              <input
                id="countdown-date"
                type="date"
                value={countdownDate}
                onChange={(e) => setCountdownDate(e.target.value)}
                required
              />
              <div>
                <button className="btn btn-primary" type="submit">
                  {editingId ? "保存修改" : "添加"}
                </button>
                {editingId && (
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => {
                      setEditingId(null);
                      setCountdownTitle("");
                      setCountdownDate("");
                    }}
                  >
                    取消
                  </button>
                )}
              </div>
            </form>
          </section>
          <div className="cal-stat-card">
            <h3>{selectedDate}</h3>
            <p>
              阅读 {activityMap.get(selectedDate)?.reading ?? 0} 次 · 标注{" "}
              {activityMap.get(selectedDate)?.notes ?? 0} 条
            </p>
            <p>
              复习 {activityMap.get(selectedDate)?.reviews ?? 0} 次 · 完成{" "}
              {activityMap.get(selectedDate)?.learned ?? 0} 篇
            </p>
          </div>
          <div className="cal-stat-card">
            <span className="cal-stat-num">
              <span className="streak-emoji">🔥</span> {streak} 天
            </span>
            <span className="cal-stat-label">连续打卡</span>
          </div>
          <div className="cal-stat-card">
            <span className="cal-stat-num">{monthLearnDays} 天</span>
            <span className="cal-stat-label">
              {monthLabel.slice(-5)}有学习行为
            </span>
          </div>
          <div className="cal-stat-card">
            <span className="cal-stat-num">
              {monthArticleTotal} 篇{" "}
              <span style={{ fontWeight: 400, color: "var(--ink2)" }}>
                · {monthNotes} 条笔记
              </span>
            </span>
            <span className="cal-stat-label">本月新增</span>
          </div>
          <div className="cal-legend">
            <span className="cal-legend-title">图例</span>
            <span>
              <span className="cal-diary-dot cal-diary-dot-legend" /> 有日记
            </span>
            <span>
              <svg
                className="flower flower-legend"
                viewBox="-30 -30 60 60"
                aria-hidden
              >
                <g transform="rotate(0)">
                  <ellipse className="petal" cx="0" cy="-13" rx="7" ry="13" />
                </g>
                <g transform="rotate(72)">
                  <ellipse className="petal" cx="0" cy="-13" rx="7" ry="13" />
                </g>
                <g transform="rotate(144)">
                  <ellipse className="petal" cx="0" cy="-13" rx="7" ry="13" />
                </g>
                <g transform="rotate(216)">
                  <ellipse className="petal" cx="0" cy="-13" rx="7" ry="13" />
                </g>
                <g transform="rotate(288)">
                  <ellipse className="petal" cx="0" cy="-13" rx="7" ry="13" />
                </g>
                <circle className="flower-core" r="6.5" />
              </svg>
              花瓣数 = 当天学习活动次数
            </span>
            <span>
              <span className="cal-bud" /> 有学习行为（阅读 / 标注 / 完成 /
              复习）
            </span>
          </div>
        </aside>
      </div>

      {tip && (
        <div className="cal-tip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </div>
      )}
    </div>
  );
}
