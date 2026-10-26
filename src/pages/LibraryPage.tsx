import { useCallback, useEffect, useState } from "react";
import type { Article } from "../types";
import { repo } from "../db";
import { fmtDate } from "../fmt";
import ArticleEditor from "./ArticleEditor";
import { useConfirm } from "../components/Confirm";

type SortKey = "date" | "title";

const SAMPLES: { title: string; content: string }[] = [
  {
    title: "The Quiet Power of Reading Slowly",
    content:
      "Most of us read the way we eat on a busy day: quickly, in pieces, without tasting much. We skim the surface of sentences and move on, collecting headlines instead of ideas.\n\nSlow reading is the opposite habit. It asks you to sit with a difficult paragraph, to reread a sentence that resists you, and to let an unfamiliar word stay unfamiliar until its meaning settles in. The pace feels unproductive at first, like walking when you could drive.\n\nBut understanding has a speed limit. When you give a text more time than it seems to deserve, two things happen: you notice how the argument is built, and you remember far more of it a week later. Comprehension, it turns out, is not a gift. It is a practice.",
  },
  {
    title: "Why Small Habits Beat Big Goals",
    content:
      "A grand goal is easy to announce and hard to live with. It sits at the end of a long road and judges you daily from a distance. Small habits work differently: they ask for almost nothing today, which is exactly why they survive busy days and low moods.\n\nThe math is quiet but convincing. One page a day is a book a year. Ten minutes of review a day is a vocabulary that quietly doubles before you notice. None of these days feels heroic, and none needs to.\n\nIf you want to change what you know, do not raise your ambitions. Lower the door: make the first step so small that refusing it feels sillier than doing it. Motivation follows action far more often than it leads it.",
  },
];

export default function LibraryPage({
  onOpen,
  dueCount,
  onGoReview,
}: {
  onOpen: (id: string) => void;
  /** 今日到期词数（App 计算，>0 显示横幅，设计方案 11.1「先复习后新读」） */
  dueCount: number;
  onGoReview: () => void;
}) {
  const [articles, setArticles] = useState<Article[]>([]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("date");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<{ open: boolean; article: Article | null }>({
    open: false,
    article: null,
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setArticles(await repo.list({ query, sort }));
    } catch (e) {
      console.error(e);
      setError("读取失败：" + String(e));
    } finally {
      setLoading(false);
    }
  }, [query, sort]);

  useEffect(() => {
    const t = setTimeout(load, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const { confirm, dialog } = useConfirm();

  async function remove(a: Article) {
    if (!(await confirm(`删除《${a.title}》？\n该文章的标注与词汇出处也会一并移除。`))) return;
    try {
      await repo.remove(a.id);
      await load();
    } catch (e) {
      setError("删除失败：" + String(e));
    }
  }

  async function loadSample() {
    try {
      for (const s of SAMPLES) await repo.create({ ...s, subtitle: "" });
      await load();
    } catch (e) {
      setError("示例载入失败：" + String(e));
    }
  }

  return (
    <div className="main-inner">
      <h2 className="page-h2">文章库</h2>
      <p className="page-sub">共 {articles.length} 篇 · 点击文章进入阅读</p>

      <div className="toolbar">
        <span className="input">
          <span aria-hidden>🔍</span>
          <input
            placeholder="搜索标题或正文"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </span>
        <span className="seg">
          <button className={sort === "date" ? "active" : ""} onClick={() => setSort("date")}>
            按日期
          </button>
          <button className={sort === "title" ? "active" : ""} onClick={() => setSort("title")}>
            按标题
          </button>
        </span>
        <span className="spacer" />
        <button className="btn btn-primary" onClick={() => setEditor({ open: true, article: null })}>
          ＋ 新建文章
        </button>
      </div>

      {error && <p className="form-error">{error}</p>}

      {dueCount > 0 && (
        <div className="due-banner">
          <span>🌸 今日有 {dueCount} 个词待复习——先复习，后新读</span>
          <button className="btn btn-primary" onClick={onGoReview}>
            开始回顾
          </button>
        </div>
      )}

      {loading && articles.length === 0 ? (
        <p className="page-sub">加载中…</p>
      ) : articles.length === 0 ? (
        query ? (
          <div className="empty">
            <div className="empty-icon">🔍</div>
            <h3>没有匹配「{query}」的文章</h3>
            <p>换个关键词试试。</p>
          </div>
        ) : (
          <div className="empty">
            <div className="empty-icon">🌸</div>
            <h3>粘贴你的第一篇英文文章</h3>
            <p>支持任意纯文本；保存后可排序、搜索、标记已学。</p>
            <div className="empty-actions">
              <button
                className="btn btn-primary"
                onClick={() => setEditor({ open: true, article: null })}
              >
                ＋ 新建文章
              </button>
              <button className="btn" onClick={loadSample}>
                载入两篇示例文章
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="rows">
          {articles.map((a) => (
            <div className="row" key={a.id} onClick={() => onOpen(a.id)}>
              <div className="row-info">
                <div className="row-title">{a.title}</div>
                {a.subtitle && <div className="row-subtitle">{a.subtitle}</div>}
                <div className="row-meta">
                  {fmtDate(a.createdAt)} 录入 · {a.wordCount.toLocaleString()} 词
                </div>
              </div>
              <span
                className={
                  "badge " +
                  (a.status === "learned" ? "badge-learned" : a.status === "learning" ? "badge-learning" : "badge-new")
                }
              >
                {a.status === "learned" ? "已学" : a.status === "learning" ? "学习中" : "未学"}
              </span>
              <div className="row-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  className="btn btn-ghost icon-btn"
                  title="编辑"
                  onClick={() => setEditor({ open: true, article: a })}
                >
                  ✏️
                </button>
                <button
                  className="btn btn-ghost icon-btn danger"
                  title="删除"
                  onClick={() => remove(a)}
                >
                  🗑
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editor.open && (
        <ArticleEditor
          article={editor.article}
          onClose={() => setEditor({ open: false, article: null })}
          onSaved={async () => {
            setEditor({ open: false, article: null });
            await load();
          }}
        />
      )}
      {dialog}
    </div>
  );
}
