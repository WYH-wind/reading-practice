import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  Search,
  Star,
  Pause,
  Play,
  Pencil,
  Trash2,
  Volume2,
  ChevronRight,
} from "lucide-react";
import type { VocabularyItem } from "../db/repo";
import { repo } from "../db";
import { dueLabel, isDue } from "../lib/review";
import { speakWord } from "../lib/speech";
import { fmtDate } from "../fmt";
import { useConfirm } from "../components/Confirm";
import Dialog from "../components/Dialog";
type Filter = "all" | "learning" | "paused" | "fav" | "due";
export default function VocabularyPage({
  onOpenArticle,
  onGoLibrary,
}: {
  onOpenArticle: (article: string, note: string) => void;
  onGoLibrary: () => void;
}) {
  const [items, setItems] = useState<VocabularyItem[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState<Filter>("all"),
    [sort, setSort] = useState<"time" | "alpha">("time"),
    [expanded, setExpanded] = useState<string | null>(null),
    [edit, setEdit] = useState<VocabularyItem | null>(null),
    [definition, setDefinition] = useState(""),
    [busy, setBusy] = useState(false),
    [limit, setLimit] = useState(100),
    [checked, setChecked] = useState<string[]>([]);
  const { confirm, dialog } = useConfirm();
  const load = useCallback(async () => {
    try {
      setItems(await repo.listVocab());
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
  useEffect(() => {
    setLimit(100);
    setChecked([]);
  }, [query, filter, sort]);
  const dueCount = items.filter(
    (v) =>
      v.reviewEnabled !== false && v.status === "learning" && isDue(v.dueAt),
  ).length;
  const visible = useMemo(
    () =>
      items
        .filter((v) => {
          if (filter === "fav" && !v.favorite) return false;
          if (
            filter === "learning" &&
            (v.reviewEnabled === false || v.status !== "learning")
          )
            return false;
          if (
            filter === "paused" &&
            v.reviewEnabled !== false &&
            v.status === "learning"
          )
            return false;
          if (
            filter === "due" &&
            !(
              v.reviewEnabled !== false &&
              v.status === "learning" &&
              isDue(v.dueAt)
            )
          )
            return false;
          return (
            !query.trim() ||
            [
              v.term,
              v.surface,
              v.definition,
              ...v.sources.map((s) => s.noteText),
            ]
              .join(" ")
              .toLowerCase()
              .includes(query.trim().toLowerCase())
          );
        })
        .sort((a, b) =>
          sort === "alpha"
            ? a.term.localeCompare(b.term)
            : b.createdAt.localeCompare(a.createdAt),
        ),
    [items, query, filter, sort],
  );
  async function act(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="main-inner">
      <div className="page-head">
        <div>
          <h1 className="page-h2">词汇库</h1>
          <p className="page-sub">
            积累 {items.length} 个词语 · {dueCount} 个现在可复习
          </p>
        </div>
        <span className="spacer" />
        <label className="input">
          <Search size={16} />
          <input
            aria-label="搜索词汇与释义"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索词汇与释义"
          />
        </label>
      </div>
      <div className="toolbar">
        <div className="seg" aria-label="词汇筛选">
          {[
            ["all", "全部"],
            ["learning", "学习中"],
            ["paused", "已暂停"],
            ["fav", "收藏"],
            ["due", "现在到期"],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              className={filter === key ? "active" : ""}
              onClick={() => setFilter(key as Filter)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        {visible.length > 0 && (
          <button
            className="btn"
            onClick={() =>
              setChecked(
                checked.length === visible.length
                  ? []
                  : visible.map((v) => v.id),
              )
            }
          >
            {checked.length === visible.length ? "取消全选" : "全选"}
          </button>
        )}
        <select
          aria-label="词汇排序"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="time">最近收录</option>
          <option value="alpha">字母顺序</option>
        </select>
      </div>
      {error && (
        <p className="inline-feedback error" role="alert">
          {error}
        </p>
      )}
      {!!checked.length && (
        <div className="batch-bar">
          <span>已选 {checked.length} 个词</span>
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                for (const id of checked)
                  await repo.updateVocab(id, { reviewEnabled: false });
                setChecked([]);
              })
            }
          >
            暂停复习
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                for (const id of checked)
                  await repo.updateVocab(id, {
                    status: "learning",
                    reviewEnabled: true,
                  });
                setChecked([]);
              })
            }
          >
            加入复习
          </button>
          <button className="btn btn-ghost" onClick={() => setChecked([])}>
            取消选择
          </button>
        </div>
      )}
      {loading ? (
        <p role="status">正在读取词汇…</p>
      ) : !visible.length ? (
        <div className="empty">
          <BookMarked size={40} />
          <h2>{items.length ? "没有匹配的词语" : "把阅读中的新词留在这里"}</h2>
          <p>
            {items.length
              ? "调整搜索或筛选条件再试试。"
              : "双击正文查词，然后点“加入词汇”。标注和高亮仍可独立使用。"}
          </p>
          {!items.length && (
            <button className="btn btn-primary" onClick={onGoLibrary}>
              去读一篇文章
            </button>
          )}
        </div>
      ) : (
        <div className="rows">
          {visible.slice(0, limit).map((v) => {
            const open = expanded === v.id,
              learning = v.reviewEnabled !== false && v.status === "learning";
            return (
              <article
                className={"vocab-item" + (open ? " expanded" : "")}
                key={v.id}
              >
                <div className="vocab-row">
                  <input
                    type="checkbox"
                    aria-label={"选择词汇" + v.term}
                    checked={checked.includes(v.id)}
                    onChange={(e) =>
                      setChecked((ids) =>
                        e.target.checked
                          ? [...ids, v.id]
                          : ids.filter((id) => id !== v.id),
                      )
                    }
                  />
                  <button
                    className="vocab-toggle"
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? null : v.id)}
                  >
                    <span className="vocab-term">{v.term}</span>
                    <span className="vocab-summary">
                      {v.definition ||
                        v.sources.find((s) => s.noteText)?.noteText ||
                        "待补充释义"}
                    </span>
                  </button>
                  <span
                    className={
                      "badge " + (learning ? "badge-learning" : "badge-new")
                    }
                  >
                    {learning
                      ? dueLabel(v)
                      : v.status === "mastered"
                        ? "已掌握 · 已暂停"
                        : "已暂停"}
                  </span>
                  <button
                    className="dict-icon"
                    aria-label={
                      v.favorite ? "取消收藏" + v.term : "收藏" + v.term
                    }
                    aria-pressed={v.favorite}
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        repo.updateVocab(v.id, { favorite: !v.favorite }),
                      )
                    }
                  >
                    <Star
                      size={17}
                      fill={v.favorite ? "currentColor" : "none"}
                    />
                  </button>
                  <button
                    className="dict-icon"
                    aria-label={"展开" + v.term}
                    onClick={() => setExpanded(open ? null : v.id)}
                  >
                    <ChevronRight size={16} className={open ? "rotate" : ""} />
                  </button>
                </div>
                {open && (
                  <div className="vocab-detail">
                    <div className="vocab-actions">
                      <button
                        disabled={busy}
                        onClick={() => void speakWord(v.term)}
                      >
                        <Volume2 size={14} />
                        发音
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setEdit(v);
                          setDefinition(
                            v.definition ||
                              v.sources.find((s) => s.noteText)?.noteText ||
                              "",
                          );
                        }}
                      >
                        <Pencil size={14} />
                        编辑释义
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act(() =>
                            repo.updateVocab(
                              v.id,
                              learning
                                ? { reviewEnabled: false }
                                : { status: "learning", reviewEnabled: true },
                            ),
                          )
                        }
                      >
                        {learning ? <Pause size={14} /> : <Play size={14} />}{" "}
                        {learning ? "暂停复习" : "加入复习"}
                      </button>
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() =>
                          void (async () => {
                            if (
                              await confirm(
                                `将「${v.term}」移入回收站？原文标注仍然保留。`,
                                "移入回收站",
                              )
                            )
                              await act(() => repo.removeVocab(v.id));
                          })()
                        }
                      >
                        <Trash2 size={14} />
                        删除词汇
                      </button>
                    </div>
                    <p className="muted">
                      {v.sources.length} 处语境 · {fmtDate(v.createdAt)}{" "}
                      收录。收藏仅用于整理，暂停后不参与排程。
                    </p>
                    {v.sources.map((s) => (
                      <div className="vocab-src" key={s.noteId}>
                        {s.noteText && <p className="vs-note">{s.noteText}</p>}
                        <blockquote className="vs-quote">
                          {s.sentence || s.selectedText}
                        </blockquote>
                        <div className="vs-meta">
                          <span>
                            {s.articleTitle}
                            {s.archived ? " · 归档语境" : ""}
                          </span>
                          {!s.archived && (
                            <button
                              className="vs-jump"
                              onClick={() =>
                                onOpenArticle(s.articleId, s.noteId)
                              }
                            >
                              定位原文
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                    {!v.sources.length && (
                      <p className="muted">
                        原出处已彻底删除，词汇释义和复习资料仍保留。
                      </p>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {visible.length > limit && (
        <button
          className="btn load-more"
          onClick={() => setLimit((n) => n + 100)}
        >
          再显示 100 个
        </button>
      )}
      {edit && (
        <Dialog
          title={"编辑「" + edit.term + "」的释义"}
          busy={busy}
          onClose={() => setEdit(null)}
        >
          <label className="field">
            含义或记忆提示
            <textarea
              value={definition}
              onChange={(e) => setDefinition(e.target.value)}
              maxLength={10000}
            />
          </label>
          <div className="modal-actions">
            <button className="btn" onClick={() => setEdit(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await repo.updateVocab(edit.id, { definition });
                  setEdit(null);
                })
              }
            >
              保存释义
            </button>
          </div>
        </Dialog>
      )}
      {dialog}
    </div>
  );
}
