import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VocabStatus, VocabularyItem } from "../db/repo";
import { repo } from "../db";
import { fmtDate } from "../fmt";
import { extractSentence } from "../lib/anchor";
import { blockTexts } from "../lib/html";
import { isDue, dueLabel, isStable } from "../lib/review";
import { useConfirm } from "../components/Confirm";

type Filter = "fav" | "due" | "all" | "unfaved" | "mastered";
type SortKey = "time" | "alpha";

const STATUS_BADGE: Record<VocabStatus, { cls: string; label: string }> = {
  learning: { cls: "badge-learning", label: "复习中" },
  mastered: { cls: "badge-learned", label: "已掌握" },
  ignored: { cls: "badge-new", label: "不再收录" },
};

export default function VocabularyPage({
  onOpenArticle,
  onGoLibrary,
}: {
  onOpenArticle: (articleId: string, noteId: string) => void;
  onGoLibrary: () => void;
}) {
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("fav");
  const [sort, setSort] = useState<SortKey>("time");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 例句缓存：noteId → 出处整句（文章正文懒加载，不重复存储）
  const [sentences, setSentences] = useState<Record<string, string>>({});
  const parasCache = useRef<Map<string, Promise<string[]>>>(new Map());
  const { confirm, dialog } = useConfirm();

  const load = useCallback(async () => {
    setError("");
    try {
      setItems(await repo.listVocab());
    } catch (e) {
      console.error(e);
      setError("读取失败：" + String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = items.filter((v) => {
      if (filter === "fav" && (!v.favorite || v.status === "ignored")) return false;
      if (filter === "due" && !(v.favorite && v.status === "learning" && isDue(v.dueAt))) return false;
      if (filter === "unfaved" && v.favorite) return false;
      if (filter === "mastered" && v.status !== "mastered") return false;
      if (q && !v.term.includes(q)) return false;
      return true;
    });
    rows.sort((a, b) =>
      sort === "alpha"
        ? a.term.localeCompare(b.term)
        : b.createdAt.localeCompare(a.createdAt)
    );
    return rows;
  }, [items, filter, sort, query]);

  const favCount = items.filter((v) => v.favorite && v.status !== "ignored").length;
  const masteredCount = items.filter((v) => v.status === "mastered").length;
  const dueCount = items.filter((v) => v.favorite && v.status === "learning" && isDue(v.dueAt)).length;

  // 展开条目时补算出处例句
  useEffect(() => {
    if (!expandedId) return;
    const item = items.find((v) => v.id === expandedId);
    if (!item) return;
    let alive = true;
    (async () => {
      const next: Record<string, string> = {};
      for (const s of item.sources) {
        if (sentences[s.noteId] !== undefined) continue;
        let paras = parasCache.current.get(s.articleId);
        if (!paras) {
          paras = repo
            .get(s.articleId)
            .then((a) => (a ? blockTexts(a.content) : []))
            .catch(() => []);
          parasCache.current.set(s.articleId, paras);
        }
        const list = await paras;
        next[s.noteId] =
          list[s.paragraphIndex] !== undefined
            ? extractSentence(list[s.paragraphIndex], s.startOffset, s.endOffset)
            : s.selectedText;      }
      if (alive && Object.keys(next).length > 0) setSentences((prev) => ({ ...prev, ...next }));
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedId, items]);

  async function act(fn: () => Promise<void>) {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      console.error(e);
      setError("操作失败：" + String(e));
    }
  }

  function summary(v: VocabularyItem): string {
    const withNote = v.sources.find((s) => s.noteText.trim() !== "");
    return withNote ? withNote.noteText : "";
  }

  return (
    <div className="main-inner">
      <div className="page-head">
        <h2 className="page-h2">词汇库</h2>
        <p className="page-sub">
          收藏 {favCount} 词 · 已掌握 {masteredCount}
          {dueCount > 0 && <> · 今日待复习 {dueCount}</>}
        </p>
        <span className="spacer" />
        <span className="input">
          <span aria-hidden>🔍</span>
          <input placeholder="搜索词条" value={query} onChange={(e) => setQuery(e.target.value)} />
        </span>
        <span className="seg">
          {(
            [
              ["fav", "已收藏"],
              ["due", `待复习${dueCount > 0 ? ` ${dueCount}` : ""}`],
              ["all", "全部"],
              ["unfaved", "已取消收藏"],
              ["mastered", "已掌握"],
            ] as [Filter, string][]
          ).map(([key, label]) => (
            <button key={key} className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </span>
        <span className="seg">
          <button className={sort === "time" ? "active" : ""} onClick={() => setSort("time")}>
            按时间
          </button>
          <button className={sort === "alpha" ? "active" : ""} onClick={() => setSort("alpha")}>
            字母序
          </button>
        </span>
      </div>

      {error && <p className="form-error">{error}</p>}

      {loading && items.length === 0 ? (
        <p className="page-sub">加载中…</p>
      ) : visible.length === 0 ? (
        items.length === 0 && filter === "fav" && !query ? (
          <div className="empty">
            <div className="empty-icon">🗂</div>
            <h3>标注过的词汇会自动收录到这里</h3>
            <p>阅读文章时划词写笔记或高亮，词汇就会出现在这里。</p>
            <div className="empty-actions">
              <button className="btn btn-primary" onClick={onGoLibrary}>
                去文章库挑一篇开始
              </button>
            </div>
          </div>
        ) : (
          <div className="empty">
            <div className="empty-icon">🔍</div>
            <h3>没有匹配的词汇</h3>
            <p>换个关键词或筛选条件试试。</p>
          </div>
        )
      ) : (
        <div className="rows vocab-rows">
          {visible.map((v) => {
            const badge = STATUS_BADGE[v.status];
            const expanded = expandedId === v.id;
            const sum = summary(v);
            return (
              <div className={"vocab-item" + (expanded ? " expanded" : "")} key={v.id}>
                <div
                  className="vocab-row"
                  onClick={() => setExpandedId(expanded ? null : v.id)}
                  role="button"
                  tabIndex={0}
                >
                  <div className="vocab-main">
                    <span className="vocab-term">{v.term}</span>
                    <span className={"badge " + badge.cls}>{badge.label}</span>
                    {v.favorite && v.status === "learning" && isDue(v.dueAt) && (
                      <span className="badge badge-due">到期</span>
                    )}
                    {sum ? <span className="vocab-summary">{sum}</span> : <span className="vocab-summary empty">未填写笔记</span>}
                  </div>
                  <div className="vocab-side">
                    <span className="vocab-meta">
                      {v.sources.length} 处出处 · {fmtDate(v.createdAt)} 收录
                      {v.favorite && v.status === "learning" && (
                        <> · <span className={"vocab-due" + (isDue(v.dueAt) ? " vocab-due-now" : "")}>{dueLabel(v)}</span>{isStable(v.fsrsCard) ? " 🌱" : ""}</>
                      )}
                    </span>
                    <span className={"vocab-caret" + (expanded ? " open" : "")} aria-hidden>
                      ▸
                    </span>
                  </div>
                </div>

                {expanded && (
                  <div className="vocab-detail">
                    {v.sources.length === 0 ? (
                      <p className="vocab-src empty">没有可用出处（文章或笔记已删除）。</p>
                    ) : (
                      v.sources.map((s) => (
                        <div className="vocab-src" key={s.noteId}>
                          {s.noteText.trim() !== "" && <div className="vs-note">{s.noteText}</div>}
                          <div className="vs-quote">{sentences[s.noteId] ?? s.selectedText}</div>
                          <div className="vs-meta">
                            <span>
                              {s.articleTitle} · {fmtDate(s.articleDate)}
                            </span>
                            <button
                              className="vs-jump"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenArticle(s.articleId, s.noteId);
                              }}
                            >
                              正文定位 ↗
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                    <div className="vocab-actions">
                      {v.status === "mastered" ? (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { status: "learning" }))}>
                          恢复习中
                        </button>
                      ) : v.status !== "ignored" ? (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { status: "mastered" }))}>
                          标为已掌握
                        </button>
                      ) : null}
                      {v.favorite ? (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { favorite: false }))}>
                          取消收藏
                        </button>
                      ) : (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { favorite: true }))}>
                          恢复收藏
                        </button>
                      )}
                      {v.status !== "ignored" ? (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { status: "ignored" }))}>
                          不再收录
                        </button>
                      ) : (
                        <button onClick={() => act(() => repo.updateVocab(v.id, { status: "learning" }))}>
                          恢复收录
                        </button>
                      )}
                      <button
                        className="danger"
                        onClick={async () => {
                          if (await confirm(`彻底删除「${v.term}」？该操作不可恢复。`)) {
                            act(() => repo.removeVocab(v.id));
                          }
                        }}
                      >
                        彻底删除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {dialog}
    </div>
  );
}
