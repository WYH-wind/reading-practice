import { useEffect, useRef, useState } from "react";
import type { Article } from "../types";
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
  onSaved: (id: string, readAfterSave: boolean) => void | Promise<void>;
}) {
  // The identity and base revision are captured once; changing parent props cannot redirect this save.
  const [session] = useState(() => {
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
  });
  const [title, setTitle] = useState(
    session.draft?.title ?? original.current.title,
  );
  const [subtitle, setSubtitle] = useState(
    session.draft?.subtitle ?? original.current.subtitle,
  );
  const [content, setContent] = useState(
    session.draft?.content ?? original.current.content,
  );
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [draftError, setDraftError] = useState("");
  const lock = useRef(false);
  const dirty =
    title !== original.current.title ||
    subtitle !== original.current.subtitle ||
    ensureArticleHtml(content) !== ensureArticleHtml(original.current.content);
  useEffect(() => {
    if (!dirty) return;
    try {
      saveDraft({
        articleId: session.articleId,
        baseRevision: session.baseRevision,
        title,
        subtitle,
        content,
        updatedAt: new Date().toISOString(),
      });
      setDraftError("");
    } catch {
      setDraftError("本机草稿空间不足，请及时保存文章");
    }
  }, [title, subtitle, content, dirty, session]);
  async function save(asCopy = false, readAfterSave = false): Promise<boolean> {
    if (lock.current) return false;
    if (!blockTexts(ensureArticleHtml(content)).join("").trim()) {
      setError("正文不能为空");
      return false;
    }
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const input = {
        title:
          title.trim() || blockTexts(content)[0]?.slice(0, 120) || "无标题",
        subtitle,
        content: ensureArticleHtml(content),
      };
      let savedId = session.articleId;
      if (savedId && !asCopy)
        await repo.update(savedId, {
          ...input,
          expectedRevision: session.baseRevision,
        });
      else
        savedId = (
          await repo.create({
            ...input,
            folderId: folderId ?? article?.folderId ?? null,
          })
        ).id;
      clearDraft(session.articleId);
      await onSaved(savedId, readAfterSave);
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
  return (
    <>
      <div className="main-inner article-editor-page">
        <div className="article-editor-head">
          <div>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={saving}
              onClick={() => void close()}
            >
              ← 返回
            </button>
            <h1 className="page-h2">
              {session.articleId ? "编辑文章" : "新建文章"}
            </h1>
          </div>
          <span className="article-editor-count" aria-live="polite">
            正文 {countCharactersHtml(content).toLocaleString()} 字
          </span>
        </div>
        <div className="article-editor-body">
          <div className="editor-state" role="status">
            {draftError ||
              (session.draft
                ? "已恢复本机草稿"
                : dirty
                  ? "草稿已保存在本机"
                  : "编辑正文与格式，保存后标注会一起更新")}
          </div>
          <div className="field">
            <label htmlFor="art-title">标题</label>
            <input
              id="art-title"
              type="text"
              value={title}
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
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label>正文</label>
            <RichEditor initialHtml={content} onChange={setContent} />
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="btn"
              disabled={saving}
              onClick={() => void close()}
            >
              取消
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
