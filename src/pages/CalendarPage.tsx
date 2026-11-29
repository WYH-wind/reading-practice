import PageHeader from "../components/PageHeader";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActivityDay } from "../db/repo";
import { repo } from "../db";
import { useLeaveGuard } from "../components/useLeaveGuard";
import { useConfirm } from "../components/Confirm";
import CalendarDatePicker from "../components/CalendarDatePicker";
import {
  ENTRIES_KEY,
  dayDifference,
  loadCalendarEntries,
} from "../lib/calendar";
import type { CalendarEntry } from "../lib/calendar";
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

function countdownLabel(date: string, today: string): string {
  const difference = dayDifference(date, today);
  return difference > 0
    ? `还有 ${difference} 天`
    : difference === 0
      ? "就是今天"
      : `已过 ${-difference} 天`;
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
  const [entries, setEntries] = useState<CalendarEntry[]>([]);
  const [entryText, setEntryText] = useState("");
  const [isCountdown, setIsCountdown] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [storageError, setStorageError] = useState("");
  const [storageReady, setStorageReady] = useState(false);

  useEffect(() => {
    try {
      setEntries(loadCalendarEntries());
      setStorageReady(true);
    } catch {
      setStorageError(
        "读取日历记录失败，原有数据未修改。请先在设置中导出完整备份，或从保护点恢复；在问题解决前无法修改日历。",
      );
    }
  }, []);

  function saveEntries(next: CalendarEntry[]): boolean {
    try {
      localStorage.setItem(ENTRIES_KEY, JSON.stringify(next));
      setEntries(next);
      setStorageError("");
      return true;
    } catch {
      setStorageError("保存失败，请检查本地存储空间。输入内容仍保留在页面中。");
      return false;
    }
  }

  const original = editingId
    ? entries.find((entry) => entry.id === editingId)
    : undefined;
  const dirty =
    entryText !== (original?.text ?? "") ||
    isCountdown !== (original?.countdown ?? false);
  const acting = useRef(false);
  function clearForm() {
    setEntryText("");
    setIsCountdown(false);
    setEditingId(null);
  }
  async function saveEntry(): Promise<boolean> {
    const text = entryText.trim();
    if (!text || !storageReady) {
      setStorageError(
        !storageReady
          ? "日历数据未能读取，无法保存。"
          : "请填写记录内容后保存。",
      );
      return false;
    }
    const item = {
      id: editingId ?? crypto.randomUUID(),
      text,
      date: selectedDate,
      countdown: isCountdown,
    };
    const next = editingId
      ? entries.map((entry) => (entry.id === editingId ? item : entry))
      : [...entries, item];
    if (!saveEntries(next)) return false;
    clearForm();
    return true;
  }
  const leave = useLeaveGuard(dirty, saveEntry, clearForm);
  const deletion = useConfirm();
  async function guarded(action: () => void) {
    if (acting.current) return;
    acting.current = true;
    try {
      if (await leave.check()) action();
    } finally {
      acting.current = false;
    }
  }
  function submitEntry(e: React.FormEvent) {
    e.preventDefault();
    void saveEntry();
  }
  async function selectDate(date: string): Promise<boolean> {
    if (date === selectedDate) return true;
    if (acting.current) return false;
    acting.current = true;
    try {
      if (!(await leave.check())) return false;
      setSelectedDate(date);
      clearForm();
      return true;
    } finally {
      acting.current = false;
    }
  }
  async function jumpToDate(date: string): Promise<boolean> {
    if (!date || !(await selectDate(date))) return false;
    const [year, month] = date.split("-").map(Number);
    setView({ year, month: month - 1 });
    return true;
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
      {leave.dialog}
      {deletion.dialog}
      <PageHeader
        title="学习日历"
        subtitle={
          loading ? (
            "加载中…"
          ) : (
            <>
              <span className="streak-badge">🔥 连续 {streak} 天</span>
              <span className="cal-sub-sep">·</span>
              本月新增 {monthArticleTotal} 篇
            </>
          )
        }
      />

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
              <span className="cal-month">
                {monthLabel}{" "}
                <span
                  className="cal-legend-trigger"
                  tabIndex={0}
                  aria-label="日历图例"
                >
                  ⓘ
                  <span className="cal-legend-popover" role="tooltip">
                    红点表示有记录；花瓣数表示当天学习活动次数，最多显示五瓣。
                  </span>
                </span>
              </span>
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
                      (entries.some((entry) => entry.date === dateKey)
                        ? "，有记录"
                        : "")
                    }
                    aria-pressed={selectedDate === dateKey}
                    onClick={() => void selectDate(dateKey)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void selectDate(dateKey);
                      }
                    }}
                    onFocus={(e) => showTip(e, dateKey, day)}
                    onBlur={() => setTip(null)}
                    className={"cal-cell" + (isToday ? " cal-today" : "")}
                    onMouseEnter={(e) => showTip(e, dateKey, day)}
                    onMouseLeave={() => setTip(null)}
                  >
                    <span className="cal-day">{day}</span>
                    {entries.some((entry) => entry.date === dateKey) && (
                      <span className="cal-diary-dot" title="有记录" />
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
          <details
            className="cal-stat-card cal-diary"
            open={dirty || undefined}
          >
            <summary>文字记录与倒计时</summary>
            <h3>
              随手记 · {selectedDate}
              {selectedDate === today ? "（今天）" : ""}
            </h3>
            <div className="cal-date-filter">
              <span className="cal-field-label">筛选记录日期</span>
              <CalendarDatePicker
                value={selectedDate}
                today={today}
                onSelect={jumpToDate}
              />
            </div>
            <form onSubmit={submitEntry} className="cal-entry-form">
              <label className="cal-field-label" htmlFor="calendar-entry">
                {editingId ? "编辑记录" : "添加记录"}
              </label>
              <textarea
                id="calendar-entry"
                value={entryText}
                onChange={(e) => setEntryText(e.target.value)}
                placeholder="记下想法，或为重要的日子添加倒计时…"
                rows={3}
                required
              />
              <label className="cal-countdown-check">
                <input
                  type="checkbox"
                  checked={isCountdown}
                  onChange={(e) => setIsCountdown(e.target.checked)}
                />{" "}
                显示倒计时
              </label>
              <div>
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={!storageReady}
                >
                  {editingId ? "保存修改" : "添加到这一天"}
                </button>
                {editingId && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void guarded(clearForm)}
                  >
                    取消
                  </button>
                )}
              </div>
            </form>
            <div className="cal-entry-list">
              {entries.filter((entry) => entry.date === selectedDate).length ===
                0 && <p>这一天还没有记录。</p>}
              {entries
                .filter((entry) => entry.date === selectedDate)
                .map((entry) => (
                  <div className="cal-countdown-item" key={entry.id}>
                    <div className="cal-entry-text">{entry.text}</div>
                    {entry.countdown && (
                      <span className="cal-countdown-days">
                        {countdownLabel(entry.date, today)}
                      </span>
                    )}
                    <div className="cal-countdown-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          if (editingId === entry.id) return;
                          void guarded(() => {
                            setEditingId(entry.id);
                            setEntryText(entry.text);
                            setIsCountdown(entry.countdown);
                          });
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          void (async () => {
                            if (acting.current) return;
                            acting.current = true;
                            try {
                              if (
                                editingId === entry.id &&
                                !(await leave.check())
                              )
                                return;
                              if (!(await deletion.confirm("删除这条记录？")))
                                return;
                              if (
                                saveEntries(
                                  entries.filter(
                                    (item) => item.id !== entry.id,
                                  ),
                                ) &&
                                editingId === entry.id
                              )
                                clearForm();
                            } finally {
                              acting.current = false;
                            }
                          })();
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
            </div>
            {entries.some(
              (entry) => entry.countdown && entry.date !== selectedDate,
            ) && (
              <div className="cal-other-countdowns">
                <h4>其他倒计时 · 快速跳转</h4>
                {[...entries]
                  .filter(
                    (entry) => entry.countdown && entry.date !== selectedDate,
                  )
                  .sort((a, b) => a.date.localeCompare(b.date))
                  .map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className="cal-countdown-link"
                      onClick={() => {
                        jumpToDate(entry.date);
                      }}
                    >
                      <span>{entry.text}</span>
                      <span>
                        {countdownLabel(entry.date, today)} · {entry.date}
                      </span>
                    </button>
                  ))}
              </div>
            )}
          </details>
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
            <span className="cal-stat-num">🔥 {streak} 天</span>
            <span className="cal-stat-label">
              连续学习 · 本月学习 {monthLearnDays} 天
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
