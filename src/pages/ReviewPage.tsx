import { useCallback, useEffect, useRef, useState } from "react";
import type { ReviewRating, VocabularyItem } from "../db/repo";
import { repo } from "../db";
import { extractSentence } from "../lib/anchor";
import { blockTexts } from "../lib/html";
import { ensureDict, lookupDict } from "../lib/dict";
import { byDueOrder, isDue, previewInterval, RATING_LABEL, RATING_VALUES } from "../lib/review";
import { fmtDateTime } from "../fmt";

/**
 * 每日回顾（设计方案 11.1，FSRS / ts-fsrs）：
 * 出示词条 + 语境例句 → 回忆 → 显示答案（自己的笔记 / 词典释义）→ 自评四档。
 * 「先复习后新读」：当天到期（含当天 learning step）的词全部清空为止；
 * 答错/答对但仍在当天学步的词在队列尾部再现（Anki 学习步语义）。
 */

interface QueueItem extends VocabularyItem {
  requeued?: boolean;
}

export default function ReviewPage({
  onOpenArticle,
  onReviewed,
}: {
  onOpenArticle: (articleId: string, noteId: string) => void;
  /** 每次评分后刷新导航栏到期徽章 */
  onReviewed: () => void;
}) {
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [cursor, setCursor] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [requeued, setRequeued] = useState(0);
  const [suggestMastered, setSuggestMastered] = useState<string[]>([]);
  const [sentences, setSentences] = useState<Record<string, string>>({});
  const [dictGloss, setDictGloss] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const parasCache = useRef<Map<string, Promise<string[]>>>(new Map());

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const all = await repo.listVocab();
        const due = all
          .filter((v) => v.favorite && v.status === "learning" && isDue(v.dueAt))
          .sort(byDueOrder);
        if (alive) setQueue(due);
        // 新词先到队列，词典释义作为「无笔记」答案的兜底
        void ensureDict();
      } catch (e) {
        console.error(e);
        if (alive) setError("读取失败：" + String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const current = queue && cursor < queue.length ? queue[cursor] : null;

  // 展示卡片时补算出处例句 + 词典释义兜底
  useEffect(() => {
    if (!current) return;
    setRevealed(false);
    if (sentences[current.id] !== undefined) return;
    let alive = true;
    (async () => {
      const src = current.sources[0];
      if (src) {
        let paras = parasCache.current.get(src.articleId);
        if (!paras) {
          paras = repo
            .get(src.articleId)
            .then((a) => (a ? blockTexts(a.content) : []))
            .catch(() => []);
          parasCache.current.set(src.articleId, paras);
        }
        const list = await paras;
        const sentence =
          list[src.paragraphIndex] !== undefined
            ? extractSentence(list[src.paragraphIndex], src.startOffset, src.endOffset)
            : src.selectedText;
        if (alive) setSentences((prev) => ({ ...prev, [current.id]: sentence }));
      }
      const gloss = lookupDict(current.term)?.entry.translation;
      if (alive && gloss) setDictGloss((prev) => ({ ...prev, [current.term]: gloss }));
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);

  const rate = useCallback(
    async (rating: ReviewRating) => {
      if (!current) return;
      setError("");
      try {
        const { reviewCard } = await import("../lib/review");
        const outcome = reviewCard(current.fsrsCard, rating);
        await repo.reviewVocab(current.id, rating);
        if (outcome.suggestMastered) setSuggestMastered((prev) => [...new Set([...prev, current.id])]);
        if (outcome.intervalDays === 0) {
          // 当天稍后到期（忘记 / learning step）：队列尾部再现
          setQueue((q) => (q ? [...q, { ...current, fsrsCard: outcome.cardJson, dueAt: outcome.dueAt, requeued: true }] : q));
          setRequeued((n) => n + 1);
        }
        setDone((n) => n + 1);
        onReviewed();
        setCursor((c) => c + 1);
      } catch (e) {
        console.error(e);
        setError("保存复习结果失败：" + String(e));
      }
    },
    [current, onReviewed]
  );

  // 键盘：空格/回车显示答案，1-4 评分
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!current) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setRevealed(true);
        return;
      }
      const n = Number(e.key);
      if (revealed && n >= 1 && n <= 4) {
        e.preventDefault();
        void rate(n as ReviewRating);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [current, revealed, rate]);

  if (error) {
    return (
      <div className="main-inner">
        <h2 className="page-h2">每日回顾</h2>
        <p className="form-error">{error}</p>
      </div>
    );
  }

  if (!queue) {
    return (
      <div className="main-inner">
        <h2 className="page-h2">每日回顾</h2>
        <p className="page-sub">加载中…</p>
      </div>
    );
  }

  // ===== 会话结束 / 无到期 =====
  if (!current) {
    return (
      <div className="main-inner">
        <h2 className="page-h2">每日回顾</h2>
        {done === 0 ? <EmptyToday /> : (
          <div className="empty">
            <div className="empty-icon">🌸</div>
            <h3>今日回顾完成！</h3>
            <p>
              共复习 {done} 张卡片{requeued > 0 ? ` · 其中 ${requeued} 张稍后当天会再现` : ""}。
              <br />
              记忆已稳定的词（间隔 ≥30 天）可在词汇库标为「已掌握」。
            </p>
          </div>
        )}
      </div>
    );
  }

  // ===== 复习卡片 =====
  const src = current.sources[0];
  const sentence = sentences[current.id];
  const notes = current.sources.map((s) => s.noteText.trim()).filter((t) => t !== "");
  const gloss = dictGloss[current.term];
  const answered = notes.length > 0 || !!gloss;

  return (
    <div className="main-inner review-inner">
      <div className="review-head">
        <h2 className="page-h2">每日回顾</h2>
        <span className="review-progress">
          {cursor + 1} / {queue.length} · 已完成 {done}
        </span>
      </div>
      <p className="page-sub">先回忆，再看答案；评分决定下次出现的时间（快捷键：空格显示 · 1-4 评分）</p>

      <div className="review-card">
        <div className="review-term">{current.term}</div>
        {sentence !== undefined && (
          <div className="review-sentence">
            {sentence}
            {src && (
              <button
                className="review-src"
                title="跳转正文出处"
                onClick={() => onOpenArticle(src.articleId, src.noteId)}
              >
                出处 ↗
              </button>
            )}
          </div>
        )}

        {revealed ? (
          <div className="review-answer">
            {notes.length === 0 && !gloss && (
              <p className="review-answer-empty">这个词还没有笔记——词典与出处如下。</p>
            )}
            {notes.map((t, i) => (
              <p key={i} className="review-note">
                <span className="review-note-tag">笔记</span>
                {t}
              </p>
            ))}
            {!notes.length && gloss && (
              <p className="review-note">
                <span className="review-note-tag">词典</span>
                {gloss}
              </p>
            )}
            {suggestMastered.includes(current.id) && (
              <p className="review-stable">🌱 记忆已稳定（间隔 ≥30 天），可在词汇库标为「已掌握」。</p>
            )}
            <div className="rating-row">
              {RATING_VALUES.map((r) => (
                <button key={r} className={"rate-btn rate-" + r} onClick={() => void rate(r)}>
                  <span className="rate-label">{RATING_LABEL[r]}</span>
                  <span className="rate-next">{previewInterval(current.fsrsCard, r)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <button className="reveal-btn" onClick={() => setRevealed(true)}>
            {answered ? "显示答案（空格）" : "想好了？点这里显示（空格）"}
          </button>
        )}
      </div>
    </div>
  );
}

/** 无到期词：展示下一次到期时间 */
function EmptyToday() {
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    repo.listVocab().then((all) => {
      if (!alive) return;
      const times = all
        .filter((v) => v.favorite && v.status === "learning" && v.dueAt)
        .map((v) => v.dueAt!)
        .sort();
      setNext(times[0] ?? null);
    }).catch(() => setNext(null));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="empty">
      <div className="empty-icon">🎉</div>
      <h3>今日没有到期词汇</h3>
      <p>
        「先复习后新读」：读完文章收录的新词会自动进入这里。
        {next && (
          <>
            <br />
            下一次复习：{fmtDateTime(next)}
          </>
        )}
      </p>
    </div>
  );
}
