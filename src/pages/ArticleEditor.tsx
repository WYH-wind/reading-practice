import PageHeader from "../components/PageHeader";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ARTICLE_KIND_LABEL, type Article, type ArticleKind } from "../types";
import { repo } from "../db";
import {
  blockTexts,
  countCharactersHtml,
  ensureArticleHtml,
} from "../lib/html";
import { clearDraft, loadDraft, saveDraft } from "../lib/drafts";
import { useLeaveGuard } from "../components/useLeaveGuard";
import RichEditor from "../components/RichEditor";

export default function ArticleEditor({
  article,
  folderId,
  onClose,
  onSaved,
}: {
  article: Article | null;
  folderId?: string | null;
  onClose: () => void;
  onSaved: (
    id: string,
    readAfterSave: boolean,
    keepEditing: boolean,
  ) => void | Promise<void>;
}) {
  // Only this editor's own saves can advance its identity or revision.
  const [session, setSession] = useState(() => {
    const draft = loadDraft(article?.id ?? null);
    return {
      articleId: article?.id ?? null,
      baseRevision: draft?.baseRevision ?? article?.revision ?? 1,
      draft,
    };
  });
  const original = useRef({
    title: article?.title ?? "",
    subtitle: article?.subtitle ?? "",
    content: article ? ensureArticleHtml(article.content) : "",
    kind: article?.kind ?? "article",
  });
  const originalFolder = useRef(folderId ?? article?.folderId ?? null);
  const [title, setTitle] = useState(
    session.draft?.title ?? original.current.title,
  );
  const [subtitle, setSubtitle] = useState(
    session.draft?.subtitle ?? original.current.subtitle,
  );
  const [content, setContent] = useState(
    session.draft?.content ?? original.current.content,
  );
  const [kind, setKind] = useState(
    session.draft?.kind ?? original.current.kind,
  );
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [draftError, setDraftError] = useState("");
  const lock = useRef(false);
  const hasDraft = useRef(Boolean(session.draft));
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = page.current?.closest("main");
    if (main) main.scrollTop = 0;
  }, []);
  const cleanContent = useMemo(() => ensureArticleHtml(content), [content]);
  const characterCount = useMemo(
    () => countCharactersHtml(cleanContent),
    [cleanContent],
  );
  const dirty =
    title !== original.current.title ||
    subtitle !== original.current.subtitle ||
    kind !== original.current.kind ||
    cleanContent !== original.current.content;
  useEffect(() => {
    try {
      if (dirty) {
        saveDraft({
          articleId: session.articleId,
          baseRevision: session.baseRevision,
          title,
          subtitle,
          content,
          kind,
          updatedAt: new Date().toISOString(),
        });
        hasDraft.current = true;
      } else if (hasDraft.current) {
        clearDraft(session.articleId);
        hasDraft.current = false;
      }
      setDraftError("");
    } catch {
      setDraftError("本机草稿空间不足，请及时保存文章");
    }
  }, [title, subtitle, content, kind, dirty, session]);
  async function save(asCopy = false, readAfterSave = false): Promise<boolean> {
    if (lock.current) return false;
    const firstParagraph = blockTexts(cleanContent).find((text) => text.trim());
    if (!firstParagraph) {
      setError("正文不能为空");
      return false;
    }
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const input = {
        title: title.trim() || firstParagraph.trim().slice(0, 120),
        subtitle: subtitle.trim(),
        content: cleanContent,
        kind,
      };
      let savedId = session.articleId;
      let revision = session.baseRevision;
      if (savedId && !asCopy) {
        if (dirty) {
          await repo.update(savedId, {
            ...input,
            expectedRevision: revision,
          });
          revision++;
        }
      } else {
        const created = await repo.create({
          ...input,
          folderId: originalFolder.current,
        });
        savedId = created.id;
        revision = created.revision ?? 1;
      }
      original.current = input;
      setSession({ articleId: savedId, baseRevision: revision, draft: null });
      setTitle(input.title);
      setSubtitle(input.subtitle);
      clearDraft(session.articleId);
      hasDraft.current = false;
      setDraftError("");
      await onSaved(savedId, readAfterSave, !readAfterSave && !asCopy);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  function discard() {
    clearDraft(session.articleId);
  }
  const leave = useLeaveGuard(dirty, () => save(), discard, saving);
  async function close() {
    if (await leave.check()) onClose();
  }
  useEffect(() => {
    function handleSave(event: KeyboardEvent) {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "s" ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      event.preventDefault();
      if (!event.repeat) void save();
    }
    document.addEventListener("keydown", handleSave);
    return () => document.removeEventListener("keydown", handleSave);
  });
  return (
    <>
      <div className="main-inner article-editor-page" ref={page}>
        <PageHeader
          title={session.articleId ? "编辑文章" : "新建文章"}
          actions={
            <button
              className="btn btn-ghost"
              type="button"
              disabled={saving}
              onClick={() => void close()}
            >
              ← 返回
            </button>
          }
        />
        <div className="article-editor-body">
          <div className="field">
            <label htmlFor="art-title">标题</label>
            <input
              id="art-title"
              type="text"
              value={title}
              readOnly={saving}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="留空自动取正文首段"
            />
          </div>
          <div className="field">
            <label htmlFor="art-subtitle">副标题（可选）</label>
            <input
              id="art-subtitle"
              type="text"
              value={subtitle}
              readOnly={saving}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="art-kind">类型</label>
            <select
              id="art-kind"
              value={kind}
              disabled={saving}
              onChange={(e) => setKind(e.target.value as ArticleKind)}
            >
              {Object.entries(ARTICLE_KIND_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>正文</label>
            <RichEditor
              initialHtml={content}
              onChange={setContent}
              readOnly={saving}
            />
          </div>
          <div className="workspace-dock workspace-dock-bottom article-editor-footer">
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="article-editor-summary">
              <span className="article-editor-count" aria-live="polite">
                正文 {characterCount.toLocaleString()} 字
              </span>
              <span className="article-editor-status" role="status">
                {draftError ||
                  (saving
                    ? "正在保存"
                    : dirty
                      ? session.draft
                        ? "已恢复本机草稿"
                        : "草稿已保存在本机"
                      : session.articleId
                        ? "文章已保存"
                        : "")}
              </span>
            </div>
            <button
              className="btn"
              disabled={saving}
              onClick={() => void close()}
            >
              关闭
            </button>
            {error.includes("编辑会话") && (
              <button
                className="btn"
                disabled={saving}
                onClick={() => void save(true)}
              >
                保存为新文章
              </button>
            )}
            <button
              className="btn"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? "保存中…" : "保存文章"}
            </button>
            <button
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void save(false, true)}
            >
              保存并阅读
            </button>
          </div>
        </div>
      </div>
      {leave.dialog}
    </>
  );
}
