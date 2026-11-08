import { useEffect, useRef, useState } from "react";
import { useFloating } from "./useFloating";
import { useLeaveGuard } from "./useLeaveGuard";
export default function NoteComposer({
  rect,
  initialText,
  saving,
  onSave,
  onCancel,
  draftKey,
}: {
  rect: DOMRect;
  initialText: string;
  saving: boolean;
  onSave: (noteText: string, collect?: boolean) => Promise<boolean>;
  onCancel: () => void;
  draftKey: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    ta = useRef<HTMLTextAreaElement>(null),
    lock = useRef(false);
  const [text, setText] = useState(
      () => localStorage.getItem(draftKey) ?? initialText,
    ),
    [collect, setCollect] = useState(
      () => localStorage.getItem("reading-practice.autoCollect") === "1",
    ),
    [error, setError] = useState("");
  const pos = useFloating(rect, ref, true);
  useEffect(() => {
    ta.current?.focus();
  }, []);
  useEffect(() => {
    if (text === initialText) return;
    try {
      localStorage.setItem(draftKey, text);
    } catch {
      setError("草稿存储空间不足，请及时保存");
    }
  }, [text, initialText, draftKey]);
  async function save() {
    if (saving || lock.current) return false;
    lock.current = true;
    try {
      const ok = await onSave(text.trim(), collect);
      if (ok) localStorage.removeItem(draftKey);
      return ok;
    } finally {
      lock.current = false;
    }
  }
  const leave = useLeaveGuard(
    text !== initialText,
    save,
    () => localStorage.removeItem(draftKey),
    saving,
  );
  async function cancel() {
    if (await leave.check()) onCancel();
  }
  return (
    <>
      <div
        ref={ref}
        className="popover composer"
        role="dialog"
        aria-label="编辑标注笔记"
        style={
          pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }
        }
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            void cancel();
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
        }}
      >
        <label className="sr-only" htmlFor="note-text">
          笔记内容
        </label>
        <textarea
          id="note-text"
          ref={ta}
          placeholder="记录你对原文的理解或解释"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={10000}
        />
        <label className="check-row">
          <input
            type="checkbox"
            checked={collect}
            onChange={(e) => setCollect(e.target.checked)}
          />
          同时加入词汇
        </label>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="composer-actions">
          <span className="composer-hint">⌘↩ 保存</span>
          <button
            className="btn"
            disabled={saving}
            onClick={() => void cancel()}
          >
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? "保存中…" : "保存笔记"}
          </button>
        </div>
      </div>
      {leave.dialog}
    </>
  );
}
