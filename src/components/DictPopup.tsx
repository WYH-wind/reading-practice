import { useLayoutEffect, useRef, useState } from "react";
import type { DictResult } from "../lib/dict";
import { aiConfigured, aiExplain } from "../lib/ai";
import { speakWord } from "../lib/speech";

/**
 * 点词词典浮层（设计方案 11.2）：ECDICT mini 秒出释义 + 一键收录 + TTS + AI 详解（BYO key）。
 * 定位与划选工具条同一套 clamp/flip 规则；词典未收录时仍提供划线笔记 / 复制（有道动线兜底）。
 */
export interface DictPopupState {
  rect: DOMRect;
  word: string;
  paraIndex: number;
  start: number;
  end: number;
  /** 出处整句（extractSentence 结果，供 AI 上下文与例句展示） */
  sentence: string;
  result: DictResult | null;
}

export default function DictPopup({
  state,
  canNote,
  onNote,
  onAiNote,
  onClose,
}: {
  state: DictPopupState;
  /** 学习模式才能新建笔记（查看模式只读） */
  canNote: boolean;
  onNote: () => void;
  onAiNote: (text: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [ai, setAi] = useState<{ phase: "idle" | "loading" | "done" | "error"; text: string }>({
    phase: "idle",
    text: "",
  });
  const { result } = state;
  const entry = result?.entry ?? null;
  const hasAi = aiConfigured();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 8;
    let left = state.rect.left + state.rect.width / 2 - w / 2;
    left = Math.min(Math.max(left, margin), Math.max(margin, window.innerWidth - w - margin));
    let top = state.rect.bottom + 8;
    if (top + h > window.innerHeight - margin) top = Math.max(margin, state.rect.top - h - 8);
    setPos({ left, top });
  }, [state]);

  useLayoutEffect(() => {
    setAi({ phase: "idle", text: "" });
    setCopied(false);
  }, [state.word, state.paraIndex, state.start]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(state.word);
    } catch {
      /* 剪贴板不可用时静默 */
    }
    setCopied(true);
  }

  async function runAi() {
    setAi({ phase: "loading", text: "" });
    try {
      const text = await aiExplain(state.word, state.sentence || state.word);
      setAi({ phase: "done", text });
    } catch (e) {
      setAi({ phase: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }

  function markInSentence(): (string | JSX.Element)[] {
    const s = state.sentence;
    const needle = result?.lemma ?? state.word;
    const i = s.toLowerCase().indexOf(needle.toLowerCase());
    if (i < 0) return [s];
    return [
      s.slice(0, i),
      <mark key="m" className="dict-sent-mark">
        {s.slice(i, i + needle.length)}
      </mark>,
      s.slice(i + needle.length),
    ];
  }

  return (
    <div
      ref={ref}
      className="popover dict-pop"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="dict-head">
        <span className="dict-word">{state.word}</span>
        {entry?.phonetic && <span className="dict-phonetic">/{entry.phonetic}/</span>}
        <span className="dict-head-actions">
          <button className="dict-icon" title="朗读（本地 TTS）" onClick={() => void speakWord(state.word)}>
            🔊
          </button>
          <button className="dict-icon" title="收起（Esc）" onClick={onClose}>
            ✕
          </button>
        </span>
      </div>

      {entry ? (
        <>
          <div className="dict-tags">
            {result?.lemma && <span className="dict-tag dict-tag-form">{result.lemma} 的变形</span>}
            {entry.tags.map((t) => (
              <span key={t} className="dict-tag">
                {TAG_LABEL[t] ?? t}
              </span>
            ))}
            {entry.freq > 0 && <span className="dict-tag dict-tag-freq">词频 #{entry.freq}</span>}
          </div>
          <div className="dict-body">{entry.translation}</div>
        </>
      ) : (
        <div className="dict-body dict-miss">
          本地词典未收录。
          {!state.sentence && <span>可复制后用有道查询：划选文字 → 工具条「📋 复制」。</span>}
        </div>
      )}

      {state.sentence && (
        <div className="dict-sentence">
          <span className="dict-sentence-label">语境</span>
          {markInSentence()}
        </div>
      )}

      <div className="dict-actions">
        {canNote && (
          <button className="dict-btn dict-btn-primary" onClick={onNote}>
            ＋ 划线笔记
          </button>
        )}
        {hasAi && (
          <button className="dict-btn" onClick={runAi} disabled={ai.phase === "loading"}>
            {ai.phase === "loading" ? "AI 思考中…" : "✨ AI 详解"}
          </button>
        )}
        <button className="dict-btn" onClick={copy}>
          {copied ? "✓ 已复制" : "📋 复制"}
        </button>
      </div>

      {(ai.phase === "done" || ai.phase === "error") && (
        <div className={"dict-ai" + (ai.phase === "error" ? " dict-ai-err" : "")}>
          {ai.text}
          {ai.phase === "done" && canNote && (
            <button className="dict-btn dict-btn-primary dict-ai-save" onClick={() => onAiNote(ai.text)}>
              存为笔记
            </button>
          )}
        </div>
      )}

      {state.sentence && canNote === false && (
        <div className="dict-note-hint">查看模式只读——切回「学习」模式可添加笔记。</div>
      )}
    </div>
  );
}

const TAG_LABEL: Record<string, string> = {
  cet4: "四级",
  cet6: "六级",
  ky: "考研",
  toefl: "托福",
  ielts: "雅思",
  gk: "高考",
  zk: "中考",
  gre: "GRE",
};
