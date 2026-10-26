import { useEffect, useRef } from "react";
import Quill from "quill";
import "quill/dist/quill.snow.css";

/**
 * 文章富文本编辑器（Quill 2，文档编辑器调研 docs/文档编辑器调研.md）：
 * 块 = 段落/标题（p/h2/h3），行内 = 加粗/斜体/下划线；
 * 输出受限 HTML（sanitize 由 html.ts 白名单兜底），字符偏移锚点坐标系不变。
 */
export default function RichEditor({
  initialHtml,
  onChange,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const quillRef = useRef<Quill | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!hostRef.current || quillRef.current) return;
    const quill = new Quill(hostRef.current, {
      theme: "snow",
      placeholder: "正文：回车分段，选中文字可加粗 / 斜体；空行分段处会形成可跳转的段落锚点。",
      modules: {
        toolbar: [
          [{ header: [2, 3, false] }],
          ["bold", "italic", "underline"],
          ["clean"],
        ],
      },
      formats: ["bold", "italic", "underline", "header"],
    });
    quill.clipboard.dangerouslyPasteHTML(initialHtml);
    quill.on("text-change", () => {
      onChangeRef.current(quill.root.innerHTML);
    });
    quillRef.current = quill;
    // 组件卸载清理由 React 移除 DOM 完成；Quill 实例随宿主节点释放
  }, [initialHtml]);

  return <div className="rich-editor" ref={hostRef} />;
}
