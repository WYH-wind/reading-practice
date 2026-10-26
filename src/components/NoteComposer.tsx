import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * 笔记输入浮层（新建 / 编辑共用，设计方案 4.2）：
 * 自动聚焦，placeholder 提示「粘贴有道释义，或写下你的理解」。
 */
export default function NoteComposer({
  rect,
  initialText,
  saving,
  onSave,
  onCancel,
}: {
  rect: DOMRect;
  initialText: string;
  saving: boolean;
  onSave: (noteText: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(initialText);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 8;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.min(Math.max(left, margin), Math.max(margin, window.innerWidth - w - margin));
    let top = rect.top - h - 8;
    if (top < margin) top = rect.bottom + 8;
    setPos({ left, top });
  }, [rect]);

  useEffect(() => taRef.current?.focus(), []);

  function save() {
    onSave(text.trim());
  }

  return (
    <div
      ref={ref}
      className="popover composer"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
      }}
    >
      <textarea
        ref={taRef}
        placeholder="粘贴有道释义，或写下你的理解"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={2000}
      />
      <div className="composer-actions">
        <span className="composer-hint">⌘↩ 保存 · Esc 取消</span>
        <button className="btn" onClick={onCancel} disabled={saving}>
          取消
        </button>
        <button className="btn btn-primary" onClick={save} disabled={saving}>
          {saving ? "保存中…" : "保存"}
        </button>
      </div>
    </div>
  );
}
