import { useLayoutEffect, useRef, useState } from "react";
import type { Note } from "../types";

/**
 * 笔记浮动卡片（v1.2.1 简化）：只展示笔记内容 + 编辑/删除。
 * 出处例句不放卡片（移至 M3 词汇库）；高亮标注不触发本卡片。
 */
export default function NoteCard({
  note,
  rect,
  onEdit,
  onDelete,
}: {
  note: Note;
  rect: DOMRect;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 8;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.min(Math.max(left, margin), Math.max(margin, window.innerWidth - w - margin));
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - margin) top = Math.max(margin, rect.top - h - 8);
    setPos({ left, top });
  }, [rect, note]);

  return (
    <div ref={ref} className="popover note-card" style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}>
      {note.noteText ? (
        <div className="nc-note">{note.noteText}</div>
      ) : (
        <div className="nc-note empty">未填写笔记</div>
      )}
      <div className="nc-actions">
        <button onClick={onEdit}>编辑</button>
        <button className="danger" onClick={onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}
