import {
  Search,
  Highlighter,
  NotebookPen,
  Copy,
  MessageCircle,
} from "lucide-react";
import { useFloating } from "./useFloating";
import { useEffect, useRef, useState } from "react";

/**
 * 划选浮动工具条（设计方案 4.2）：
 * 按选区首矩形居中于上方 8px，靠近视口边缘自动 clamp / 翻转到下方，绝不遮挡选区。
 * v1.4：新增「🔍 释义」——本地词典（设计方案 11.2）。
 * v1.6：新增「🤖 问 AI」——选段送入右侧 AI 助手（配置了 Key 才显示）。
 */
export default function SelectionToolbar({
  rect,
  text,
  onNote,
  onHighlight,
  onDefine,
  onAskAi,
}: {
  rect: DOMRect;
  text: string;
  onNote: () => void;
  onHighlight: () => void;
  onDefine: () => void;
  /** 未配置 AI 时为 undefined（入口隐藏） */
  onAskAi?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useFloating(rect, ref, true);
  const [copied, setCopied] = useState(false);

  useEffect(() => setCopied(false), [rect, text]);

  // 阻止 pointerdown 默认行为，保持选区不被点击清除
  const keepSelection = (e: React.PointerEvent) => e.preventDefault();

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
  }

  return (
    <div
      ref={ref}
      className="popover sel-toolbar"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
    >
      <button onPointerDown={keepSelection} onClick={onDefine}>
        <Search size={14} />
        查词
      </button>
      {onAskAi && (
        <button onPointerDown={keepSelection} onClick={onAskAi}>
          <MessageCircle size={14} />问 AI
        </button>
      )}
      <button onPointerDown={keepSelection} onClick={onNote}>
        <NotebookPen size={14} />
        笔记
      </button>
      <button onPointerDown={keepSelection} onClick={onHighlight}>
        <Highlighter size={14} />
        高亮
      </button>
      <button onPointerDown={keepSelection} onClick={copy}>
        <Copy size={14} />
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}
