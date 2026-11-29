import PageHeader from "../components/PageHeader";
import { useCallback, useEffect, useState } from "react";
import { BookOpen, BookMarked, CheckCheck, Repeat2 } from "lucide-react";
import { repo } from "../db";
import type { Article } from "../types";
import type { ActivityDay, VocabularyItem } from "../db/repo";
import {
  buildActivityMap,
  computeStreak,
  localDateKey,
  totalLearningDays,
} from "../lib/activity";
export default function StatsPage({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const [articles, setArticles] = useState<Article[]>([]),
    [vocab, setVocab] = useState<VocabularyItem[]>([]),
    [days, setDays] = useState<ActivityDay[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      const [a, v, d] = await Promise.all([
        repo.list({ query: "", sort: "date" }),
        repo.listVocab({ sources: false }),
        repo.listActivity(),
      ]);
      setArticles(a);
      setVocab(v);
      setDays(d);
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener("rp-data", load);
    return () => window.removeEventListener("rp-data", load);
  }, [load]);
  const map = buildActivityMap(days),
    now = new Date(),
    today = localDateKey(now.toISOString()),
    month = today.slice(0, 7),
    streak = computeStreak(map),
    completed = articles.filter((a) => a.status === "learned");
  const learning = vocab.filter(
      (v) => v.status === "learning" && v.reviewEnabled !== false,
    ).length,
    mastered = vocab.filter((v) => v.status === "mastered").length,
    paused = vocab.length - learning - mastered;
  const bars = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 29 + i,
      ),
      date = localDateKey(d.toISOString()),
      act = map.get(date);
    return {
      date,
      reading: act?.reading ?? 0,
      notes: act?.notes ?? 0,
      reviews: act?.reviews ?? 0,
    };
  });
  const max = Math.max(1, ...bars.map((b) => b.reading + b.notes + b.reviews));
  const reviews = days.reduce((n, d) => n + d.reviews, 0),
    notes = days.reduce((n, d) => n + d.notes, 0);
  return (
    <div className={embedded ? "embedded-stats" : "main-inner"}>
      <PageHeader
        level={embedded ? "h2" : "h1"}
        title="学习统计"
        subtitle="区分已积累的学习记录与当前资料，不把收集文章当成读完文章。"
      />
      {error && (
        <p className="inline-feedback error" role="alert">
          {error}
          <button className="btn" onClick={() => void load()}>
            重试
          </button>
        </p>
      )}
      {loading ? (
        <p role="status">正在整理记录…</p>
      ) : (
        <>
          <div className="stat-cards">
            {[
              [BookOpen, articles.length, "当前文章"],
              [CheckCheck, completed.length, "已完成文章"],
              [BookMarked, vocab.length, "当前词汇"],
              [Repeat2, reviews, "累计评分次数"],
            ].map(([Icon, value, label]) => {
              const I = Icon as typeof BookOpen;
              return (
                <div className="stat-card" key={String(label)}>
                  <I size={19} />
                  <span className="stat-num">{String(value)}</span>
                  <span className="stat-label">{String(label)}</span>
                </div>
              );
            })}
          </div>
          <div className="stats-two">
            <section className="surface-card">
              <h2>保持阅读的节奏</h2>
              <div className="habit-numbers">
                <span>
                  <b>{streak}</b> 连续学习天数
                </span>
                <span>
                  <b>{totalLearningDays(map)}</b> 累计学习天数
                </span>
              </div>
              <p className="muted">
                阅读、标注、完成文章或复习均算学习。今天还没开始时，连续天数从昨天计算。
              </p>
            </section>
            <section className="surface-card">
              <h2>词汇排程</h2>
              {vocab.length ? (
                <>
                  <div
                    className="dist-bar"
                    role="img"
                    aria-label={`学习中${learning}，已掌握${mastered}，其他暂停${paused}`}
                  >
                    <span
                      className="dist-seg dist-learning"
                      style={{ width: (learning / vocab.length) * 100 + "%" }}
                    />
                    <span
                      className="dist-seg dist-mastered"
                      style={{ width: (mastered / vocab.length) * 100 + "%" }}
                    />
                    <span
                      className="dist-seg dist-unfaved"
                      style={{ width: (paused / vocab.length) * 100 + "%" }}
                    />
                  </div>
                  <p className="muted">
                    学习中 {learning} · 已掌握 {mastered} · 其他暂停 {paused}
                  </p>
                </>
              ) : (
                <p className="muted">收录词汇后会显示分布。</p>
              )}
            </section>
          </div>
          <section className="surface-card stat-section">
            <h2>近 30 天的学习活动</h2>
            <svg
              className="chart"
              viewBox="0 0 620 160"
              role="img"
              aria-label="每日阅读会话、标注与复习次数，下方提供数据表"
            >
              {bars.map((b, i) => {
                const h = ((b.reading + b.notes + b.reviews) / max) * 110,
                  w = 620 / 30;
                return (
                  <g key={b.date}>
                    <rect
                      x={i * w + w * 0.2}
                      y={120 - h}
                      width={w * 0.6}
                      height={h}
                      rx="3"
                      className={
                        "chart-bar" + (b.date === today ? " chart-today" : "")
                      }
                    />
                    {i % 5 === 0 && (
                      <text
                        x={i * w + w / 2}
                        y="145"
                        textAnchor="middle"
                        className="chart-label"
                      >
                        {b.date.slice(5)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            <details className="activity-table">
              <summary>查看每日明细</summary>
              <table>
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>阅读</th>
                    <th>标注</th>
                    <th>复习评分</th>
                  </tr>
                </thead>
                <tbody>
                  {bars
                    .slice()
                    .reverse()
                    .map((b) => (
                      <tr key={b.date}>
                        <td>{b.date}</td>
                        <td>{b.reading}</td>
                        <td>{b.notes}</td>
                        <td>{b.reviews}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </details>
          </section>
          <section className="surface-card">
            <h2>资料与记录</h2>
            <div className="stat-minor">
              <span>
                本月收藏文章{" "}
                <b>
                  {
                    articles.filter((a) =>
                      localDateKey(a.createdAt).startsWith(month),
                    ).length
                  }
                </b>
              </span>
              <span>
                已完成文章词数{" "}
                <b>
                  {completed
                    .reduce((n, a) => n + a.wordCount, 0)
                    .toLocaleString()}
                </b>
              </span>
              <span>
                累计标注 <b>{notes}</b>
              </span>
              <span>
                收藏词汇 <b>{vocab.filter((v) => v.favorite).length}</b>
              </span>
            </div>
            <p className="muted">
              历史活动不会因删除资料消失。升级前仅保留过最后一次复习时间的旧资料，无法还原更早的评分记录。
            </p>
          </section>
        </>
      )}
    </div>
  );
}
