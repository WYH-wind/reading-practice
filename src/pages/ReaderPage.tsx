import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Article, Note, NoteStyle } from "../types";
import { repo } from "../db";
import { fmtDate, fmtDateTime } from "../fmt";
import { computeQuoteContext, extractSentence, relocateArticleNotes } from "../lib/anchor";
import { blockTexts, countWordsHtml, ensureArticleHtml, parseBlocks, type ArticleBlock } from "../lib/html";
import { saveTextFile } from "../lib/fileio";
import SelectionToolbar from "../components/SelectionToolbar";
import NoteComposer from "../components/NoteComposer";
import NoteCard from "../components/NoteCard";
import DictPopup, { type DictPopupState } from "../components/DictPopup";
import RichEditor from "../components/RichEditor";
import { ensureDict, lookupDict } from "../lib/dict";
import { useConfirm } from "../components/Confirm";

type ReaderMode = "study" | "view";

/** 从 selection 捕获的快照：后续保存/渲染都以此为据，不依赖存活选区 */
interface SelectionSnapshot {
  rect: DOMRect;
  paraIndex: number;
  start: number;
  end: number;
  text: string;
}

type ComposerState =
  | {
      mode: "create";
      rect: DOMRect;
      paraIndex: number;
      startOffset: number;
      endOffset: number;
      selectedText: string;
      style: NoteStyle;
      /** 词典释义 / AI 详解预填（用户可改后保存） */
      initialText?: string;
    }
  | { mode: "edit"; note: Note; rect: DOMRect };

interface CardState {
  noteId: string;
  rect: DOMRect;
  pinned: boolean;
}

function nodeParagraph(node: Node): HTMLElement | null {
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  return el?.closest?.(".para") ?? null;
}

/** 节点边界相对段落元素的字符偏移（与存储的段内偏移同一坐标系） */
function offsetInElement(el: HTMLElement, node: Node, offset: number): number {
  if (!el.contains(node)) return -1;
  const r = document.createRange();
  r.selectNodeContents(el);
  try {
    r.setEnd(node, offset);
  } catch {
    return -1;
  }
  return r.toString().length;
}

function markEl(bodyEl: HTMLElement | null, noteId: string): HTMLElement | null {
  return bodyEl?.querySelector<HTMLElement>(`[data-note="${CSS.escape(noteId)}"]`) ?? null;
}

const WORD_CHARS = /[A-Za-z'’-]/;
const LETTER = /[A-Za-z]/;

interface WordHit {
  node: Text;
  start: number;
  end: number;
  rect: DOMRect;
}

/** 光标处提取英文单词（点词释义，设计方案 11.2）：WebKit caretRangeFromPoint / 标准 caretPositionFromPoint */
function wordAtPoint(x: number, y: number): WordHit | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  } else if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) {
      node = p.offsetNode;
      offset = p.offset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const text = (node as Text).data;
  let s = Math.min(offset, text.length);
  let e = s;
  while (s > 0 && WORD_CHARS.test(text[s - 1]!)) s--;
  while (e < text.length && WORD_CHARS.test(text[e]!)) e++;
  while (s < e && !LETTER.test(text[s]!)) s++;
  while (e > s && !LETTER.test(text[e - 1]!)) e--;
  if (e - s < 1) return null;
  const range = document.createRange();
  range.setStart(node, s);
  range.setEnd(node, e);
  const rects = range.getClientRects();
  return { node: node as Text, start: s, end: e, rect: (rects[0] ?? range.getBoundingClientRect()) as DOMRect };
}

