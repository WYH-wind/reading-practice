import { useEffect, useRef, useState } from "react";
import {
  Bold,
  Eraser,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Underline,
  Undo2,
} from "lucide-react";
import type Quill from "quill";
import "quill/dist/quill.snow.css";
import { ensureArticleHtml } from "../lib/html";

const FORMATS = ["header", "bold", "italic", "underline", "blockquote", "list"];
const INLINE_TOOLS = [
  ["bold", "加粗", Bold],
  ["italic", "斜体", Italic],
  ["underline", "下划线", Underline],
] as const;

// Quill renders both list styles inside an OL. Save standard HTML and omit
// its editing controls, keeping the original text and its whitespace.
function editorHtml(root: HTMLElement): string {
  if (!root.querySelector("li[data-list]")) return root.innerHTML;
  const copy = root.cloneNode(true) as HTMLElement;
  for (const container of copy.querySelectorAll("ol")) {
    const replacement = document.createDocumentFragment();
    let list: HTMLElement | undefined;
    for (const item of Array.from(container.children)) {
      const tag = item.getAttribute("data-list") === "ordered" ? "ol" : "ul";
      if (list?.localName !== tag) {
        list = document.createElement(tag);
        replacement.append(list);
      }
      item.querySelector(".ql-ui")?.remove();
      item.removeAttribute("data-list");
      list.append(item);
    }
    container.replaceWith(replacement);
  }
  return copy.innerHTML;
}

export default function RichEditor({
  initialHtml,
  onChange,
  readOnly = false,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
  readOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Quill | null>(null);
  const change = useRef(onChange);
  const initial = useRef(initialHtml);
  const readOnlyRef = useRef(readOnly);
  change.current = onChange;
  readOnlyRef.current = readOnly;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [format, setFormat] = useState<Record<string, unknown>>({});
  const [history, setHistory] = useState({ undo: false, redo: false });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let alive = true;
    const updateToolbar = () => {
      const quill = editor.current;
      if (!quill) return;
      const range = quill.getSelection();
      if (range) setFormat(quill.getFormat(range));
      setHistory({
        undo: quill.history.stack.undo.length > 0,
        redo: quill.history.stack.redo.length > 0,
      });
    };
    const publish = () => {
      const quill = editor.current;
      if (quill) change.current(editorHtml(quill.root));
      // History updates during the same Quill dispatch as text-change.
      queueMicrotask(updateToolbar);
    };
    void import("quill")
      .then(({ default: Quill }) => {
        if (!alive) return;
        const node = document.createElement("div");
        element.replaceChildren(node);
        const quill = new Quill(node, {
          theme: "snow",
          placeholder: "输入或粘贴正文。",
          modules: { toolbar: false, history: { userOnly: true } },
          formats: FORMATS,
        });
        quill.clipboard.dangerouslyPasteHTML(
          ensureArticleHtml(initial.current),
        );
        quill.history.clear();
        quill.root.setAttribute("aria-label", "文章正文");
        quill.root.setAttribute("role", "textbox");
        quill.root.setAttribute("aria-multiline", "true");
        quill.enable(!readOnlyRef.current);
        editor.current = quill;
        quill.on("text-change", publish);
        quill.on("selection-change", updateToolbar);
        setReady(true);
      })
      .catch(() => setError("编辑器加载失败，请重新打开编辑页"));
    return () => {
      alive = false;
      editor.current?.off("text-change", publish);
      editor.current?.off("selection-change", updateToolbar);
      editor.current = null;
      element.replaceChildren();
    };
  }, []);

  useEffect(() => {
    editor.current?.enable(!readOnly);
  }, [readOnly]);

  function applyFormat(name: string, value?: number | string | false) {
    const quill = editor.current;
    const range = quill?.getSelection(true);
    if (!quill || !range) return;
    const current = quill.getFormat(range);
    quill.format(
      name,
      value === undefined
        ? !current[name]
        : current[name] === value
          ? false
          : value,
      "user",
    );
    setFormat(quill.getFormat());
  }

  function clearFormat() {
    const quill = editor.current;
    const range = quill?.getSelection(true);
    if (!quill || !range) return;
    if (range.length) quill.removeFormat(range.index, range.length, "user");
    else for (const name of FORMATS) quill.format(name, false, "user");
    setFormat(quill.getFormat());
  }

  return (
    <div className="rich-editor">
      <fieldset
        className="workspace-dock workspace-dock-top writer-tools"
        aria-label="正文格式"
        disabled={!ready || readOnly}
      >
        <div className="writer-tool-group">
          <button
            type="button"
            title="撤销"
            aria-label="撤销"
            disabled={!history.undo}
            onClick={() => editor.current?.history.undo()}
          >
            <Undo2 size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="重做"
            aria-label="重做"
            disabled={!history.redo}
            onClick={() => editor.current?.history.redo()}
          >
            <Redo2 size={16} aria-hidden="true" />
          </button>
        </div>
        <select
          aria-label="段落样式"
          value={typeof format.header === "number" ? format.header : ""}
          onChange={(e) =>
            applyFormat("header", Number(e.target.value) || false)
          }
        >
          <option value="">正文</option>
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <option key={level} value={level}>
              标题 {level}
            </option>
          ))}
        </select>
        <div className="writer-tool-group">
          {INLINE_TOOLS.map(([name, label, Icon]) => (
            <button
              key={name}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={Boolean(format[name])}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat(name)}
            >
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="writer-tool-group">
          <button
            type="button"
            title="项目符号列表"
            aria-label="项目符号列表"
            aria-pressed={format.list === "bullet"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyFormat("list", "bullet")}
          >
            <List size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="编号列表"
            aria-label="编号列表"
            aria-pressed={format.list === "ordered"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyFormat("list", "ordered")}
          >
            <ListOrdered size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="引用"
            aria-label="引用"
            aria-pressed={Boolean(format.blockquote)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyFormat("blockquote")}
          >
            <Quote size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            title="清除格式"
            aria-label="清除格式"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearFormat}
          >
            <Eraser size={16} aria-hidden="true" />
          </button>
        </div>
      </fieldset>
      <div ref={host} />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
