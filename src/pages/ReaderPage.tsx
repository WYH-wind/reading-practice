import PageHeader from "../components/PageHeader";
import {
  History,
  Download,
  Pencil,
  Trash2,
  BookMarked,
  PanelRightClose,
  PanelRightOpen,
  X,
} from "lucide-react";
import Dialog from "../components/Dialog";
import type { ArticleRevision } from "../db/repo";
import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ARTICLE_KIND_LABEL,
  type Article,
  type Note,
  type NoteStyle,
} from "../types";
import { repo } from "../db";
import { fmtDate, fmtDateTime } from "../fmt";
import { extractSentence, rangesForNote } from "../lib/anchor";
import { isArticleHeading, parseBlocks, type ArticleBlock } from "../lib/html";
import { saveBinaryFile, saveTextFile } from "../lib/fileio";
import SelectionToolbar from "../components/SelectionToolbar";
import NoteComposer from "../components/NoteComposer";
import NoteCard from "../components/NoteCard";
import DictPopup, { type DictPopupState } from "../components/DictPopup";
import ArticleEditor from "./ArticleEditor";
import { countCharactersHtml } from "../lib/html";
import AiCopilot from "../components/AiCopilot";
import { ensureDict, dictReady, lookupDict } from "../lib/dict";
import {
  buildVocabRegex,
  findVocabRanges,
  findRareRanges,
  makeRareChecker,
  paraLabels,
  paragraphNavigationGroups,
} from "../lib/highlight";
import { aiConfigured } from "../lib/ai";
import { useConfirm } from "../components/Confirm";

type ReaderMode = "study" | "view";
/** 右侧栏：笔记 / AI 双 tab，off = 收起整个右栏（正文铺满） */
import { useModalFocus } from "../components/useModalFocus";
type SideTab = "notes" | "ai" | "off";

const SIDE_KEY = "reading-practice.readerSide";

/** 从 selection 捕获的快照：后续保存/渲染都以此为据，不依赖存活选区 */
interface SelectionSnapshot {
  rect: DOMRect;
  paraIndex: number;
  endParaIndex?: number;
  start: number;
  end: number;
  text: string;
}

type ComposerState =
  | {
      mode: "create";
      rect: DOMRect;
      paraIndex: number;
      endParaIndex?: number;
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
  const el =
    node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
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

function markEl(
  bodyEl: HTMLElement | null,
  noteId: string,
): HTMLElement | null {
  return (
    bodyEl?.querySelector<HTMLElement>(`[data-note="${CSS.escape(noteId)}"]`) ??
    null
  );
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
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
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
  return {
    node: node as Text,
    start: s,
    end: e,
    rect: (rects[0] ?? range.getBoundingClientRect()) as DOMRect,
  };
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
  const nodes: { node: Text; start: number; end: number; skipped: boolean }[] =
    [];
  let acc = 0;
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const t = n as Text;
    const skipped = skipSelector
      ? !!t.parentElement?.closest(skipSelector)
      : false;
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
      if (dataset)
        for (const [k, v] of Object.entries(dataset)) span.dataset[k] = v;
      target.parentNode?.insertBefore(span, target);
      span.appendChild(target);
    }
  }
}

