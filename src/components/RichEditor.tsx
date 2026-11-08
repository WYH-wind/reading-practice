import { useEffect, useRef, useState } from "react";
import type Quill from "quill";
import "quill/dist/quill.snow.css";
import { ensureArticleHtml } from "../lib/html";
export default function RichEditor({
  initialHtml,
  onChange,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    change = useRef(onChange),
    initial = useRef(initialHtml);
  change.current = onChange;
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true,
      quill: Quill | undefined;
    const handler = () => {
      if (quill) change.current(quill.root.innerHTML);
    };
    void import("quill")
      .then(({ default: Quill }) => {
        if (!alive || !host.current) return;
        const node = document.createElement("div");
        host.current.replaceChildren(node);
        quill = new Quill(node, {
          theme: "snow",
          placeholder: "粘贴文章正文，回车分段。",
          modules: {
            toolbar: [
              [{ header: [2, 3, false] }],
              ["bold", "italic", "underline"],
              ["clean"],
            ],
          },
          formats: ["bold", "italic", "underline", "header"],
        });
        quill.clipboard.dangerouslyPasteHTML(
          ensureArticleHtml(initial.current),
        );
        quill.root.setAttribute("aria-label", "文章正文");
        quill.on("text-change", handler);
      })
      .catch(() => setError("编辑器加载失败，请重新打开编辑页"));
    return () => {
      alive = false;
      quill?.off("text-change", handler);
      host.current?.replaceChildren();
    };
  }, []);
  return (
    <div className="rich-editor">
      <div ref={host} />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
