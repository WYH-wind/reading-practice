import { useFloating } from "./useFloating";
import { useRef } from "react";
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
  const pos = useFloating(rect, ref, false);

  return (
    <div
      ref={ref}
      className="popover note-card"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
    >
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
