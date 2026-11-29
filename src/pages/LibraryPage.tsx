import PageHeader from "../components/PageHeader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Plus,
  Upload,
  Search,
  ArrowRight,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { ARTICLE_KIND_LABEL, type Article, type ArticleKind } from "../types";
import type { Folder } from "../db/repo";
import { repo } from "../db";
import { fmtDate } from "../fmt";
import {
  blockTexts,
  countCharactersHtml,
  ensureArticleHtml,
} from "../lib/html";
import { pickTextFile } from "../lib/fileio";
import { saveDraft } from "../lib/drafts";
import ArticleEditor from "./ArticleEditor";
import Dialog from "../components/Dialog";
import { useConfirm } from "../components/Confirm";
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

interface LibraryState {
  query: string;
  sort: "date" | "title" | "recent";
  folder: string;
  status: string;
  kind: "all" | ArticleKind;
}
function saved(): LibraryState {
  try {
    return {
      query: "",
      sort: "date",
      folder: "all",
      status: "all",
      kind: "all",
      ...JSON.parse(localStorage.getItem("reading-practice.library") ?? "{}"),
    };
  } catch {
    return {
      query: "",
      sort: "date",
      folder: "all",
      status: "all",
      kind: "all",
    };
  }
}
export default function LibraryPage({
  onOpen,
  dueCount,
  onGoReview,
  onReady,
  onOpenSaved,
}: {
  onOpen: (id: string) => void;
  dueCount: number;
  onGoReview: () => void;
  onReady?: () => void | (() => void);
  onOpenSaved?: (id: string) => void;
}) {
  const [prefs, setPrefs] = useState(saved),
    [articles, setArticles] = useState<Article[]>([]),
    [folders, setFolders] = useState<Folder[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [editor, setEditor] = useState<{ article: Article | null } | null>(
      null,
    ),
    [folderEditor, setFolderEditor] = useState<Folder | null | undefined>(
      undefined,
    ),
    [folderName, setFolderName] = useState(""),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState<string[]>([]),
    [batchMode, setBatchMode] = useState(false),
    [limit, setLimit] = useState(100),
    [dismissedContinue, setDismissedContinue] = useState(false);
  const request = useRef(0),
    { confirm, dialog } = useConfirm();
  const load = useCallback(async () => {
    const run = ++request.current;
    try {
      const [a, f] = await Promise.all([
        repo.list({ query: "", sort: "date" }),
        repo.listFolders(),
      ]);
      if (run !== request.current) return;
      setArticles(a);
      setFolders(f);
      setError("");
    } catch (e) {
      if (run === request.current) setError(String(e));
    } finally {
      if (run === request.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener("rp-data", load);
    return () => {
      request.current++;
      window.removeEventListener("rp-data", load);
    };
  }, [load]);
  const readyCallback = useRef(onReady);
  readyCallback.current = onReady;
  useEffect(() => {
    if (!loading && !editor) return readyCallback.current?.();
  }, [loading, editor]);
  useEffect(() => {
    localStorage.setItem("reading-practice.library", JSON.stringify(prefs));
    setLimit(100);
    setChecked([]);
  }, [prefs]);
  const search = useMemo(
    () =>
      new Map(
        articles.map((a) => [
          a.id,
          (
            a.title +
            "\n" +
            a.subtitle +
            "\n" +
            blockTexts(a.content).join("\n")
          ).toLowerCase(),
        ]),
      ),
    [articles],
  );
  const filtered = useMemo(
    () =>
      articles
        .filter(
          (a) =>
            (prefs.folder === "all" ||
              (prefs.folder === "none"
                ? a.folderId === null
                : a.folderId === prefs.folder)) &&
            (prefs.status === "all" || a.status === prefs.status) &&
            (prefs.kind === "all" || a.kind === prefs.kind) &&
            (!prefs.query.trim() ||
              search.get(a.id)?.includes(prefs.query.trim().toLowerCase())),
        )
        .sort((a, b) =>
          prefs.sort === "title"
            ? a.title.localeCompare(b.title)
            : prefs.sort === "recent"
              ? (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? "")
              : b.createdAt.localeCompare(a.createdAt),
        ),
    [articles, prefs, search],
  );
  const continued = [...articles]
    .filter(
      (a) =>
        a.lastOpenedAt &&
        a.status !== "learned" &&
        (prefs.kind === "all" || a.kind === prefs.kind),
    )
    .sort((a, b) =>
      (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""),
    )[0];
  const currentFolder =
    prefs.folder !== "all" && prefs.folder !== "none" ? prefs.folder : null;
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function remove(a: Article) {
    if (
      await confirm(
        `将《${a.title}》移入回收站？词汇与复习记录会保留。`,
        "移入回收站",
      )
    )
      await run(() => repo.remove(a.id));
  }
  async function move(ids: string[], folderId: string | null) {
    await run(async () => {
      await repo.setArticlesFolder(ids, folderId);
      setChecked([]);
    });
  }
  async function importText() {
    await run(async () => {
      const file = await pickTextFile("文章", ["txt", "md"]);
      if (!file) return;
      saveDraft({
        articleId: null,
        baseRevision: 1,
        title: file.name.replace(/\.[^.]+$/, ""),
        subtitle: "",
        content: ensureArticleHtml(file.contents),
        updatedAt: new Date().toISOString(),
      });
      setEditor({ article: null });
    });
  }
  function folderButton(id: string, label: string, count: number) {
    return (
      <button
        className={"fs-item" + (prefs.folder === id ? " active" : "")}
        aria-pressed={prefs.folder === id}
        onClick={() => setPrefs({ ...prefs, folder: id })}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const articleId = e.dataTransfer.getData(
            "application/x-reading-article",
          );
          if (articleId && id !== "all")
            void move([articleId], id === "none" ? null : id);
        }}
      >
        <span className="fs-name">{label}</span>
        <span className="fs-count">{count}</span>
      </button>
    );
  }
  if (editor)
    return (
      <ArticleEditor
        key={editor.article?.id ?? "new"}
        article={editor.article}
        folderId={currentFolder}
        onClose={() => setEditor(null)}
        onSaved={async (id, readAfterSave, keepEditing) => {
          if (keepEditing) return;
          setEditor(null);
          if (readAfterSave) (onOpenSaved ?? onOpen)(id);
          else await load();
        }}
      />
    );
  return (
    <div className="main-inner">
      <PageHeader
        title="文章库"
        subtitle={`${articles.length} 篇文章，留一点时间给深入阅读。`}
        actions={
          <>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void importText()}
            >
              <Upload size={16} />
              导入文本
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setEditor({ article: null })}
            >
              <Plus size={17} />
              新建文章
            </button>
          </>
        }
      />
      {error && folderEditor === undefined && (
        <div className="inline-feedback error" role="alert">
          {error}
          <button className="btn" onClick={() => void load()}>
            重试
          </button>
        </div>
      )}
      {continued &&
        !dismissedContinue &&
        !prefs.query &&
        prefs.folder === "all" && (
          <div className="continue-reading">
            <button
              className="continue-close"
              aria-label="关闭继续阅读"
              onClick={() => setDismissedContinue(true)}
            >
              <X size={18} />
            </button>
            <div>
              <span className="eyebrow">接着上次的思考</span>
              <h2>{continued.title}</h2>
              <p>
                {countCharactersHtml(continued.content).toLocaleString()} 字 ·{" "}
                {continued.wordCount} 词 · 已保留阅读位置
              </p>
            </div>
            <button className="btn" onClick={() => onOpen(continued.id)}>
              继续阅读 <ArrowRight size={16} />
            </button>
          </div>
        )}
      <div className="lib-layout">
        <aside className="folder-side" aria-label="文章文件夹">
          <details className="folder-group" open>
            <summary className="fs-head">文件夹</summary>
            <p className="folder-drag-hint">拖动文章到文件夹可更换分类</p>
            <div className="folder-contents">
              {folderButton("all", "全部文章", articles.length)}
              {folderButton(
                "none",
                "未分类",
                articles.filter((a) => !a.folderId).length,
              )}
              {folders.map((f) => (
                <div className="folder-entry" key={f.id}>
                  {folderButton(
                    f.id,
                    f.name,
                    articles.filter((a) => a.folderId === f.id).length,
                  )}
                  <button
                    className="dict-icon"
                    aria-label={"管理文件夹" + f.name}
                    onClick={() => {
                      setError("");
                      setFolderEditor(f);
                      setFolderName(f.name);
                    }}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              ))}
              <button
                className="fs-add"
                onClick={() => {
                  setError("");
                  setFolderEditor(null);
                  setFolderName("");
                }}
              >
                <Plus size={14} />
                新建文件夹
              </button>
            </div>
          </details>
        </aside>
        <div className="lib-main">
          <div className="library-tools">
            <label className="input">
              <Search size={16} />
              <input
                aria-label="搜索文章"
                placeholder="搜索标题与正文"
                value={prefs.query}
                onChange={(e) => setPrefs({ ...prefs, query: e.target.value })}
              />
            </label>
            <details className="library-filters">
              <summary className="btn">
                筛选与排序
                {prefs.status !== "all" ||
                prefs.sort !== "date" ||
                prefs.kind !== "all"
                  ? " · 已调整"
                  : ""}
              </summary>
              <div className="library-filter-controls">
                <label className="sr-only" htmlFor="article-kind">
                  文章类型
                </label>
                <select
                  id="article-kind"
                  value={prefs.kind}
                  onChange={(e) =>
                    setPrefs({
                      ...prefs,
                      kind: e.target.value as LibraryState["kind"],
                    })
                  }
                >
                  <option value="all">所有类型</option>
                  <option value="article">文章</option>
                  <option value="practice">练习</option>
                </select>
                <label className="sr-only" htmlFor="article-status">
                  文章状态
                </label>
                <select
                  id="article-status"
                  value={prefs.status}
                  onChange={(e) =>
                    setPrefs({ ...prefs, status: e.target.value })
                  }
                >
                  <option value="all">所有状态</option>
                  <option value="new">未开始</option>
                  <option value="learning">阅读中</option>
                  <option value="learned">已完成</option>
                </select>
                <label className="sr-only" htmlFor="article-sort">
                  文章排序
                </label>
                <select
                  id="article-sort"
                  value={prefs.sort}
                  onChange={(e) =>
                    setPrefs({
                      ...prefs,
                      sort: e.target.value as LibraryState["sort"],
                    })
                  }
                >
                  <option value="date">最近录入</option>
                  <option value="recent">最近阅读</option>
                  <option value="title">标题顺序</option>
                </select>
              </div>
            </details>
            <button
              className="btn"
              aria-pressed={batchMode}
              onClick={() => {
                setBatchMode(!batchMode);
                setChecked([]);
              }}
            >
              {batchMode ? "完成批量管理" : "批量管理"}
            </button>
            {batchMode && filtered.length > 0 && (
              <button
                className="btn"
                onClick={() =>
                  setChecked(
                    checked.length === filtered.length
                      ? []
                      : filtered.map((a) => a.id),
                  )
                }
              >
                {checked.length === filtered.length ? "取消全选" : "全选"}
              </button>
            )}
            <span className="list-count">{filtered.length} 篇匹配</span>
          </div>
          {!!checked.length && (
            <div className="batch-bar">
              <span>已选 {checked.length} 篇</span>
              <label>
                移动到{" "}
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value)
                      void move(
                        checked,
                        e.target.value === "none" ? null : e.target.value,
                      );
                  }}
                  disabled={busy}
                >
                  <option value="">选择文件夹</option>
                  <option value="none">未分类</option>
                  {folders.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn btn-ghost" onClick={() => setChecked([])}>
                取消选择
              </button>
            </div>
          )}
          {loading ? (
            <p role="status">正在读取文章…</p>
          ) : !articles.length ? (
            <div className="empty">
              <BookOpen size={44} />
              <h2>从一篇值得细读的文章开始</h2>
              <p>新建文章，或导入已有文本。</p>
              <div className="empty-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => setEditor({ article: null })}
                >
                  新建文章
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void importText()}
                >
                  导入文本
                </button>
              </div>
              <details className="sample-disclosure">
                <summary>体验示例文章</summary>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      for (const sample of SAMPLES)
                        await repo.create({ ...sample, subtitle: "" });
                    })
                  }
                >
                  载入两篇示例
                </button>
              </details>
            </div>
          ) : !filtered.length ? (
            <div className="empty">
              <h2>这里还没有匹配的文章</h2>
              <p>调整筛选条件，或在当前文件夹新建文章。</p>
              <button
                className="btn"
                onClick={() =>
                  setPrefs({ ...prefs, query: "", status: "all", kind: "all" })
                }
              >
                清除筛选
              </button>
            </div>
          ) : (
            <div className="rows">
              {filtered.slice(0, limit).map((a) => (
                <article
                  className="row article-row"
                  key={a.id}
                  draggable
                  title="拖动到左侧文件夹更换分类"
                  onDragStart={(e) => {
                    e.dataTransfer.setData(
                      "application/x-reading-article",
                      a.id,
                    );
                    e.dataTransfer.effectAllowed = "move";
                  }}
                >
                  {batchMode && (
                    <input
                      type="checkbox"
                      aria-label={"选择文章" + a.title}
                      checked={checked.includes(a.id)}
                      onChange={(e) =>
                        setChecked((v) =>
                          e.target.checked
                            ? [...v, a.id]
                            : v.filter((id) => id !== a.id),
                        )
                      }
                    />
                  )}
                  <button className="row-open" onClick={() => onOpen(a.id)}>
                    <span className="row-title">{a.title}</span>
                    {a.subtitle && (
                      <span className="row-subtitle">{a.subtitle}</span>
                    )}
                    <span className="row-meta">
                      {ARTICLE_KIND_LABEL[a.kind]} · {fmtDate(a.createdAt)} 录入
                      · {countCharactersHtml(a.content).toLocaleString()} 字 ·{" "}
                      {a.wordCount.toLocaleString()} 词
                      {a.folderId &&
                        folders.find((f) => f.id === a.folderId) && (
                          <>
                            {" "}
                            · {folders.find((f) => f.id === a.folderId)?.name}
                          </>
                        )}
                    </span>
                  </button>
                  <span className={"badge badge-" + a.status}>
                    {a.status === "learned"
                      ? "已完成"
                      : a.status === "learning"
                        ? "阅读中"
                        : "未开始"}
                  </span>
                  <div className="row-actions">
                    <button
                      className="dict-icon"
                      aria-label={"编辑文章" + a.title}
                      onClick={() => setEditor({ article: a })}
                    >
                      <Pencil size={16} />
                    </button>
                    <details className="row-menu">
                      <summary aria-label={"更多操作" + a.title}>
                        <MoreHorizontal size={16} />
                      </summary>
                      <div className="menu-surface">
                        <button
                          onClick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            void remove(a);
                          }}
                        >
                          <Trash2 size={14} /> 删除文章
                        </button>
                        <button
                          onClick={(event) => {
                            event.currentTarget
                              .closest("details")
                              ?.removeAttribute("open");
                            void move([a.id], null);
                          }}
                        >
                          未分类
                        </button>
                        {folders.map((f) => (
                          <button
                            key={f.id}
                            onClick={(event) => {
                              event.currentTarget
                                .closest("details")
                                ?.removeAttribute("open");
                              void move([a.id], f.id);
                            }}
                          >
                            {f.name}
                          </button>
                        ))}
                      </div>
                    </details>
                  </div>
                </article>
              ))}
            </div>
          )}
          {filtered.length > limit && (
            <button
              className="btn load-more"
              onClick={() => setLimit((n) => n + 100)}
            >
              再显示 100 篇
            </button>
          )}
          {dueCount > 0 && (
            <p className="library-review-link">
              <button className="btn btn-ghost" onClick={onGoReview}>
                {dueCount} 个词现在可以复习 <ArrowRight size={14} />
              </button>
            </p>
          )}
        </div>
      </div>
      {folderEditor !== undefined && (
        <Dialog
          title={folderEditor ? "管理文件夹" : "新建文件夹"}
          busy={busy}
          onClose={() => setFolderEditor(undefined)}
        >
          <label className="field">
            名称
            <input
              autoFocus
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  !busy &&
                  folderName.trim()
                )
                  void run(async () => {
                    if (folderEditor)
                      await repo.renameFolder(folderEditor.id, folderName);
                    else await repo.createFolder(folderName);
                    setFolderEditor(undefined);
                  });
              }}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            {folderEditor && (
              <button
                className="btn danger"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    if (
                      await confirm(
                        "删除文件夹后，文章会未分类，不会删除文章。",
                        "删除文件夹",
                      )
                    )
                      await run(async () => {
                        await repo.removeFolder(folderEditor.id);
                        setPrefs({ ...prefs, folder: "all" });
                        setFolderEditor(undefined);
                      });
                  })()
                }
              >
                删除文件夹
              </button>
            )}
            <button className="btn" onClick={() => setFolderEditor(undefined)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !folderName.trim()}
              onClick={() =>
                void run(async () => {
                  if (folderEditor)
                    await repo.renameFolder(folderEditor.id, folderName);
                  else await repo.createFolder(folderName);
                  setFolderEditor(undefined);
                })
              }
            >
              保存
            </button>
          </div>
        </Dialog>
      )}
      {dialog}
    </div>
  );
}
