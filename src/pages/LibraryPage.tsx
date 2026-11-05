import { useCallback, useEffect, useMemo, useState } from "react";
import type { Article } from "../types";
import type { Folder } from "../db/repo";
import { repo } from "../db";
import { fmtDate } from "../fmt";
import ArticleEditor from "./ArticleEditor";
import { useConfirm } from "../components/Confirm";

type SortKey = "date" | "title";
/** 文件夹筛选：全部 / 未分类 / 指定文件夹（v1.6） */
type FolderFilter = "all" | "none" | string;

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

  // ===== 文件夹（v1.6：左侧分类侧栏 + 拖拽归类） =====
  const [folders, setFolders] = useState<Folder[]>([]);
  const [selected, setSelected] = useState<FolderFilter>("all");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [dragOver, setDragOver] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [rows, fs] = await Promise.all([repo.list({ query, sort }), repo.listFolders()]);
      setArticles(rows);
      setFolders(fs);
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

  // ===== 文件夹操作（v1.6） =====
  const filtered = useMemo(
    () =>
      selected === "all"
        ? articles
        : articles.filter((a) => (selected === "none" ? a.folderId === null : a.folderId === selected)),
    [articles, selected]
  );
  const unassignedCount = articles.filter((a) => a.folderId === null).length;
  const folderCount = (id: string) => articles.filter((a) => a.folderId === id).length;
  /** 当前选中的文件夹（新建文章落进去；"all"/"none" 不带） */
  const activeFolderId = selected !== "all" && selected !== "none" ? selected : null;

  async function createFolder() {
    const name = newName.trim();
    if (!name) return;
    try {
      const f = await repo.createFolder(name);
      setNewName("");
      setCreating(false);
      setSelected(f.id);
      await load();
    } catch (e) {
      setError("创建失败：" + String(e));
    }
  }

  async function saveRename(id: string) {
    const name = renameValue.trim();
    setRenaming(null);
    if (!name) return;
    try {
      await repo.renameFolder(id, name);
      await load();
    } catch (e) {
      setError("重命名失败：" + String(e));
    }
  }

  async function removeFolder(f: Folder) {
    const n = folderCount(f.id);
    if (
      !(await confirm(
        `删除文件夹「${f.name}」？\n其中 ${n} 篇文章不会删除，将移入未分类。`,
        "删除文件夹"
      ))
    )
      return;
    try {
      await repo.removeFolder(f.id);
      if (selected === f.id) setSelected("all");
      await load();
    } catch (e) {
      setError("删除失败：" + String(e));
    }
  }

  /** 拖拽归类（v1.6）：文章行 dragstart → 文件夹/未分类 drop */
  function onArticleDragStart(e: React.DragEvent, articleId: string) {
    e.dataTransfer.setData("text/plain", articleId);
    e.dataTransfer.effectAllowed = "move";
  }

  async function onDropToFolder(e: React.DragEvent, folderId: string | null) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(null);
    const id = e.dataTransfer.getData("text/plain");
    if (!id) return;
    try {
      await repo.setArticleFolder(id, folderId);
      await load();
    } catch (err) {
      setError("移动失败：" + String(err));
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
      <p className="page-sub">共 {articles.length} 篇 · 点击文章进入阅读 · 拖拽文章到左侧文件夹归类</p>

      {error && <p className="form-error">{error}</p>}

      <div className="lib-layout">
        <aside className="folder-side" aria-label="文献库目录及分类">
          <div className="fs-head">文献库</div>
          <button
            className={"fs-item" + (selected === "all" ? " active" : "")}
            onClick={() => setSelected("all")}
          >
            <span className="fs-name">全部文章</span>
            <span className="fs-count">{articles.length}</span>
          </button>
          <button
            className={
              "fs-item" + (selected === "none" ? " active" : "") + (dragOver === "none" ? " drag-over" : "")
            }
            onClick={() => setSelected("none")}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver("none");
            }}
            onDragLeave={() => setDragOver((k) => (k === "none" ? null : k))}
            onDrop={(e) => onDropToFolder(e, null)}
            title="拖拽文章到此处移出文件夹"
          >
            <span className="fs-name">未分类</span>
            <span className="fs-count">{unassignedCount}</span>
          </button>

          {folders.map((f) =>
            renaming === f.id ? (
              <input
                key={f.id}
                className="fs-rename"
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveRename(f.id);
                  if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={() => void saveRename(f.id)}
              />
            ) : (
              <div
                key={f.id}
                className={
                  "fs-item" + (selected === f.id ? " active" : "") + (dragOver === f.id ? " drag-over" : "")
                }
                role="button"
                tabIndex={0}
                onClick={() => setSelected(f.id)}
                onKeyDown={(e) => e.key === "Enter" && setSelected(f.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(f.id);
                }}
                onDragLeave={() => setDragOver((k) => (k === f.id ? null : k))}
                onDrop={(e) => onDropToFolder(e, f.id)}
              >
                <span className="fs-name">{f.name}</span>
                <span className="fs-count">{folderCount(f.id)}</span>
                <span className="fs-actions">
                  <button
                    title="重命名"
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenaming(f.id);
                      setRenameValue(f.name);
                    }}
                  >
                    ✏️
                  </button>
                  <button
                    title="删除文件夹"
                    onClick={(e) => {
                      e.stopPropagation();
                      void removeFolder(f);
                    }}
                  >
                    🗑
                  </button>
                </span>
              </div>
            )
          )}

          {creating ? (
            <input
              className="fs-rename"
              autoFocus
              placeholder="文件夹名称，回车确认"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void createFolder();
                if (e.key === "Escape") {
                  setCreating(false);
                  setNewName("");
                }
              }}
              onBlur={() => void createFolder()}
            />
          ) : (
            <button className="fs-add" onClick={() => setCreating(true)}>
              ＋ 新建文件夹
            </button>
          )}
        </aside>

        <div className="lib-main">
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
          ) : filtered.length === 0 ? (
            articles.length === 0 && !query ? (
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
            ) : (
              <div className="empty">
                <div className="empty-icon">🔍</div>
                <h3>{query ? `没有匹配「${query}」的文章` : "此文件夹暂无文章"}</h3>
                <p>{query ? "换个关键词试试。" : "把文章拖到这里，或新建文章。"}</p>
              </div>
            )
          ) : (
            <div className="rows">
              {filtered.map((a) => (
                <div
                  className="row"
                  key={a.id}
                  onClick={() => onOpen(a.id)}
                  draggable
                  onDragStart={(e) => onArticleDragStart(e, a.id)}
                  title="拖拽到左侧文件夹归类"
                >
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
        </div>
      </div>

      {editor.open && (
        <ArticleEditor
          article={editor.article}
          folderId={editor.article ? undefined : activeFolderId}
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
