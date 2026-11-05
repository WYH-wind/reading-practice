import { useState } from "react";
import type { Article } from "../types";
import { repo } from "../db";
import { relocateArticleNotes } from "../lib/anchor";
import { blockTexts, ensureArticleHtml } from "../lib/html";
import RichEditor from "../components/RichEditor";

/** 标题留空时自动取正文首个非空段 */
function deriveTitle(content: string): string {
  return blockTexts(ensureArticleHtml(content)).find((t) => t.trim() !== "")?.trim() ?? "";
}

export default function ArticleEditor({
  article,
  folderId,
  onClose,
  onSaved,
}: {
  article: Article | null;
  /** 新建文章落入的文件夹（v1.6，文章库当前选中分类） */
  folderId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(article?.title ?? "");
  const [subtitle, setSubtitle] = useState(article?.subtitle ?? "");
  const [content, setContent] = useState(article ? ensureArticleHtml(article.content) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!blockTexts(ensureArticleHtml(content)).join("").trim()) {
      setError("正文不能为空");
      return;
    }
    setSaving(true);
    setError("");
    try {
      if (article) {
        let t = title.trim();
        if (!t) t = deriveTitle(content); // 标题被清空时同样自动获取
        await repo.update(article.id, { title: t || "无标题", subtitle, content });
        // 修改正文可能使已有标注偏移：保存时执行重定位（设计方案 4.1 / 6.1）
        await relocateArticleNotes(repo, article.id, content);
      } else {
        let t = title.trim();
        if (!t) t = deriveTitle(content);
        await repo.create({ title: t || "无标题", subtitle, content, folderId: folderId ?? null });
      }
      onSaved();
    } catch (e) {
      setError("保存失败：" + String(e));
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-wide" role="dialog" aria-label={article ? "编辑文章" : "新建文章"}>
        <h3 className="modal-title">{article ? "编辑文章" : "新建文章"}</h3>
        <div className="field">
          <label htmlFor="art-title">标题</label>
          <input
            id="art-title"
            type="text"
            placeholder="文章标题（留空则自动取正文首段）"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="art-subtitle">副标题（可选）</label>
          <input
            id="art-subtitle"
            type="text"
            placeholder="副标题（可选）"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label>正文（回车分段 · 选中文字加粗/斜体/下划线 · 标题行会进入左侧段落锚点）</label>
          <RichEditor initialHtml={content} onChange={setContent} />
        </div>
        {error && <p className="form-error">{error}</p>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
