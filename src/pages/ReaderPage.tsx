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
import AiCopilot from "../components/AiCopilot";
import { ensureDict, dictReady, lookupDict } from "../lib/dict";
import { buildVocabRegex, findVocabRanges, findRareRanges, makeRareChecker, paraLabels } from "../lib/highlight";
import { aiConfigured } from "../lib/ai";
import { useConfirm } from "../components/Confirm";

type ReaderMode = "study" | "view";
/** 右侧栏：笔记 / AI 双 tab，off = 收起整个右栏（正文铺满） */
type SideTab = "notes" | "ai" | "off";

const SIDE_KEY = "reading-practice.readerSide";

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

/**
 * 通用区间包裹：把块内纯文本区间集合包成 span（设计方案 11.8 阅读提示管线）。
 * skipSelector 命中的子树不包裹（但其文本计入偏移坐标系）——保证
 * 「笔记标注 > 熟悉词 > 低频提示」的叠加优先级：下层 pass 跳过上层已包裹区域。
 * 倒序处理：分割靠后的文本节点不影响靠前节点的偏移。
 */
function wrapRangesInBlock(
  blockEl: HTMLElement,
  ranges: { start: number; end: number }[],
  cls: string,
  dataset?: Record<string, string>,
  skipSelector?: string,
): void {
  if (ranges.length === 0) return;
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number; end: number; skipped: boolean }[] = [];
  let acc = 0;
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const t = n as Text;
    const skipped = skipSelector ? !!t.parentElement?.closest(skipSelector) : false;
    nodes.push({ node: t, start: acc, end: acc + t.data.length, skipped });
    acc += t.data.length;
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { node, start: ns, end: ne, skipped } = nodes[i];
    if (skipped) continue;
    const overlaps = ranges
      .filter((r) => r.start < ne && r.end > ns)
      .sort((a, b) => b.start - a.start);
    let rest = node;
    for (const r of overlaps) {
      const s = Math.max(r.start, ns);
      const e = Math.min(r.end, ne);
      if (e - s <= 0) continue;
      if (e - ns < rest.data.length) rest.splitText(e - ns);
      const target = s - ns > 0 ? rest.splitText(s - ns) : rest;
      const span = document.createElement("span");
      span.className = cls;
      if (dataset) for (const [k, v] of Object.entries(dataset)) span.dataset[k] = v;
      target.parentNode?.insertBefore(span, target);
      span.appendChild(target);
    }
  }
}