export default function ReaderPage({
  id,
  focusNoteId,
  onBack,
  backLabel = "返回文章",
  onNavigate,
  onOpenSettings,
  onGoLibrary,
  onGoReview,
  dueCount = 0,
}: {
  id: string;
  focusNoteId?: string;
  onBack: () => void;
  backLabel?: string;
  onNavigate?: (id: string) => void;
  onOpenSettings: () => void;
  onGoLibrary?: () => void;
  onGoReview?: () => void;
  dueCount?: number;
}) {
  const [article, setArticle] = useState<Article | null>(null);
  const [folderNames, setFolderNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    void repo
      .listFolders()
      .then((folders) => {
        if (active)
          setFolderNames(
            Object.fromEntries(folders.map((f) => [f.id, f.name])),
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [sel, setSel] = useState<SelectionSnapshot | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [card, setCard] = useState<CardState | null>(null);
  const [dict, setDict] = useState<DictPopupState | null>(null);
  const [saving, setSaving] = useState(false);
  const writeLock = useRef(false);
  const [revisions, setRevisions] = useState<ArticleRevision[] | null>(null);
  const [lastDeleted, setLastDeleted] = useState<string | null>(null);
  const renderCache = useRef(new WeakMap<HTMLElement, string>());
  const [navEdges, setNavEdges] = useState({ prev: false, next: false });
  const [readingStyle, setReadingStyle] = useState(() => ({
    font: localStorage.getItem("reading-practice.font") ?? "18",
    line: localStorage.getItem("reading-practice.line") ?? "1.8",
  }));
  const modeKey = `reading-practice.mode.${id}`;
  const [mode, setMode] = useState<ReaderMode>(() =>
    localStorage.getItem(modeKey) === "view" ? "view" : "study",
  );
  // 右侧栏（笔记 / AI 双 tab + 可整体收起）：记忆用户选择；首次按模式给默认 tab
  const [side, setSide] = useState<SideTab>(() => {
    if (window.innerWidth <= 1160) return "off";
    const saved = localStorage.getItem(SIDE_KEY);
    if (saved === "ai" && !aiConfigured()) return "notes";
    if (saved === "notes" || saved === "ai" || saved === "off") return saved;
    return "notes";
  });
  const lastSideRef = useRef<"notes" | "ai">("notes");
  const sideRef = useRef<HTMLElement>(null);
  const [drawer, setDrawer] = useState(() => window.innerWidth <= 1160);
  useEffect(() => {
    const resize = () => setDrawer(window.innerWidth <= 1160);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useModalFocus(sideRef, () => setSide("off"), drawer && side !== "off");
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
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const scrollBeforeEditing = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const focusDone = useRef(false);
  const articleIdsRef = useRef<string[]>([]);
  const [reanchor, setReanchor] = useState<{
    noteId: string;
    term: string;
  } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  // ===== v1.5 阅读体验包（设计方案 11.8）：熟悉词淡高亮 + 低频词提示 =====
  const [vocabTerms, setVocabTerms] = useState<string[]>([]);
  const [familiarOn, setFamiliarOn] = useState(
    () => localStorage.getItem("reading-practice.familiar") === "1",
  );
  const [rareOn, setRareOn] = useState(
    () => localStorage.getItem("reading-practice.rare") === "1",
  );
  const [dictTick, setDictTick] = useState(0); // 词典异步就绪后重放低频 pass

  const loadVocabTerms = useCallback(async () => {
    try {
      const items = await repo.listVocab({ sources: false });
      setVocabTerms(
        items
          .filter((v) => v.favorite && v.status !== "ignored")
          .map((v) => v.term),
      );
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    void loadVocabTerms();
    void ensureDict().then((ok) => ok && setDictTick((t) => t + 1));
    const onCfg = () => {
      setFamiliarOn(localStorage.getItem("reading-practice.familiar") === "1");
      setRareOn(localStorage.getItem("reading-practice.rare") === "1");
      setReadingStyle({
        font: localStorage.getItem("reading-practice.font") ?? "18",
        line: localStorage.getItem("reading-practice.line") ?? "1.8",
      });
    };
    window.addEventListener("rp-settings", onCfg);
    return () => window.removeEventListener("rp-settings", onCfg);
  }, [loadVocabTerms]);

  // 正文块（v1.3 HTML 块存储）：块文本即锚点坐标系
  const blocks = useMemo<ArticleBlock[]>(
    () => (article ? parseBlocks(article.content) : []),
    [article],
  );
  const paras = useMemo(() => blocks.map((b) => b.text), [blocks]);
  // 段落锚点序号跟随文章自带标号（A/B/C… 或 1/2/3…，v1.5.1）
  const labels = useMemo(() => paraLabels(paras), [paras]);
  const [compactParagraphs, setCompactParagraphs] = useState(true);
  const paragraphGroups = useMemo(
    () =>
      compactParagraphs
        ? paragraphNavigationGroups(blocks)
        : blocks.map((_, i) => [i]),
    [blocks, compactParagraphs],
  );
  const hasGroupedParagraphs = useMemo(
    () => paragraphNavigationGroups(blocks).some((group) => group.length > 1),
    [blocks],
  );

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
    setEditing(false);
    setReanchor(null);
    focusDone.current = false;
    (async () => {
      try {
        const a = await repo.get(id);
        if (!alive) return;
        if (!a) {
          setMissing(true);
          return;
        }
        const loadedNotes = await repo.listByArticle(a.id);
        if (!alive) return;
        setArticle({ ...a, lastOpenedAt: new Date().toISOString() });
        setNotes(loadedNotes);
        void repo.markOpened(a.id).catch((e) => setError(String(e)));
      } catch (e) {
        console.error(e);
        if (alive) setError("读取文章失败，请返回重试：" + String(e));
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

  useLayoutEffect(() => {
    const reader = readerRef.current,
      toolbar = toolbarRef.current;
    if (!reader || !toolbar) return;
    const measure = () => {
      reader.style.setProperty(
        "--reader-toolbar-height",
        `${toolbar.offsetHeight}px`,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [article?.id, editing]);

  useLayoutEffect(() => {
    if (editing || scrollBeforeEditing.current === null) return;
    const main = readerRef.current?.closest("main");
    if (main) main.scrollTop = scrollBeforeEditing.current;
    scrollBeforeEditing.current = null;
  }, [editing]);

  useEffect(() => {
    if (!article?.readingPosition || focusNoteId) return;
    const frame = requestAnimationFrame(() =>
      bodyRef.current
        ?.querySelector<HTMLElement>(
          `[data-para="${article.readingPosition ?? 0}"]`,
        )
        ?.scrollIntoView({ block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [article?.id]);

  // J/K 篇章导航：按日期序维护当前文章的相邻关系
  useEffect(() => {
    repo
      .list({ query: "", sort: "date" })
      .then((rows) => {
        let context: {
          folder?: string;
          query?: string;
          status?: string;
          kind?: string;
          sort?: string;
        } = {};
        try {
          context = JSON.parse(
            localStorage.getItem("reading-practice.library") ?? "{}",
          );
        } catch {}
        let visible = rows.filter(
          (a) =>
            (!context.folder ||
              context.folder === "all" ||
              (context.folder === "none"
                ? !a.folderId
                : a.folderId === context.folder)) &&
            (!context.status ||
              context.status === "all" ||
              a.status === context.status) &&
            (!context.kind ||
              context.kind === "all" ||
              a.kind === context.kind),
        );
        if (context.query) {
          const q = context.query.toLowerCase();
          visible = visible.filter((a) =>
            (
              a.title +
              " " +
              parseBlocks(a.content)
                .map((b) => b.text)
                .join(" ")
            )
              .toLowerCase()
              .includes(q),
          );
        }
        if (context.sort === "title")
          visible.sort((a, b) => a.title.localeCompare(b.title));
        if (context.sort === "recent")
          visible.sort((a, b) =>
            (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""),
          );
        articleIdsRef.current = (
          visible.some((a) => a.id === id) ? visible : rows
        ).map((r) => r.id);
        const i = articleIdsRef.current.indexOf(id);
        setNavEdges({
          prev: i > 0,
          next: i >= 0 && i < articleIdsRef.current.length - 1,
        });
      })
      .catch(console.error);
  }, [id]);

  /** 首次使用快捷键时弹出提示气泡（设计方案 4.8） */
  function runShortcut(label: string, action: () => void) {
    action();
    if (!localStorage.getItem("reading-practice.kbdhint")) {
      localStorage.setItem("reading-practice.kbdhint", "1");
      setHint(
        `刚才是快捷键 ${label}。全部：S 高亮 · N 笔记 · E 模式 · J/K 切换文章 · Esc 收起（设置页可查）`,
      );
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
      if (e.repeat || document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "Escape") {
        setSel(null);
        setCard(null);
        setDict(null);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable)
      )
        return;
      const k = e.key.toLowerCase();
      if (k === "s" && sel) {
        e.preventDefault();
        runShortcut("S（高亮选中）", highlightSelection);
      } else if (k === "n" && sel) {
        e.preventDefault();
        runShortcut("N（划线笔记）", openNoteComposer);
      } else if (k === "e") {
        e.preventDefault();
        runShortcut("E（切换学习/查看）", () =>
          setMode((m) => (m === "study" ? "view" : "study")),
        );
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
      let start = offsetInElement(
        startEl,
        range.startContainer,
        range.startOffset,
      );
      const endEl = nodeParagraph(range.endContainer);
      if (!endEl || !bodyRef.current?.contains(endEl)) {
        setSel(null);
        return;
      }
      const endParaIndex = Number(endEl.dataset.para);
      let end = offsetInElement(endEl, range.endContainer, range.endOffset);
      if (start < 0 || end < 0 || endParaIndex < paraIndex) {
        setSel(null);
        return;
      }
      const first = paraText.slice(
        start,
        endParaIndex === paraIndex ? end : undefined,
      );
      start += first.length - first.trimStart().length;
      const last = (paras[endParaIndex] ?? "").slice(
        endParaIndex === paraIndex ? start : 0,
        end,
      );
      end -= last.length - last.trimEnd().length;
      const selected =
        endParaIndex === paraIndex
          ? paraText.slice(start, end)
          : [
              paraText.slice(start),
              ...paras.slice(paraIndex + 1, endParaIndex),
              (paras[endParaIndex] ?? "").slice(0, end),
            ].join("\n\n");
      if (!selected.trim()) {
        setSel(null);
        return;
      }
      const rects = range.getClientRects();
      setSel({
        rect: rects.length > 0 ? rects[0] : range.getBoundingClientRect(),
        paraIndex,
        endParaIndex,
        start,
        end,
        text: selected,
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
    if (!fromPanel) {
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
    const el = bodyRef.current?.querySelector<HTMLElement>(
      `[data-para="${i}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.remove("para-flash");
    void el.offsetWidth;
    el.classList.add("para-flash");
    window.setTimeout(() => el.classList.remove("para-flash"), 1600);
  }

  // 词汇库「正文定位」跳转：笔记加载完成后定位闪烁一次
  useEffect(() => {
    if (!focusNoteId || focusDone.current || !article || notes.length === 0)
      return;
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
    const changed = new Set<HTMLElement>();
    const config =
      mode +
      String(familiarOn) +
      String(rareOn) +
      dictTick +
      vocabTerms.join("|");
    body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
      const i = Number(el.dataset.para),
        b = blocks[i];
      if (!b) return;
      const relevant = notes
        .filter(
          (n) =>
            n.anchorStatus === "anchored" &&
            n.paragraphIndex <= i &&
            (n.endParagraphIndex ?? n.paragraphIndex) >= i,
        )
        .map((n) => [
          n.id,
          n.style,
          n.paragraphIndex,
          n.endParagraphIndex,
          n.startOffset,
          n.endOffset,
        ]);
      const signature = b.innerHtml + config + JSON.stringify(relevant);
      if (renderCache.current.get(el) === signature) return;
      el.innerHTML = b.innerHtml;
      renderCache.current.set(el, signature);
      changed.add(el);
    });
    // 第一层：笔记标注
    for (const note of notes) {
      if (note.anchorStatus !== "anchored") continue;
      for (const range of rangesForNote(note, paras)) {
        const blockEl = body.querySelector<HTMLElement>(
          `[data-para="${range.paragraphIndex}"]`,
        );
        if (!blockEl || !changed.has(blockEl)) continue;
        wrapRangesInBlock(
          blockEl,
          [range],
          note.style === "highlight" ? "mark mark-hl" : "mark mark-ul",
          { note: note.id },
        );
      }
    }
    // 第二层：熟悉词淡高亮（Trancy 式被动曝光，跳过笔记标注）
    if (mode === "study" && familiarOn && vocabRe) {
      body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
        if (!changed.has(el)) return;
        const text = blocks[Number(el.dataset.para)]?.text ?? "";
        try {
          wrapRangesInBlock(
            el,
            findVocabRanges(text, vocabRe),
            "mark-vocab",
            undefined,
            "[data-note]",
          );
        } catch (err) {
          console.error("熟悉词渲染失败:", err);
        }
      });
    }
    // 第三层：低频词提示（Relingo 式，需词典就绪；跳过笔记与熟悉词）
    if (mode === "study" && rareOn && dictReady()) {
      const checker = makeRareChecker((w) => lookupDict(w)?.entry ?? null);
      body.querySelectorAll<HTMLElement>("[data-para]").forEach((el) => {
        if (!changed.has(el)) return;
        const text = blocks[Number(el.dataset.para)]?.text ?? "";
        try {
          wrapRangesInBlock(
            el,
            findRareRanges(text, checker),
            "mark-rare",
            undefined,
            "[data-note],.mark-vocab",
          );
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
    body
      .querySelectorAll(".mark-linked")
      .forEach((el) => el.classList.remove("mark-linked"));
    if (linked) markEl(body, linked)?.classList.add("mark-linked");
  }, [linked, notes, blocks, editing]);

  function handleBodyOver(e: React.MouseEvent) {
    const t = (e.target as Element).closest?.("[data-note]");
    if (!t || !bodyRef.current?.contains(t)) return;
    const note = notes.find((n) => n.id === t.getAttribute("data-note"));
    if (!note) return;
    if (mode === "view") linkToNote(note.id, false);
    // 高亮不做卡片交互（快速标记，无笔记内容）

    cancelClose();
    setCard({
      noteId: note.id,
      rect: t.getBoundingClientRect(),
      pinned: false,
    });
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
    if (!note) return;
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
      endParaIndex: sel.endParaIndex,
      startOffset: sel.start,
      endOffset: sel.end,
      selectedText: sel.text,
      style: "underline",
    });
    setCard(null);
  }

  async function createNote(
    style: NoteStyle,
    noteText: string,
    snap: SelectionSnapshot,
    collect = false,
  ) {
    if (!article) return;
    const paraText = paras[snap.paraIndex] ?? "";
    const ctx = {
      quotePrefix: paraText.slice(Math.max(0, snap.start - 32), snap.start),
      quoteSuffix: (paras[snap.endParaIndex ?? snap.paraIndex] ?? "").slice(
        snap.end,
        snap.end + 32,
      ),
    };
    await repo.createNote({
      articleId: article.id,
      paragraphIndex: snap.paraIndex,
      endParagraphIndex: snap.endParaIndex ?? snap.paraIndex,
      startOffset: snap.start,
      endOffset: snap.end,
      selectedText: snap.text,
      noteText,
      style,
      collect,
      ...ctx,
    });
  }

  async function highlightSelection() {
    if (!sel || writeLock.current) return;
    writeLock.current = true;
    setSaving(true);
    setError("");
    try {
      await createNote("highlight", "", sel);
      window.getSelection()?.removeAllRanges();
      await refreshNotes();
      setSel(null);
    } catch (e) {
      console.error(e);
      setError("保存高亮失败：" + String(e));
    } finally {
      setSaving(false);
      writeLock.current = false;
    }
  }

  async function saveComposer(
    noteText: string,
    collect = false,
  ): Promise<boolean> {
    if (!composer) return false;
    setSaving(true);
    setError("");
    try {
      if (composer.mode === "create") {
        await createNote(
          composer.style,
          noteText,
          {
            rect: composer.rect,
            paraIndex: composer.paraIndex,
            endParaIndex: composer.endParaIndex,
            start: composer.startOffset,
            end: composer.endOffset,
            text: composer.selectedText,
          },
          collect,
        );
      } else {
        await repo.updateNote(composer.note.id, {
          noteText,
          style: composer.note.style,
          collect,
        });
      }
      window.getSelection()?.removeAllRanges();
      await refreshNotes();
      setComposer(null);
      return true;
    } catch (e) {
      console.error(e);
      setError("保存笔记失败：" + String(e));
      return false;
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
      setLastDeleted(note.id);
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
      setLastDeleted(noteId);
      await refreshNotes();
    } catch (e) {
      console.error(e);
      setError("删除失败：" + String(e));
    }
  }

  async function toggleLearned() {
    if (!article) return;
    const learned = article.status !== "learned";
    try {
      await repo.setStatus(article.id, learned);
      setArticle({
        ...article,
        status: learned ? "learned" : "new",
        learnedAt: learned ? new Date().toISOString() : null,
      });
    } catch (e) {
      setError("保存阅读状态失败：" + String(e));
    }
  }

  function startEdit() {
    scrollBeforeEditing.current =
      readerRef.current?.closest("main")?.scrollTop ?? null;
    setSel(null);
    setCard(null);
    setDict(null);
    setEditing(true);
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
      const ctx = {
        quotePrefix: paraText.slice(Math.max(0, sel.start - 32), sel.start),
        quoteSuffix: (paras[sel.endParaIndex ?? sel.paraIndex] ?? "").slice(
          sel.end,
          sel.end + 32,
        ),
      };
      await repo.relocateNote(reanchor.noteId, {
        paragraphIndex: sel.paraIndex,
        endParagraphIndex: sel.endParaIndex ?? sel.paraIndex,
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
    lines.push(
      "",
      `> ${fmtDate(article.createdAt)} 录入 · ${countCharactersHtml(article.content).toLocaleString()} 字 · ${article.wordCount.toLocaleString()} 词 · ${anchoredNotes.length} 条笔记`,
      "",
      "## 笔记",
      "",
    );
    for (const n of anchoredNotes) {
      const paraText = paras[n.paragraphIndex] ?? "";
      const quote =
        (n.endParagraphIndex ?? n.paragraphIndex) !== n.paragraphIndex
          ? n.selectedText
          : paraText
            ? extractSentence(paraText, n.startOffset, n.endOffset)
            : "";
      lines.push(
        `- **${n.selectedText}**${n.noteText.trim() ? ` — ${n.noteText.trim()}` : "（高亮）"}`,
      );
      if (quote) lines.push(`  > ${quote}`);
      lines.push(
        `  （${n.style === "highlight" ? "高亮" : "划线笔记"} · ${fmtDateTime(n.createdAt)}）`,
        "",
      );
    }
    if (orphanNotes.length > 0) {
      lines.push("## 未定位", "");
      for (const n of orphanNotes) {
        lines.push(
          `- **${n.selectedText}**${n.noteText.trim() ? ` — ${n.noteText.trim()}` : ""}`,
          "",
        );
      }
    }
    const safeName = article.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    const result = await saveTextFile(`${safeName}-笔记.md`, lines.join("\n"));
    if (result === "saved") setError("");
  }

  async function exportArticle(format: "md" | "docx" | "pdf" | "png") {
    if (!article || exportBusy) return;
    setExportBusy(true);
    setExportError("");
    try {
      const base =
        Array.from(article.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim())
          .slice(0, 30)
          .join("") || "文章";
      const { articleMarkdown, articleDocx } =
        await import("../lib/articleExport");
      let result;
      if (format === "md")
        result = await saveTextFile(`${base}.md`, articleMarkdown(article));
      else if (format === "docx")
        result = await saveBinaryFile(
          `${base}.docx`,
          articleDocx(article),
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
      else {
        const { renderArticlePages } = await import("../lib/articleRaster");
        const output = await renderArticlePages(article, format);
        result = await saveBinaryFile(
          `${base}.${output.extension}`,
          output.bytes,
          output.mime,
        );
      }
      if (result === "saved") setExportOpen(false);
    } catch (error) {
      setExportError(
        "导出失败：" + (error instanceof Error ? error.message : String(error)),
      );
    } finally {
      setExportBusy(false);
    }
  }

  function renderBlock(b: ArticleBlock, i: number) {
    return createElement(b.tag, {
      className: "para" + (isArticleHeading(b.tag) ? " para-heading" : ""),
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
  if (!article)
    return (
      <div className="main-inner">
        {error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <button className="btn" onClick={onBack}>
              返回文章库
            </button>
          </>
        ) : (
          <p className="page-sub">加载中…</p>
        )}
      </div>
    );

  const activeNote = card
    ? (notes.find((n) => n.id === card.noteId) ?? null)
    : null;
  const anchoredNotes = notes.filter((n) => n.anchorStatus === "anchored");
  const orphanNotes = notes.filter((n) => n.anchorStatus === "orphan");
  const derived =
    article.status === "learned"
      ? "learned"
      : article.lastOpenedAt || anchoredNotes.length > 0
        ? "learning"
        : "new";
  const badgeCls =
    derived === "learned"
      ? "badge-learned"
      : derived === "learning"
        ? "badge-learning"
        : "badge-new";
  const badgeLabel =
    derived === "learned"
      ? "已完成"
      : derived === "learning"
        ? "阅读中"
        : "未开始";

  if (editing)
    return (
      <ArticleEditor
        key={article.id}
        article={article}
        onClose={() => setEditing(false)}
        onSaved={async (_savedId, _readAfterSave, keepEditing) => {
          const updated = await repo.get(id);
          if (updated) setArticle(updated);
          await refreshNotes();
          if (!keepEditing) setEditing(false);
        }}
      />
    );

  return (
    <div
      ref={readerRef}
      className={
        "main-inner reader-inner" + (mode === "view" ? " focus-mode" : "")
      }
      style={
        {
          "--reader-font": readingStyle.font + "px",
          "--reader-line": readingStyle.line,
        } as React.CSSProperties
      }
    >
      <PageHeader
        title={article.title}
        subtitle={article.subtitle}
        details={
          <div className="reader-meta">
            <span>{ARTICLE_KIND_LABEL[article.kind]}</span>
            <span>{fmtDate(article.createdAt)} 录入</span>
            {article.folderId && folderNames[article.folderId] && (
              <span>{folderNames[article.folderId]}</span>
            )}
            <span className={"badge " + badgeCls}>{badgeLabel}</span>
            <span>
              {countCharactersHtml(article.content).toLocaleString()} 字 ·{" "}
              {article.wordCount.toLocaleString()} 词
            </span>
            <button
              className="meta-btn"
              onClick={() => setSide("notes")}
              title="在右侧栏查看本文笔记列表"
            >
              {anchoredNotes.length} 条笔记
              {orphanNotes.length > 0
                ? ` · ${orphanNotes.length} 条未定位`
                : ""}
            </button>
          </div>
        }
      />
      <div
        className="workspace-dock workspace-dock-top reader-topbar"
        ref={toolbarRef}
        role="group"
        aria-label="阅读工具"
      >
        <button className="btn btn-ghost" onClick={onBack}>
          ← {backLabel}
        </button>
        <span className="reader-navbtns">
          <button
            className="btn"
            onClick={() => navArticle(-1)}
            disabled={!navEdges.prev || editing}
            title="上一篇（K）"
            aria-label="上一篇"
          >
            ‹
          </button>
          <button
            className="btn"
            onClick={() => navArticle(1)}
            disabled={!navEdges.next || editing}
            title="下一篇（J）"
            aria-label="下一篇"
          >
            ›
          </button>
        </span>
        <span className="reader-crumb" aria-hidden="true">
          {article.title}
        </span>
        <span className="spacer" />
        {!editing && (
          <>
            <span className="seg" aria-label="阅读模式">
              <button
                aria-pressed={mode === "study"}
                className={mode === "study" ? "active" : ""}
                onClick={() => setMode("study")}
              >
                精读
              </button>
              <button
                aria-pressed={mode === "view"}
                className={mode === "view" ? "active" : ""}
                onClick={() => setMode("view")}
              >
                专注
              </button>
            </span>
            <button className="btn" onClick={toggleLearned}>
              {article.status === "learned" ? "取消完成" : "标记完成"}
            </button>
            <button
              className="btn"
              onClick={toggleSide}
              title={side === "off" ? "展开笔记与 AI" : "收起笔记与 AI"}
              aria-label={side === "off" ? "展开笔记与 AI" : "收起笔记与 AI"}
              aria-expanded={side !== "off"}
            >
              {side === "off" ? (
                <>
                  <PanelRightOpen size={16} />
                  展开笔记与 AI
                </>
              ) : (
                <>
                  <PanelRightClose size={16} />
                  收起笔记与 AI
                </>
              )}
            </button>
          </>
        )}
        <details className="row-menu reader-more">
          <summary className="btn">更多</summary>
          <div className="menu-surface">
            <button
              className="btn"
              type="button"
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                setExportError("");
                setExportOpen(true);
              }}
            >
              <Download size={16} /> 导出文章
            </button>
            <button
              className="btn"
              onClick={(event) => {
                event.currentTarget.closest("details")?.removeAttribute("open");
                void repo
                  .listRevisions(id)
                  .then(setRevisions)
                  .catch((e) => setError(String(e)));
              }}
            >
              <History size={16} />
              历史
            </button>
          </div>
        </details>
        <button className="btn" onClick={startEdit} disabled={editing}>
          {editing ? (
            "编辑中"
          ) : (
            <>
              <Pencil size={16} />
              编辑
            </>
          )}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {lastDeleted && (
        <div className="inline-feedback success">
          标注已移入回收站。
          <button
            className="btn"
            onClick={() => {
              void repo
                .restore("note", lastDeleted)
                .then(refreshNotes)
                .then(() => setLastDeleted(null))
                .catch((e) => setError(String(e)));
            }}
          >
            撤销删除
          </button>
        </div>
      )}
      {reanchor && (
        <div className="reanchor-bar">
          <span>
            正在重新定位「{reanchor.term}
            」：在正文中选中它当前位置，然后点「确认定位」。
          </span>
          <button className="btn btn-ghost" onClick={() => setReanchor(null)}>
            取消
          </button>
        </div>
      )}

      {
        <div className="reader-cols">
          {mode === "study" && blocks.length > 0 && (
            <aside className="para-rail" aria-label="段落锚点">
              {hasGroupedParagraphs && (
                <button
                  className="pr-toggle"
                  onClick={() => setCompactParagraphs((v) => !v)}
                  title={
                    compactParagraphs ? "显示全部换行" : "合并中文短段索引"
                  }
                  aria-label={
                    compactParagraphs ? "显示全部换行" : "合并中文短段索引"
                  }
                >
                  {compactParagraphs ? "+" : "−"}
                </button>
              )}
              <div className="pr-list">
                {paragraphGroups.map((group, groupIndex) => {
                  const i = group[0],
                    b = blocks[i];
                  return (
                    <button
                      key={i}
                      className={
                        "pr-item" +
                        (isArticleHeading(b.tag) ? " pr-heading" : "")
                      }
                      onClick={() => scrollToPara(i)}
                      title={b.text.slice(0, 60) || "（空段落）"}
                    >
                      {paragraphGroups.length === blocks.length
                        ? (labels[i] ?? i + 1)
                        : groupIndex + 1}
                    </button>
                  );
                })}
              </div>
            </aside>
          )}
          <div className="reader-body-col">
            <div
              className="reader-body"
              ref={bodyRef}
              onMouseOver={handleBodyOver}
              onMouseOut={handleBodyOut}
              onClick={handleBodyClick}
              onDoubleClick={handleBodyDoubleClick}
            >
              {blocks.map((b, i) => {
                if (!b.list) return renderBlock(b, i);
                if (b.list.start !== i) return null;
                let end = i + 1;
                while (blocks[end]?.list === b.list) end++;
                return createElement(
                  b.list.tag,
                  { className: "reader-list", key: i },
                  blocks
                    .slice(i, end)
                    .map((item, offset) => renderBlock(item, i + offset)),
                );
              })}
            </div>
            {article.status === "learned" &&
              (onGoLibrary || (dueCount > 0 && onGoReview)) && (
                <section className="reader-complete" aria-label="阅读完成">
                  <p>
                    {dueCount > 0 && onGoReview
                      ? "本篇已完成。接下来可以返回文章，或复习已收录的词汇。"
                      : "本篇已完成。"}
                  </p>
                  {onGoLibrary && (
                    <button className="btn" onClick={onGoLibrary}>
                      返回文章列表
                    </button>
                  )}
                  {dueCount > 0 && onGoReview && (
                    <button className="btn btn-primary" onClick={onGoReview}>
                      开始复习 · {dueCount}
                    </button>
                  )}
                </section>
              )}
          </div>

          {side !== "off" && (
            <button
              className="reader-drawer-backdrop"
              aria-label="收起辅助栏"
              onClick={() => setSide("off")}
            />
          )}
          {side !== "off" && (
            <aside
              className="reader-side"
              aria-label="笔记与 AI 助手"
              ref={sideRef}
              role={drawer ? "dialog" : undefined}
              aria-modal={drawer ? true : undefined}
              tabIndex={-1}
            >
              <button
                className="drawer-close dict-icon"
                aria-label="关闭辅助栏"
                onClick={() => setSide("off")}
              >
                <X size={18} />
              </button>
              <div className="rs-tabs" role="tablist" aria-label="右侧栏面板">
                <button
                  role="tab"
                  aria-selected={side === "notes"}
                  className={"rs-tab" + (side === "notes" ? " active" : "")}
                  onClick={() => setSide("notes")}
                >
                  笔记
                  {anchoredNotes.length > 0 && (
                    <span className="rs-count">{anchoredNotes.length}</span>
                  )}
                </button>
                <button
                  role="tab"
                  aria-selected={side === "ai"}
                  className={"rs-tab" + (side === "ai" ? " active" : "")}
                  onClick={() => setSide("ai")}
                >
                  AI 助手
                </button>
              </div>

              <button
                type="button"
                className="reader-side-collapse"
                onClick={toggleSide}
                aria-label="收起笔记与 AI"
              >
                <PanelRightClose size={16} /> 收起侧栏
              </button>
              <div className="rs-pane" hidden={side !== "notes"}>
                {notes.length > 0 && (
                  <div className="rs-notes-head">
                    <span className="rs-notes-title">
                      本文笔记 · 共 {anchoredNotes.length} 条
                    </span>
                    <span className="rs-notes-actions">
                      <button
                        className="rs-note-btn"
                        onClick={exportNotesMd}
                        title="导出为 Markdown 文件"
                      >
                        ⬇ 导出
                      </button>
                    </span>
                  </div>
                )}
                <div className="rs-notes">
                  {anchoredNotes.length === 0 && orphanNotes.length === 0 ? (
                    <p className="np-empty">
                      {mode === "study"
                        ? "划选正文可写笔记或高亮；双击单词查词并加入词汇。"
                        : "专注阅读时暂停新增标注。切回精读可以记笔记和收词。"}
                    </p>
                  ) : (
                    <>
                      {anchoredNotes.map((n) => (
                        <div className="note-entry" key={n.id}>
                          <button
                            key={n.id}
                            className={
                              "np-item" +
                              (linked === n.id ? " np-item-active" : "")
                            }
                            data-panel-note={n.id}
                            onMouseEnter={() => linkToNote(n.id, true)}
                            onMouseLeave={clearLink}
                            onClick={() => locateNote(n.id)}
                          >
                            <span
                              className={
                                "np-style " +
                                (n.style === "highlight" ? "hl" : "ul")
                              }
                              aria-hidden
                            />
                            <span className="np-body">
                              <span className="np-term">{n.selectedText}</span>
                              {n.noteText.trim() !== "" && (
                                <span className="np-note">{n.noteText}</span>
                              )}
                              <span className="np-meta">
                                {fmtDateTime(n.createdAt)} ·{" "}
                                {n.style === "highlight" ? "高亮" : "划线笔记"}
                              </span>
                            </span>
                          </button>
                          <div className="note-entry-actions">
                            <button
                              className="dict-icon"
                              aria-label={"编辑标注" + n.selectedText}
                              onClick={(e) =>
                                setComposer({
                                  mode: "edit",
                                  note: n,
                                  rect: e.currentTarget.getBoundingClientRect(),
                                })
                              }
                            >
                              <Pencil size={13} />
                            </button>
                            <button
                              className="dict-icon"
                              aria-label={"收录词汇" + n.selectedText}
                              onClick={() => {
                                void repo
                                  .collectNote(n.id)
                                  .then(() => setError(""))
                                  .catch((e) => setError(String(e)));
                              }}
                            >
                              <BookMarked size={13} />
                            </button>
                            <button
                              className="dict-icon danger"
                              aria-label={"删除标注" + n.selectedText}
                              onClick={() => void deleteNoteById(n.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                      {orphanNotes.length > 0 && (
                        <div className="np-orphans">
                          <div className="rs-notes-title">
                            未定位 · {orphanNotes.length} 条
                          </div>
                          <p className="np-empty">
                            正文修改后未能重新定位的笔记。
                          </p>
                          {orphanNotes.map((n) => (
                            <div key={n.id} className="np-item np-orphan">
                              <span className="np-body">
                                <span className="np-term">
                                  {n.selectedText}
                                </span>
                                {n.noteText.trim() !== "" && (
                                  <span className="np-note">{n.noteText}</span>
                                )}
                                <span className="np-meta">
                                  {fmtDateTime(n.createdAt)}
                                </span>
                              </span>
                              <span className="np-orphan-actions">
                                <button
                                  className="np-del"
                                  onClick={() => startReanchor(n)}
                                >
                                  重新定位
                                </button>
                                <button
                                  className="np-del"
                                  onClick={() => deleteNoteById(n.id)}
                                >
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
      }

      {sel && !composer && !saving && mode === "study" && !reanchor && (
        <SelectionToolbar
          rect={sel.rect}
          text={sel.text}
          onNote={openNoteComposer}
          onHighlight={highlightSelection}
          onDefine={defineSelection}
          onAskAi={
            aiConfigured()
              ? () => {
                  const t = sel.text;
                  setSel(null);
                  askAi(t);
                }
              : undefined
          }
        />
      )}
      {sel && !composer && mode === "study" && reanchor && (
        <div className="popover sel-toolbar reanchor-toolbar">
          <span className="reanchor-label">定位到当前选区？</span>
          <button onClick={confirmReanchor}>✓ 确认定位</button>
          <button onClick={() => setSel(null)}>取消</button>
        </div>
      )}
      {composer && (
        <NoteComposer
          key={
            composer.mode === "edit"
              ? composer.note.id
              : String(composer.paraIndex) + ":" + composer.startOffset
          }
          draftKey={
            "reading-practice.noteDraft." +
            id +
            "." +
            (composer.mode === "edit"
              ? composer.note.id
              : String(composer.paraIndex) + ":" + composer.startOffset)
          }
          rect={composer.rect}
          initialText={
            composer.mode === "create"
              ? (composer.initialText ?? "")
              : composer.note.noteText
          }
          saving={saving}
          onSave={saveComposer}
          onCancel={() => setComposer(null)}
        />
      )}
      {card && activeNote && (
        <NoteCard
          note={activeNote}
          rect={card.rect}
          onEdit={editCardNote}
          onDelete={deleteCardNote}
        />
      )}
      {dict && (
        <DictPopup
          state={dict}
          canNote={mode === "study"}
          onCollect={async () => {
            if (!article) return;
            const p = paras[dict.paraIndex] ?? "";
            await repo.createNote({
              articleId: article.id,
              paragraphIndex: dict.paraIndex,
              startOffset: dict.start,
              endOffset: dict.end,
              selectedText: dict.word,
              noteText: dict.result?.entry.translation ?? "",
              style: "underline",
              quotePrefix: p.slice(Math.max(0, dict.start - 32), dict.start),
              quoteSuffix: p.slice(dict.end, dict.end + 32),
              collect: true,
            });
            await refreshNotes();
          }}
          onNote={() => noteFromDict(dict)}
          onAiNote={(text) => noteFromDict(dict, text)}
          onClose={() => setDict(null)}
        />
      )}
      {hint && <div className="kbd-hint">{hint}</div>}
      {exportOpen && (
        <Dialog
          title="导出文章"
          onClose={() => setExportOpen(false)}
          busy={exportBusy}
        >
          <p className="muted">
            以 Markdown 导出文章标题、副标题和正文，不包含标注和笔记。
          </p>
          <div className="article-export-options">
            <button
              className="btn"
              type="button"
              disabled={exportBusy}
              onClick={() => void exportArticle("md")}
            >
              Markdown · .md
            </button>
          </div>
          {exportBusy && (
            <p role="status" className="muted">
              正在生成文件…
            </p>
          )}
          {exportError && (
            <p className="form-error" role="alert">
              {exportError}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="btn btn-ghost"
              type="button"
              disabled={exportBusy}
              onClick={() => setExportOpen(false)}
            >
              关闭
            </button>
          </div>
        </Dialog>
      )}
      {revisions && (
        <Dialog title="文章修订历史" onClose={() => setRevisions(null)}>
          <p className="muted">恢复时会创建一个新修订，并重新定位所有标注。</p>
          {!revisions.length ? (
            <p>还没有历史修订。</p>
          ) : (
            revisions.map((r) => (
              <details className="revision-entry" key={r.id}>
                <summary>
                  版本 {r.revision} · {fmtDateTime(r.createdAt)} · {r.title}
                </summary>
                <div className="revision-preview">
                  {parseBlocks(r.content)
                    .map((b) => b.text)
                    .join("\n\n")}
                </div>
                <button
                  className="btn"
                  onClick={() => {
                    void (async () => {
                      if (
                        !(await confirm(
                          "恢复这个版本？当前内容会保留在历史中。",
                          "恢复版本",
                        ))
                      )
                        return;
                      try {
                        await repo.update(id, {
                          title: r.title,
                          subtitle: r.subtitle,
                          content: r.content,
                          expectedRevision: article.revision,
                        });
                        const a = await repo.get(id);
                        if (a) setArticle(a);
                        await refreshNotes();
                        setRevisions(null);
                      } catch (e) {
                        setError(String(e));
                      }
                    })();
                  }}
                >
                  恢复为新版本
                </button>
              </details>
            ))
          )}
        </Dialog>
      )}
      {dialog}
    </div>
  );
}