/** 把块的纯文本区间包裹为标注 span（富文本块内保留 <strong>/<em> 等行内标签） */
function wrapMarksInBlock(blockEl: HTMLElement, start: number, end: number, note: Note): void {
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number; end: number }[] = [];
  let acc = 0;
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const t = n as Text;
    nodes.push({ node: t, start: acc, end: acc + t.data.length });
    acc += t.data.length;
  }
  const cls = note.style === "highlight" ? "mark mark-hl" : "mark mark-ul";
  // 倒序处理：分割靠后的文本节点不影响靠前节点的偏移
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { node, start: ns, end: ne } = nodes[i];
    if (ne <= start || ns >= end) continue;
    const from = Math.max(0, start - ns);
    const to = Math.min(node.data.length, end - ns);
    // 先切尾部（丢弃），再从 from 切出中段 [from, to)
    if (to < node.data.length) node.splitText(to);
    const target = from > 0 ? node.splitText(from) : node;
    const span = document.createElement("span");
    span.className = cls;
    span.dataset.note = note.id;
    target.parentNode?.insertBefore(span, target);
    span.appendChild(target);
  }
}

export default function ReaderPage({
  id,
  focusNoteId,
  onBack,
  onNavigate,
}: {
  id: string;
  focusNoteId?: string;
  onBack: () => void;
  onNavigate?: (id: string) => void;
}) {
  const [article, setArticle] = useState<Article | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [sel, setSel] = useState<SelectionSnapshot | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [card, setCard] = useState<CardState | null>(null);
  const [dict, setDict] = useState<DictPopupState | null>(null);
  const [saving, setSaving] = useState(false);
  const modeKey = `reading-practice.mode.${id}`;
  const [mode, setMode] = useState<ReaderMode>(() =>
    localStorage.getItem(modeKey) === "view" ? "view" : "study"
  );
  const [linked, setLinked] = useState<string | null>(null); // 查看模式双向联动高亮
  const linkedRef = useRef<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSubtitle, setEditSubtitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const focusDone = useRef(false);
  const articleIdsRef = useRef<string[]>([]);
  const [reanchor, setReanchor] = useState<{ noteId: string; term: string } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  // 正文块（v1.3 HTML 块存储）：块文本即锚点坐标系
  const blocks = useMemo<ArticleBlock[]>(() => (article ? parseBlocks(article.content) : []), [article]);
  const paras = useMemo(() => blocks.map((b) => b.text), [blocks]);

  useEffect(() => {
    localStorage.setItem(modeKey, mode);
  }, [modeKey, mode]);

  useEffect(() => {
    let alive = true;
    setMissing(false);
    setArticle(null);
    setNotes([]);
    setSel(null);
    setCard(null);
    setComposer(null);
    setDict(null);
    setError("");
    focusDone.current = false;
    (async () => {
      try {
        const a = await repo.get(id);
        if (!alive) return;
        if (!a) {
          setMissing(true);
          return;
        }
        setArticle(a);
        setNotes(await repo.listByArticle(a.id));
      } catch (e) {
        console.error(e);
        if (alive) setMissing(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  const refreshNotes = useCallback(async () => {
    if (!article) return;
    setNotes(await repo.listByArticle(article.id));
  }, [article]);

  // J/K 篇章导航：按日期序维护当前文章的相邻关系
  useEffect(() => {
    repo
      .list({ query: "", sort: "date" })
      .then((rows) => {
        articleIdsRef.current = rows.map((r) => r.id);
      })
      .catch(console.error);
  }, [id]);

  /** 首次使用快捷键时弹出提示气泡（设计方案 4.8） */
  function runShortcut(label: string, action: () => void) {
    action();
    if (!localStorage.getItem("reading-practice.kbdhint")) {
      localStorage.setItem("reading-practice.kbdhint", "1");
      setHint(`刚才是快捷键 ${label}。全部：S 高亮 · N 笔记 · E 面板 · J/K 切换文章 · Esc 收起（设置页可查）`);
      window.setTimeout(() => setHint(null), 5000);
    }
  }

  function navArticle(dir: 1 | -1) {
    const ids = articleIdsRef.current;
    const idx = ids.indexOf(id);
    if (idx < 0) return;
    const next = ids[idx + dir];
    if (next && onNavigate) {
      setSel(null);
      setCard(null);
      onNavigate(next);
    }
  }

  // 阅读页快捷键（设计方案 4.8）：单键、无修饰键；输入框聚焦时忽略
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setSel(null);
        setCard(null);
        setComposer(null);
        setDict(null);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "s" && sel) {
        e.preventDefault();
        runShortcut("S（高亮选中）", highlightSelection);
      } else if (k === "n" && sel) {
        e.preventDefault();
        runShortcut("N（划线笔记）", openNoteComposer);
      } else if (k === "e") {
        e.preventDefault();
        runShortcut("E（切换学习/查看）", () => setMode((m) => (m === "study" ? "view" : "study")));
      } else if (k === "j" || k === "k") {
        e.preventDefault();
        navArticle(k === "j" ? 1 : -1);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, sel, onNavigate]);

  // 划选监听（设计方案 4.2）：selectionchange 捕获选区快照
  useEffect(() => {
    function onSelChange() {
      if (composer) return; // 输入笔记中：忽略选区变化
      if (mode === "view") return; // 查看模式只读，不新建标注
      const s = document.getSelection();
      if (!s || s.rangeCount === 0 || s.isCollapsed) {
        setSel(null);
        return;
      }
      const range = s.getRangeAt(0);
      const startEl = nodeParagraph(range.startContainer);
      if (!startEl || !bodyRef.current?.contains(startEl)) {
        setSel(null);
        return;
      }
      const paraIndex = Number(startEl.dataset.para);
      const paraText = paras[paraIndex];
      if (Number.isNaN(paraIndex) || paraText === undefined) {
        setSel(null);
        return;
      }
      let start = offsetInElement(startEl, range.startContainer, range.startOffset);
      // 跨段选择暂锚定在起始段内（数据模型为段内偏移）
      const endEl = nodeParagraph(range.endContainer);
      let end = endEl === startEl ? offsetInElement(startEl, range.endContainer, range.endOffset) : paraText.length;
      if (start < 0 || end < 0) {
        setSel(null);
        return;
      }
      // 去掉选区首尾空白，避免标注带着悬空空格
      const raw = paraText.slice(start, end);
      start += raw.length - raw.trimStart().length;
      end -= raw.length - raw.trimEnd().length;
      if (end <= start) {
        setSel(null);
        return;
      }
      const rects = range.getClientRects();
      setSel({
        rect: rects.length > 0 ? rects[0] : range.getBoundingClientRect(),
        paraIndex,
        start,
        end,
        text: paraText.slice(start, end),
      });
    }
    document.addEventListener("selectionchange", onSelChange);
    return () => document.removeEventListener("selectionchange", onSelChange);
  }, [paras, composer, mode]);

  // 滚动时浮层位置失真，全部收起
  useEffect(() => {
    const onScroll = () => {
      setSel(null);
      setCard(null);
      setDict(null);
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSel(null);
        setCard(null);
        setDict(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // 点击卡片/标注以外区域：收起钉住的卡片
  useEffect(() => {
    if (!card) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (t.closest?.(".note-card") || t.closest?.("[data-note]")) return;
      setCard(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [card]);

  function cancelClose() {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setCard((c) => (c && !c.pinned ? null : c));
      closeTimer.current = null;
    }, 250);
  }

  /** 查看模式双向联动（设计方案 4.3）：hover 一侧 → 另一侧同步高亮 + 滚动 */
  function linkToNote(noteId: string, fromPanel: boolean) {
    if (linkedRef.current === noteId) return;
    linkedRef.current = noteId;
    setLinked(noteId);
    if (fromPanel) {
      markEl(bodyRef.current, noteId)?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      document
        .querySelector(`[data-panel-note="${CSS.escape(noteId)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function clearLink() {
    if (linkedRef.current === null) return;
    linkedRef.current = null;
    setLinked(null);
  }

  /** 定位并闪烁（点击列表面板项 / 词汇库跳转） */
  function locateNote(noteId: string) {
    const el = markEl(bodyRef.current, noteId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("mark-flash");
    void el.offsetWidth; // 重置动画
    el.classList.add("mark-flash");
    window.setTimeout(() => el.classList.remove("mark-flash"), 1400);
  }

  /** 段落锚点跳转（左侧栏） */
  function scrollToPara(i: number) {
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-para="${i}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.remove("mark-flash");
    void el.offsetWidth;
    el.classList.add("mark-flash");
    window.setTimeout(() => el.classList.remove("mark-flash"), 1400);
  }

  // 词汇库「正文定位」跳转：笔记加载完成后定位闪烁一次
  useEffect(() => {
    if (!focusNoteId || focusDone.current || !article || notes.length === 0) return;
    focusDone.current = true;
    const t = window.setTimeout(() => locateNote(focusNoteId), 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNoteId, article, notes]);

  // 标注叠加（v1.3 富文本块）：React 渲染干净的块，标注 span 在 DOM 层包裹，
  // 依赖变化（笔记/正文/模式/编辑态）后重放
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || editing) return;
    for (const note of notes) {
      if (note.anchorStatus !== "anchored") continue;
      const blockEl = body.querySelector<HTMLElement>(`[data-para="${note.paragraphIndex}"]`);
      if (!blockEl) continue;
      try {
        wrapMarksInBlock(blockEl, note.startOffset, note.endOffset, note);
      } catch (err) {
        // 单条标注渲染失败不拖垮整页
        console.error("标注渲染失败，已跳过:", note.id, err);
      }
    }
  }, [notes, blocks, editing, mode]);

  // 联动高亮：直接在 DOM 标注 span 上切换 class（标注不在 React 树内）
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.querySelectorAll(".mark-linked").forEach((el) => el.classList.remove("mark-linked"));
    if (linked) markEl(body, linked)?.classList.add("mark-linked");
  }, [linked, notes, blocks, editing]);

  function handleBodyOver(e: React.MouseEvent) {
    const t = (e.target as Element).closest?.("[data-note]");
    if (!t || !bodyRef.current?.contains(t)) return;
    const note = notes.find((n) => n.id === t.getAttribute("data-note"));
    if (!note) return;
    if (mode === "view") linkToNote(note.id, false);
    // 高亮不做卡片交互（快速标记，无笔记内容）
    if (note.style === "highlight") return;
    cancelClose();
    setCard({ noteId: note.id, rect: t.getBoundingClientRect(), pinned: false });
  }

  function handleBodyOut(e: React.MouseEvent) {
    const to = e.relatedTarget as Element | null;
    if (to?.closest?.("[data-note]") || to?.closest?.(".note-card")) return;
    if (mode === "view") clearLink();
    scheduleClose();
  }

  function handleBodyClick(e: React.MouseEvent) {
    const t = (e.target as Element).closest?.("[data-note]");
    if (!t) return; // 单击正文不查词（防误触，v1.4.1：查词改为双击）
    const note = notes.find((n) => n.id === t.getAttribute("data-note"));
    if (!note || note.style === "highlight") return;
    if (mode === "view") linkToNote(note.id, false);
    cancelClose();
    setCard({ noteId: note.id, rect: t.getBoundingClientRect(), pinned: true });
  }

  /** 双击查词（v1.4.1，防单击误触）：双击选中的单词不保留选区，避免与划选工具条叠加 */
  function handleBodyDoubleClick(e: React.MouseEvent) {
    const t = (e.target as Element).closest?.("[data-note]");
    if (t) return; // 标注保持单击卡片交互
    openDictForWord(e);
  }

  /** 双击/工具条发起的本地词典查询（设计方案 11.2） */
  function openDictForWord(e: React.MouseEvent) {
    if (editing || reanchor) return;
    const hit = wordAtPoint(e.clientX, e.clientY);
    if (!hit) return;
    const paraEl = nodeParagraph(hit.node);
    if (!paraEl || !bodyRef.current?.contains(paraEl)) return;
    const paraIndex = Number(paraEl.dataset.para);
    const paraText = paras[paraIndex];
    if (Number.isNaN(paraIndex) || paraText === undefined) return;
    const start = offsetInElement(paraEl, hit.node, hit.start);
    const end = start + (hit.end - hit.start);
    if (start < 0 || end <= start) return;
    const word = paraText.slice(start, end);
    setSel(null);
    setCard(null);
    window.getSelection()?.removeAllRanges();
    void ensureDict().then(() => {
      setDict({
        rect: hit.rect,
        word,
        paraIndex,
        start,
        end,
        sentence: extractSentence(paraText, start, end),
        result: lookupDict(word),
      });
    });
  }

  /** 划选工具条「🔍 释义」：用选区开词典浮层 */
  function defineSelection() {
    if (!sel) return;
    const paraText = paras[sel.paraIndex] ?? "";
    const snap = sel;
    void ensureDict().then(() => {
      setDict({
        rect: snap.rect,
        word: snap.text,
        paraIndex: snap.paraIndex,
        start: snap.start,
        end: snap.end,
        sentence: extractSentence(paraText, snap.start, snap.end),
        result: lookupDict(snap.text),
      });
      setSel(null);
    });
  }

  /** 词典 → 划线笔记：以词典释义（或 AI 详解）预填，保存后自动收录词汇（笔记是词汇唯一来源） */
  function noteFromDict(d: DictPopupState, initialText?: string) {
    setDict(null);
    setComposer({
      mode: "create",
      rect: d.rect,
      paraIndex: d.paraIndex,
      startOffset: d.start,
      endOffset: d.end,
      selectedText: d.word,
      style: "underline",
      initialText: initialText ?? d.result?.entry.translation ?? "",
    });
  }

  function openNoteComposer() {
    if (!sel) return;
    setComposer({
      mode: "create",
      rect: sel.rect,
      paraIndex: sel.paraIndex,
      startOffset: sel.start,
      endOffset: sel.end,
      selectedText: sel.text,
      style: "underline",
    });
    setCard(null);
  }

  async function createNote(style: NoteStyle, noteText: string, snap: SelectionSnapshot) {
    if (!article) return;
    const paraText = paras[snap.paraIndex] ?? "";
    const ctx = computeQuoteContext(paraText, snap.start, snap.end);
    await repo.createNote({
      articleId: article.id,
      paragraphIndex: snap.paraIndex,
      startOffset: snap.start,
      endOffset: snap.end,
      selectedText: snap.text,
      noteText,
      style,
      ...ctx,
    });
  }

  async function highlightSelection() {
    if (!sel) return;
    setSaving(true);
    setError("");
    try {
      await createNote("highlight", "", sel);
      await refreshNotes();
      setSel(null);
    } catch (e) {
      console.error(e);
      setError("保存高亮失败：" + String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveComposer(noteText: string) {
    if (!composer) return;
    setSaving(true);
    setError("");
    try {
      if (composer.mode === "create") {
        await createNote(
          composer.style,
          noteText,
          { rect: composer.rect, paraIndex: composer.paraIndex, start: composer.startOffset, end: composer.endOffset, text: composer.selectedText }
        );
      } else {
        await repo.updateNote(composer.note.id, { noteText, style: composer.note.style });
      }
      await refreshNotes();
      setComposer(null);
    } catch (e) {
      console.error(e);
      setError("保存笔记失败：" + String(e));
    } finally {
      setSaving(false);
    }
  }

  function editCardNote() {
    if (!card) return;
    const note = notes.find((n) => n.id === card.noteId);
    if (!note) return;
    setCard(null);
    setComposer({ mode: "edit", note, rect: card.rect });
  }

  async function deleteCardNote() {
    if (!card) return;
    const note = notes.find((n) => n.id === card.noteId);
    if (!note) return;
    if (!(await confirm("删除这条笔记？"))) return;
    try {
      await repo.removeNote(note.id);
      await refreshNotes();
    } catch (e) {
      console.error(e);
      setError("删除失败：" + String(e));
    }
    setCard(null);
  }

  async function deleteNoteById(noteId: string) {
    if (!(await confirm("删除这条笔记？"))) return;
    try {
      await repo.removeNote(noteId);
      await refreshNotes();
    } catch (e) {
      console.error(e);
      setError("删除失败：" + String(e));
    }
  }

  async function toggleLearned() {
    if (!article) return;
    const learned = article.status !== "learned";
    await repo.setStatus(article.id, learned);
    setArticle({ ...article, status: learned ? "learned" : "new", learnedAt: learned ? new Date().toISOString() : null });
  }

  /** 页内编辑（v1.3）：不离开阅读页修改标题/正文，保存后自动重定位标注 */
  function startEdit() {
    if (!article) return;
    setEditTitle(article.title);
    setEditSubtitle(article.subtitle);
    setEditContent(ensureArticleHtml(article.content));
    setSel(null);
    setCard(null);
    setEditing(true);
  }

  async function saveEdit() {
    if (!article) return;
    if (!blockTexts(editContent).join("").trim()) {
      setError("正文不能为空");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const html = ensureArticleHtml(editContent);
      const title = editTitle.trim() || blockTexts(html)[0]?.trim() || "无标题";
      await repo.update(article.id, { title, subtitle: editSubtitle, content: html });
      await relocateArticleNotes(repo, article.id, html);
      setArticle({
        ...article,
        title,
        subtitle: editSubtitle,
        content: html,
        wordCount: countWordsHtml(html),
      });
      await refreshNotes();
      setEditing(false);
    } catch (e) {
      console.error(e);
      setError("保存失败：" + String(e));
    } finally {
      setSaving(false);
    }
  }

  /** 孤儿笔记手动重定位（设计方案 6.1）：以用户新选区为准回写锚点 */
  function startReanchor(note: Note) {
    setCard(null);
    setMode("study");
    setReanchor({ noteId: note.id, term: note.selectedText });
  }

  async function confirmReanchor() {
    if (!sel || !reanchor) return;
    setError("");
    try {
      const paraText = paras[sel.paraIndex] ?? "";
      const ctx = computeQuoteContext(paraText, sel.start, sel.end);
      await repo.relocateNote(reanchor.noteId, {
        paragraphIndex: sel.paraIndex,
        startOffset: sel.start,
        endOffset: sel.end,
        selectedText: sel.text,
        ...ctx,
      });
      setReanchor(null);
      setSel(null);
      await refreshNotes();
    } catch (e) {
      console.error(e);
      setError("重新定位失败：" + String(e));
    }
  }

  /** 本文笔记导出 Markdown（设计方案 4.7） */
  async function exportNotesMd() {
    if (!article) return;
    const lines: string[] = [`# ${article.title}`];
    if (article.subtitle) lines.push(`> ${article.subtitle}`);
    lines.push("", `> ${fmtDate(article.createdAt)} 录入 · ${article.wordCount.toLocaleString()} 词 · ${anchoredNotes.length} 条笔记`, "", "## 笔记", "");
    for (const n of anchoredNotes) {
      const paraText = paras[n.paragraphIndex] ?? "";
      const quote = paraText ? extractSentence(paraText, n.startOffset, n.endOffset) : "";
      lines.push(`- **${n.selectedText}**${n.noteText.trim() ? ` — ${n.noteText.trim()}` : "（高亮）"}`);
      if (quote) lines.push(`  > ${quote}`);
      lines.push(`  （${n.style === "highlight" ? "高亮" : "划线笔记"} · ${fmtDateTime(n.createdAt)}）`, "");
    }
    if (orphanNotes.length > 0) {
      lines.push("## 未定位", "");
      for (const n of orphanNotes) {
        lines.push(`- **${n.selectedText}**${n.noteText.trim() ? ` — ${n.noteText.trim()}` : ""}`, "");
      }
    }
    const safeName = article.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    const result = await saveTextFile(`${safeName}-笔记.md`, lines.join("\n"));
    if (result === "saved") setError("");
  }

  function renderBlock(b: ArticleBlock, i: number) {
    return createElement(b.tag, {
      className: "para" + (b.tag !== "p" ? " para-heading" : ""),
      "data-para": i,
      key: i,
      dangerouslySetInnerHTML: { __html: b.innerHtml },
    });
  }

  if (missing) {
    return (
      <div className="main-inner">
        <button className="btn btn-ghost" onClick={onBack}>
          ← 返回
        </button>
        <p className="page-sub">文章不存在或已删除。</p>
      </div>
    );
  }
  if (!article) return <div className="main-inner"><p className="page-sub">加载中…</p></div>;

  const activeNote = card ? notes.find((n) => n.id === card.noteId) ?? null : null;
  const anchoredNotes = notes.filter((n) => n.anchorStatus === "anchored");
  const orphanNotes = notes.filter((n) => n.anchorStatus === "orphan");
  const derived = article.status === "learned" ? "learned" : anchoredNotes.length > 0 ? "learning" : "new";
  const badgeCls =
    derived === "learned" ? "badge-learned" : derived === "learning" ? "badge-learning" : "badge-new";
  const badgeLabel = derived === "learned" ? "已学" : derived === "learning" ? "学习中" : "未学";

  return (
    <div className="main-inner">
      <div className="reader-topbar">
        <button className="btn btn-ghost" onClick={onBack}>
          ← 返回
        </button>
        <span className="spacer" />
        {!editing && (
          <>
            <span className="seg" role="tablist" aria-label="阅读模式">
              <button className={mode === "study" ? "active" : ""} onClick={() => setMode("study")}>
                📖 学习
              </button>
              <button className={mode === "view" ? "active" : ""} onClick={() => setMode("view")}>
                🗂 查看
              </button>
            </span>
            <button className="btn" onClick={toggleLearned}>
              {article.status === "learned" ? "取消已学" : "标记已学"}
            </button>
            {anchoredNotes.length > 0 && (
              <button className="btn" onClick={exportNotesMd} title="本文笔记导出 Markdown">
                导出笔记
              </button>
            )}
          </>
        )}
        <button className="btn btn-primary" onClick={editing ? () => setEditing(false) : startEdit}>
          {editing ? "退出编辑" : "✏️ 编辑"}
        </button>
      </div>
      <div className="reader-head">
        <div className="reader-info">
          <h2 className="reader-title">{article.title}</h2>
          {article.subtitle && <div className="reader-subtitle">{article.subtitle}</div>}
          <div className="reader-meta">
            <span>{fmtDate(article.createdAt)} 录入</span>
            <span className={"badge " + badgeCls}>{badgeLabel}</span>
            <span>{article.wordCount.toLocaleString()} 词</span>
            {anchoredNotes.length > 0 && <span>{anchoredNotes.length} 条笔记</span>}
          </div>
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}
      {reanchor && (
        <div className="reanchor-bar">
          <span>
            正在重新定位「{reanchor.term}」：在正文中选中它当前位置，然后点「确认定位」。
          </span>
          <button className="btn btn-ghost" onClick={() => setReanchor(null)}>
            取消
          </button>
        </div>
      )}

      {editing ? (
        <div className="reader-editor">
          <div className="field">
            <label htmlFor="re-title">标题（留空自动取正文首段）</label>
            <input id="re-title" type="text" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="re-subtitle">副标题（可选）</label>
            <input
              id="re-subtitle"
              type="text"
              placeholder="副标题（可选）"
              value={editSubtitle}
              onChange={(e) => setEditSubtitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label>正文（回车分段 · 选中文字加粗/斜体 · 标题可作段落锚点）</label>
            <RichEditor initialHtml={editContent} onChange={setEditContent} />
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setEditing(false)} disabled={saving}>
              取消
            </button>
            <button className="btn btn-primary" onClick={saveEdit} disabled={saving}>
              {saving ? "保存中…" : "保存（自动重定位标注）"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className={"reader-cols " + (mode === "view" ? "mode-view" : "mode-study")}>
            {mode === "study" && blocks.length > 0 && (
              <aside className="para-rail" aria-label="段落锚点">
                <div className="pr-head">段落锚点</div>
                <div className="pr-list">
                  {blocks.map((b, i) => (
                    <button
                      key={i}
                      className={"pr-item" + (b.tag !== "p" ? " pr-heading" : "")}
                      onClick={() => scrollToPara(i)}
                      title={b.text.slice(0, 60) || "（空段落）"}
                    >
                      <span className="pr-idx">{b.tag === "p" ? `¶${i + 1}` : b.tag.toUpperCase()}</span>
                      <span className="pr-text">{b.text.slice(0, 20) || "（空段落）"}</span>
                    </button>
                  ))}
                </div>
              </aside>
            )}
            <div
              className="reader-body"
              ref={bodyRef}
              onMouseOver={handleBodyOver}
              onMouseOut={handleBodyOut}
              onClick={handleBodyClick}
              onDoubleClick={handleBodyDoubleClick}
            >
              {blocks.map((b, i) => renderBlock(b, i))}
            </div>

        {mode === "view" && (
          <aside className="note-panel">
            <div className="np-head">本文笔记 · 共 {anchoredNotes.length} 条</div>
            {anchoredNotes.length === 0 && (
              <p className="np-empty">还没有笔记。切回「学习」模式划选文字即可创建。</p>
            )}
            {anchoredNotes.map((n) => (
              <button
                key={n.id}
                className={"np-item" + (linked === n.id ? " np-item-active" : "")}
                data-panel-note={n.id}
                onMouseEnter={() => linkToNote(n.id, true)}
                onMouseLeave={clearLink}
                onClick={() => locateNote(n.id)}
              >
                <span className={"np-style " + (n.style === "highlight" ? "hl" : "ul")} aria-hidden />
                <span className="np-body">
                  <span className="np-term">{n.selectedText}</span>
                  {n.noteText.trim() !== "" && <span className="np-note">{n.noteText}</span>}
                  <span className="np-meta">
                    {fmtDateTime(n.createdAt)} · {n.style === "highlight" ? "高亮" : "划线笔记"}
                  </span>
                </span>
              </button>
            ))}
            {orphanNotes.length > 0 && (
              <div className="np-orphans">
                <div className="np-head">未定位 · {orphanNotes.length} 条</div>
                <p className="np-empty">正文修改后未能重新定位的笔记。</p>
                {orphanNotes.map((n) => (
                  <div key={n.id} className="np-item np-orphan">
                    <span className="np-body">
                      <span className="np-term">{n.selectedText}</span>
                      {n.noteText.trim() !== "" && <span className="np-note">{n.noteText}</span>}
                      <span className="np-meta">{fmtDateTime(n.createdAt)}</span>
                    </span>
                    <span className="np-orphan-actions">
                      <button className="np-del" onClick={() => startReanchor(n)}>
                        重新定位
                      </button>
                      <button className="np-del" onClick={() => deleteNoteById(n.id)}>
                        删除
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}
          </div>
        </>
      )}
      <p className="reader-tip">
        {mode === "study"
          ? "双击单词查词典（🔊 发音 · 一键收录）；划选文字：🔍 释义 · ✏️ 写笔记 · 🖍 高亮；左侧段落锚点可快速跳转。"
          : "查看模式：双击单词仍可查词典；hover 列表项或正文标注互相定位，点击列表项跳转闪烁。"}
      </p>

      {sel && !composer && mode === "study" && !reanchor && (
        <SelectionToolbar
          rect={sel.rect}
          text={sel.text}
          onNote={openNoteComposer}
          onHighlight={highlightSelection}
          onDefine={defineSelection}
        />
      )}
      {sel && !composer && mode === "study" && reanchor && (
        <div className="popover sel-toolbar">
          <span className="reanchor-label">定位到当前选区？</span>
          <button onClick={confirmReanchor}>✓ 确认定位</button>
          <button onClick={() => setSel(null)}>取消</button>
        </div>
      )}
      {composer && (
        <NoteComposer
          rect={composer.rect}
          initialText={composer.mode === "create" ? composer.initialText ?? "" : composer.note.noteText}
          saving={saving}
          onSave={saveComposer}
          onCancel={() => setComposer(null)}
        />
      )}
      {card && activeNote && <NoteCard note={activeNote} rect={card.rect} onEdit={editCardNote} onDelete={deleteCardNote} />}
      {dict && (
        <DictPopup
          state={dict}
          canNote={mode === "study"}
          onNote={() => noteFromDict(dict)}
          onAiNote={(text) => noteFromDict(dict, text)}
          onClose={() => setDict(null)}
        />
      )}
      {hint && <div className="kbd-hint">{hint}</div>}
      {dialog}
    </div>
  );
}