export default function ReaderPage({
  id,
  focusNoteId,
  onBack,
  onNavigate,
  onOpenSettings,
}: {
  id: string;
  focusNoteId?: string;
  onBack: () => void;
  onNavigate?: (id: string) => void;
  onOpenSettings: () => void;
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
  // 右侧栏（笔记 / AI 双 tab + 可整体收起）：记忆用户选择；首次按模式给默认 tab
  const [side, setSide] = useState<SideTab>(() => {
    const saved = localStorage.getItem(SIDE_KEY);
    if (saved === "notes" || saved === "ai" || saved === "off") return saved;
    return localStorage.getItem(modeKey) === "view" ? "notes" : "ai";
  });
  const lastSideRef = useRef<"notes" | "ai">("ai");
  useEffect(() => {
    localStorage.setItem(SIDE_KEY, side);
    if (side !== "off") lastSideRef.current = side;
  }, [side]);

  function toggleSide() {
    setSide((s) => (s === "off" ? lastSideRef.current : "off"));
  }

  const [copilotDraft, setCopilotDraft] = useState<string | null>(null);

  function askAi(text: string) {
    setSide("ai");
    setCopilotDraft(`请结合上下文讲解这段：\n「${text}」`);
  }

  const [linked, setLinked] = useState<string | null>(null); // 查看模式双向联动高亮
  const linkedRef = useRef<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSubtitle, setEditSubtitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editOrig, setEditOrig] = useState({ title: "", subtitle: "", bodyText: "" });
  const bodyRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const focusDone = useRef(false);
  const articleIdsRef = useRef<string[]>([]);
  const [reanchor, setReanchor] = useState<{ noteId: string; term: string } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  // ===== v1.5 阅读体验包（设计方案 11.8）：熟悉词淡高亮 + 低频词提示 =====
  const [vocabTerms, setVocabTerms] = useState<string[]>([]);
  const [familiarOn, setFamiliarOn] = useState(() => localStorage.getItem("reading-practice.familiar") !== "0");
  const [rareOn, setRareOn] = useState(() => localStorage.getItem("reading-practice.rare") === "1");
  const [dictTick, setDictTick] = useState(0); // 词典异步就绪后重放低频 pass

  const loadVocabTerms = useCallback(async () => {
    try {
      const items = await repo.listVocab();
      setVocabTerms(items.filter((v) => v.favorite && v.status !== "ignored").map((v) => v.term));
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    void loadVocabTerms();
    void ensureDict().then((ok) => ok && setDictTick((t) => t + 1));
    const onCfg = () => {
      setFamiliarOn(localStorage.getItem("reading-practice.familiar") !== "0");
      setRareOn(localStorage.getItem("reading-practice.rare") === "1");
    };
    window.addEventListener("rp-settings", onCfg);
    return () => window.removeEventListener("rp-settings", onCfg);
  }, [loadVocabTerms]);

  // 正文块（v1.3 HTML 块存储）：块文本即锚点坐标系
  const blocks = useMemo<ArticleBlock[]>(() => (article ? parseBlocks(article.content) : []), [article]);
  const paras = useMemo(() => blocks.map((b) => b.text), [blocks]);
  // 段落锚点序号跟随文章自带标号（A/B/C… 或 1/2/3…，v1.5.1）
  const labels = useMemo(() => paraLabels(paras), [paras]);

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
    void loadVocabTerms(); // 新笔记可能收录新词，同步刷新熟悉词表
  }, [article, loadVocabTerms]);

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
      setHint(`刚才是快捷键 ${label}。全部：S 高亮 · N 笔记 · E 模式 · J/K 切换文章 · Esc 收起（设置页可查）`);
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

  /** 段落锚点跳转（左侧栏）：整段颜色闪烁提示落点 */
  function scrollToPara(i: number) {
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-para="${i}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.remove("para-flash");
    void el.offsetWidth;
    el.classList.add("para-flash");
    window.setTimeout(() => el.classList.remove("para-flash"), 1600);
  }

  // 词汇库「正文定位」跳转：笔记加载完成后定位闪烁一次
  useEffect(() => {
    if (!focusNoteId || focusDone.current || !article || notes.length === 0) return;
    focusDone.current = true;
    const t = window.setTimeout(() => locateNote(focusNoteId), 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNoteId, article, notes]);

  // 标注与词汇提示叠加（v1.3 富文本块 + v1.5 阅读体验包）：
  // React 渲染干净的块，span 在 DOM 层包裹；先幂等重置再整体重放，
  // 优先级 = 笔记标注 > 熟悉词淡高亮 > 低频词提示 > 原文
  const vocabRe = useMemo(() => buildVocabRegex(vocabTerms), [vocabTerms]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || editing) return;
    // 幂等重置：React 复用 DOM 时上次生成的 span 会残留，先恢复干净块
    body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
      const b = blocks[Number(el.dataset.para)];
      if (b) el.innerHTML = b.innerHtml;
    });
    // 第一层：笔记标注
    for (const note of notes) {
      if (note.anchorStatus !== "anchored") continue;
      const blockEl = body.querySelector<HTMLElement>(`[data-para="${note.paragraphIndex}"]`);
      if (!blockEl) continue;
      try {
        wrapRangesInBlock(
          blockEl,
          [{ start: note.startOffset, end: note.endOffset }],
          note.style === "highlight" ? "mark mark-hl" : "mark mark-ul",
          { note: note.id }
        );
      } catch (err) {
        // 单条标注渲染失败不拖垮整页
        console.error("标注渲染失败，已跳过:", note.id, err);
      }
    }
    // 第二层：熟悉词淡高亮（Trancy 式被动曝光，跳过笔记标注）
    if (familiarOn && vocabRe) {
      body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
        const text = blocks[Number(el.dataset.para)]?.text ?? "";
        try {
          wrapRangesInBlock(el, findVocabRanges(text, vocabRe), "mark-vocab", undefined, "[data-note]");
        } catch (err) {
          console.error("熟悉词渲染失败:", err);
        }
      });
    }
    // 第三层：低频词提示（Relingo 式，需词典就绪；跳过笔记与熟悉词）
    if (rareOn && dictReady()) {
      const checker = makeRareChecker((w) => lookupDict(w)?.entry ?? null);
      body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
        const text = blocks[Number(el.dataset.para)]?.text ?? "";
        try {
          wrapRangesInBlock(el, findRareRanges(text, checker), "mark-rare", undefined, "[data-note],.mark-vocab");
        } catch (err) {
          console.error("低频词渲染失败:", err);
        }
      });
    }
  }, [notes, blocks, editing, mode, vocabRe, familiarOn, rareOn, dictTick]);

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
    const html = ensureArticleHtml(article.content);
    setEditTitle(article.title);
    setEditSubtitle(article.subtitle);
    setEditContent(html);
    setEditOrig({ title: article.title, subtitle: article.subtitle, bodyText: blockTexts(html).join("\n") });
    setSel(null);
    setCard(null);
    setEditing(true);
  }

  /** 编辑内容是否有改动（按可见文本比较，Quill 的格式归一不视为改动） */
  function editDirty(): boolean {
    return (
      editTitle.trim() !== editOrig.title.trim() ||
      editSubtitle.trim() !== editOrig.subtitle.trim() ||
      blockTexts(editContent).join("\n") !== editOrig.bodyText
    );
  }

  /** 退出编辑（v1.5.1 与编辑区「取消」合并为一个入口）：有改动时二次确认 */
  async function tryExitEdit() {
    if (editDirty() && !(await confirm("退出编辑将放弃未保存的修改，确定吗？", "放弃修改"))) return;
    setEditing(false);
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
    <div className="main-inner reader-inner">
      <div className="reader-topbar">
        <button className="btn btn-ghost" onClick={onBack}>
          ← 返回
        </button>
        <span className="reader-navbtns">
          <button className="btn" onClick={() => navArticle(-1)} title="上一篇（K）" aria-label="上一篇">
            ‹
          </button>
          <button className="btn" onClick={() => navArticle(1)} title="下一篇（J）" aria-label="下一篇">
            ›
          </button>
        </span>
        <span className="reader-crumb">{article.title}</span>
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
            <button className="btn" onClick={toggleSide} title="右侧栏：笔记列表 + AI 助手">
              {side === "off" ? "▤ 边栏" : "▤ 收起边栏"}
            </button>
          </>
        )}
        <button className="btn btn-primary" onClick={editing ? () => void tryExitEdit() : startEdit}>
          {editing ? "退出编辑" : "✏️ 编辑"}
        </button>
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
            <button className="btn btn-primary" onClick={saveEdit} disabled={saving}>
              {saving ? "保存中…" : "保存（自动重定位标注）"}
            </button>
          </div>
        </div>
      ) : (
        <div className="reader-cols">
          {mode === "study" && blocks.length > 0 && (
            <aside className="para-rail" aria-label="段落锚点">
              <div className="pr-list">
                {blocks.map((b, i) => (
                  <button
                    key={i}
                    className={"pr-item" + (b.tag !== "p" ? " pr-heading" : "")}
                    onClick={() => scrollToPara(i)}
                    title={b.text.slice(0, 60) || "（空段落）"}
                  >
                    {labels[i] ?? i + 1}
                  </button>
                ))}
              </div>
            </aside>
          )}
          <div className="reader-body-col">
            <div className="reader-head">
              <div className="reader-info">
                <h2 className="reader-title">{article.title}</h2>
                {article.subtitle && <div className="reader-subtitle">{article.subtitle}</div>}
                <div className="reader-meta">
                  <span>{fmtDate(article.createdAt)} 录入</span>
                  <span className={"badge " + badgeCls}>{badgeLabel}</span>
                  <span>{article.wordCount.toLocaleString()} 词</span>
                  <button
                    className="meta-btn"
                    onClick={() => setSide("notes")}
                    title="在右侧栏查看本文笔记列表"
                  >
                    {anchoredNotes.length} 条笔记
                    {orphanNotes.length > 0 ? ` · ${orphanNotes.length} 条未定位` : ""}
                  </button>
                </div>
              </div>
            </div>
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
          </div>

          {side !== "off" && (
            <aside className="reader-side" aria-label="笔记与 AI 助手">
              <div className="rs-tabs" role="tablist" aria-label="右侧栏面板">
                <button
                  role="tab"
                  aria-selected={side === "notes"}
                  className={"rs-tab" + (side === "notes" ? " active" : "")}
                  onClick={() => setSide("notes")}
                >
                  📝 笔记
                  {anchoredNotes.length > 0 && <span className="rs-count">{anchoredNotes.length}</span>}
                </button>
                <button
                  role="tab"
                  aria-selected={side === "ai"}
                  className={"rs-tab" + (side === "ai" ? " active" : "")}
                  onClick={() => setSide("ai")}
                >
                  ✨ AI 助手
                </button>
              </div>

              <div className="rs-pane" hidden={side !== "notes"}>
                {anchoredNotes.length > 0 && (
                  <div className="rs-notes-head">
                    <span className="rs-notes-title">本文笔记 · 共 {anchoredNotes.length} 条</span>
                    <span className="rs-notes-actions">
                      <button className="rs-note-btn" onClick={exportNotesMd} title="导出为 Markdown 文件">
                        ⬇ 导出
                      </button>
                    </span>
                  </div>
                )}
                <div className="rs-notes">
                  {anchoredNotes.length === 0 && orphanNotes.length === 0 ? (
                    <p className="np-empty">
                      {mode === "study"
                        ? "还没有笔记。划选正文文字可写划线笔记、🖍 高亮、🔍 释义或 🤖 问 AI；双击单词直接查词典。"
                        : "还没有笔记。切回「学习」模式划选文字即可创建。"}
                    </p>
                  ) : (
                    <>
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
                          <div className="rs-notes-title">未定位 · {orphanNotes.length} 条</div>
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
                    </>
                  )}
                </div>
              </div>

              <AiCopilot
                key={id}
                hidden={side !== "ai"}
                title={article.title}
                subtitle={article.subtitle || undefined}
                bodyText={paras.join("\n\n")}
                storageKey={`rp.ai.chat.${id}`}
                draft={copilotDraft}
                onDraftConsumed={() => setCopilotDraft(null)}
                onOpenSettings={onOpenSettings}
              />
            </aside>
          )}
        </div>
      )}

      {sel && !composer && mode === "study" && !reanchor && (
        <SelectionToolbar
          rect={sel.rect}
          text={sel.text}
          onNote={openNoteComposer}
          onHighlight={highlightSelection}
          onDefine={defineSelection}
          onAskAi={aiConfigured() ? () => { const t = sel.text; setSel(null); askAi(t); } : undefined}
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
