import { useEffect, useMemo, useState } from "react";
import type { ActivityDay, VocabularyItem } from "../db/repo";
import type { Article } from "../types";
import { repo } from "../db";
import { buildActivityMap, computeStreak, todayKey, totalLearningDays } from "../lib/activity";
import { isDue } from "../lib/review";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export default function StatsPage() {
  const [articles, setArticles] = useState<Article[]>([]);
  const [vocab, setVocab] = useState<VocabularyItem[]>([]);
  const [days, setDays] = useState<ActivityDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [a, v, d] = await Promise.all([
          repo.list({ query: "", sort: "date" }),
          repo.listVocab(),
          repo.listActivity(),
        ]);
        setArticles(a);
        setVocab(v);
        setDays(d);
      } catch (e) {
        console.error(e);
        setError("读取失败：" + String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const activityMap = useMemo(() => buildActivityMap(days), [days]);
  const streak = computeStreak(activityMap);
  const notesTotal = days.reduce((sum, d) => sum + d.notes, 0);
  const learnedCount = articles.filter((a) => a.status === "learned").length;
  const learningCount = articles.filter((a) => a.status === "learning").length;
  const favVocab = vocab.filter((v) => v.favorite && v.status !== "ignored");
  const masteredCount = vocab.filter((v) => v.status === "mastered").length;
  const now = new Date();
  const monthPrefix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const monthNewArticles = articles.filter((a) => a.createdAt.startsWith(monthPrefix)).length;
  const totalDays = totalLearningDays(activityMap);
  // v1.4：累计阅读词数（LingQ 式成长口径，设计方案 11.8）= 已学/学习中文章词数之和
  const totalWordsRead = articles
    .filter((a) => a.status !== "new")
    .reduce((sum, a) => sum + a.wordCount, 0);
  const dueCount = favVocab.filter((v) => v.status === "learning" && isDue(v.dueAt)).length;

  // 词汇状态分布（设计方案 4.6：以词汇成长为主口径）
  const dist = useMemo(() => {
    const learning = favVocab.filter((v) => v.status === "learning").length;
    const unfaved = vocab.filter((v) => !v.favorite).length;
    const total = learning + masteredCount + unfaved;
    return { learning, mastered: masteredCount, unfaved, total };
  }, [favVocab, vocab, masteredCount]);

  // 近 30 天活动（每天笔记数，设计方案 4.6）
  const chart = useMemo(() => {
    const bars: { date: string; label: string; count: number }[] = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const pad = pad2;
      const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      bars.push({
        date: key,
        label: `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        count: activityMap.get(key)?.notes ?? 0,
      });
    }
    return bars;
  }, [activityMap]);
  const chartMax = Math.max(1, ...chart.map((b) => b.count));

  const isEmpty = !loading && articles.length === 0 && vocab.length === 0 && notesTotal === 0;

  return (
    <div className="main-inner">
      <h2 className="page-h2">统计</h2>
      <p className="page-sub">所有数字实时计算 · 词汇成长为主口径（设计方案 4.6）</p>
      {error && <p className="form-error">{error}</p>}

      {isEmpty ? (
        <div className="empty">
          <div className="empty-icon">📊</div>
          <h3>数据会随使用逐渐积累</h3>
          <p>文章、笔记与词汇的统计会出现在这里；先去读一篇文章吧。</p>
          <div className="stat-skeleton" aria-hidden>
            <span /><span /><span /><span />
          </div>
        </div>
      ) : (
        <>
          <div className="stat-cards">
            <div className="stat-card">
              <span className="stat-num">{learnedCount}</span>
              <span className="stat-label">已学文章</span>
            </div>
            <div className="stat-card">
              <span className="stat-num">
                {favVocab.length}
                {masteredCount > 0 && <span className="stat-sub">含已掌握 {masteredCount}</span>}
              </span>
              <span className="stat-label">收藏词汇</span>
            </div>
            <div className="stat-card">
              <span className="stat-num">{notesTotal}</span>
              <span className="stat-label">笔记总数</span>
            </div>
            <div className="stat-card">
              <span className="stat-num">🔥 {streak}</span>
              <span className="stat-label">连续打卡天数</span>
            </div>
          </div>

          <section className="stat-section">
            <h3 className="stat-h3">词汇状态分布</h3>
            {dist.total === 0 ? (
              <p className="stat-muted">还没有可展示的词汇。</p>
            ) : (
              <>
                {dueCount > 0 && (
                  <p className="stat-due">
                    📌 今日待复习 <b>{dueCount}</b> 词（侧栏「复习」进入每日回顾）
                  </p>
                )}
                <div className="dist-bar" role="img" aria-label={`复习中 ${dist.learning}，已掌握 ${dist.mastered}，已取消收藏 ${dist.unfaved}`}>
                  <span className="dist-seg dist-learning" style={{ width: `${(dist.learning / dist.total) * 100}%` }} />
                  <span className="dist-seg dist-mastered" style={{ width: `${(dist.mastered / dist.total) * 100}%` }} />
                  <span className="dist-seg dist-unfaved" style={{ width: `${(dist.unfaved / dist.total) * 100}%` }} />
                </div>
                <div className="dist-legend">
                  <span><i className="dist-dot dist-learning" />复习中 {dist.learning}</span>
                  <span><i className="dist-dot dist-mastered" />已掌握 {dist.mastered}</span>
                  <span><i className="dist-dot dist-unfaved" />已取消收藏 {dist.unfaved}</span>
                </div>
              </>
            )}
          </section>

          <section className="stat-section">
            <h3 className="stat-h3">概况</h3>
            <div className="stat-minor">
              <span>文章总数 <b>{articles.length}</b></span>
              <span>学习中篇数 <b>{learningCount}</b></span>
              <span>累计阅读词数 <b>{totalWordsRead.toLocaleString()}</b></span>
              <span>本月新增文章 <b>{monthNewArticles}</b></span>
              <span>累计学习天数 <b>{totalDays}</b></span>
            </div>
          </section>

          <section className="stat-section">
            <h3 className="stat-h3">近 30 天笔记活动</h3>
            <svg className="chart" viewBox="0 0 620 150" preserveAspectRatio="none" aria-hidden>
              {chart.map((b, i) => {
                const w = 620 / 30;
                const h = (b.count / chartMax) * 110;
                const isToday = b.date === todayKey();
                return (
                  <g key={b.date}>
                    <rect
                      x={i * w + w * 0.18}
                      y={120 - h}
                      width={w * 0.64}
                      height={Math.max(b.count > 0 ? 3 : 0, h)}
                      rx="2.5"
                      className={"chart-bar" + (isToday ? " chart-today" : "")}
                    />
                    {i % 5 === 0 && (
                      <text x={i * w + w / 2} y={140} textAnchor="middle" className="chart-label">
                        {b.label}
                      </text>
                    )}
                  </g>
                );
              })}
              <line x1="0" y1="120.5" x2="620" y2="120.5" className="chart-axis" />
            </svg>
            <p className="stat-muted">每天新增笔记/高亮条数 · 最多 {chartMax} 条/天</p>
          </section>
        </>
      )}
    </div>
  );
}
