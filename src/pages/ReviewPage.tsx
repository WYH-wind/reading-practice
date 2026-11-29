import PageHeader from "../components/PageHeader";
import { useCallback, useEffect, useRef, useState } from "react";
import { repo } from "../db";
import type { ReviewRating, VocabularyItem } from "../db/repo";
import {
  byDueOrder,
  isDue,
  isToday,
  previewInterval,
  RATING_LABEL,
  RATING_VALUES,
  cardValid,
} from "../lib/review";
import { ensureDict, lookupDict } from "../lib/dict";
import { localDateKey } from "../lib/activity";
import { fmtDateTime } from "../fmt";
import { RotateCcw, Volume2, ArrowRight, Pause } from "lucide-react";
import { speakWord } from "../lib/speech";

const SESSION = "reading-practice.review.session";
interface Session {
  date: string;
  ids: string[];
  done: number;
  terms: string[];
}
function saved(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION) ?? "null");
    return s?.date === localDateKey(new Date().toISOString()) &&
      Array.isArray(s.ids)
      ? s
      : null;
  } catch {
    return null;
  }
}
export default function ReviewPage({
  onOpenArticle,
  onReviewed,
  onGoVocabulary,
}: {
  onOpenArticle: (articleId: string, noteId: string) => void;
  onReviewed: () => void;
  onGoVocabulary?: () => void;
}) {
  const [items, setItems] = useState<VocabularyItem[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [session, setSession] = useState<Session | null>(saved),
    [revealed, setRevealed] = useState(false),
    [busy, setBusy] = useState(false),
    [clock, setClock] = useState(Date.now());
  const [gloss, setGloss] = useState(""),
    [dictLoading, setDictLoading] = useState(false),
    [answer, setAnswer] = useState(""),
    [lastLog, setLastLog] = useState<string | null>(null),
    [newToday, setNewToday] = useState(0);
  const lock = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const [v, logs] = await Promise.all([
        repo.listVocab(),
        repo.listReviewLog(),
      ]);
      setItems(v);
      setNewToday(
        new Set(
          logs
            .filter(
              (l) =>
                l.newCard &&
                !l.undoneAt &&
                localDateKey(l.reviewedAt) ===
                  localDateKey(new Date().toISOString()),
            )
            .map((l) => l.vocabId),
        ).size,
      );
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      setClock(Date.now());
      void refresh();
    }, 15000);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => {
    if (session) localStorage.setItem(SESSION, JSON.stringify(session));
    else localStorage.removeItem(SESSION);
  }, [session]);
  const enabled = items.filter(
    (v) => v.reviewEnabled !== false && v.status === "learning",
  );
  const due = enabled
    .filter((v) => v.dueAt && isDue(v.dueAt, new Date(clock)))
    .sort(byDueOrder);
  const fresh = enabled.filter((v) => !v.dueAt).sort(byDueOrder);
  const limit = Math.max(
    0,
    Number(localStorage.getItem("reading-practice.review.newLimit") ?? 10) -
      newToday,
  );
  const ready = enabled
    .filter(
      (v) => session?.ids.includes(v.id) && isDue(v.dueAt, new Date(clock)),
    )
    .sort(byDueOrder);
  const current = ready[0] ?? null;
  const waiting = enabled
    .filter(
      (v) =>
        session?.ids.includes(v.id) &&
        v.dueAt &&
        !isDue(v.dueAt, new Date(clock)) &&
        isToday(v.dueAt, new Date(clock)),
    )
    .sort(byDueOrder);
  useEffect(() => {
    setRevealed(false);
    setGloss("");
    setAnswer("");
    if (!current) return;
    let alive = true;
    setDictLoading(true);
    void ensureDict()
      .then(() => {
        if (alive) setGloss(lookupDict(current.term)?.entry.translation ?? "");
      })
      .finally(() => {
        if (alive) setDictLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [current?.id]);
  const src = current?.sources.find((s) => !s.archived) ?? current?.sources[0];
  const sentence = src?.sentence || src?.selectedText || "";
  const notes =
    current?.definition?.trim() ||
    current?.sources
      .map((s) => s.noteText.trim())
      .filter(Boolean)
      .join("\n") ||
    gloss;
  async function rate(rating: ReviewRating) {
    if (!current || lock.current || !notes || !revealed) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await repo.reviewVocab(
        current.id,
        rating,
        crypto.randomUUID(),
      );
      setLastLog(result.logId);
      setSession((s) =>
        s
          ? {
              ...s,
              done: s.done + 1,
              terms: [...new Set([...s.terms, current.id])],
            }
          : s,
      );
      setRevealed(false);
      await refresh();
      onReviewed();
      setClock(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const rateRef = useRef(rate);
  rateRef.current = rate;
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const el = document.activeElement as HTMLElement | null;
      if (
        !current ||
        busy ||
        e.repeat ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        el?.matches('input,textarea,select,[contenteditable="true"]') ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && ["1", "2", "3"].includes(e.key)) {
        e.preventDefault();
        void rateRef.current(RATING_VALUES[Number(e.key) - 1]);
      }
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [current?.id, revealed, busy]);
  async function undo() {
    if (!lastLog || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await repo.undoReview(lastLog);
      setLastLog(null);
      setSession((s) => (s ? { ...s, done: Math.max(0, s.done - 1) } : s));
      await refresh();
      onReviewed();
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function pause() {
    if (!current) return;
    try {
      await repo.updateVocab(current.id, { reviewEnabled: false });
      await refresh();
      onReviewed();
    } catch (e) {
      setError(String(e));
    }
  }
  const cloze =
    localStorage.getItem("reading-practice.review.cardMode") === "cloze";
  function question() {
    if (!cloze || !current) return sentence;
    const term = src?.selectedText || current.surface || current.term;
    const i = sentence.toLowerCase().indexOf(term.toLowerCase());
    return i < 0
      ? sentence
      : sentence.slice(0, i) + "［　　］" + sentence.slice(i + term.length);
  }
  return (
    <div className="main-inner">
      <PageHeader
        title="每日复习"
        subtitle={"先回忆，再看答案。每次评分按实际时间安排下一次复习。"}
        actions={
          lastLog && (
            <button className="btn" disabled={busy} onClick={() => void undo()}>
              <RotateCcw size={16} />
              撤销上一张
            </button>
          )
        }
      />
      <div className="review-content">
        {error && (
          <div className="inline-feedback error" role="alert">
            {error}
            <button className="btn" onClick={() => void refresh()}>
              重试
            </button>
          </div>
        )}
        {loading ? (
          <p role="status">正在读取复习资料…</p>
        ) : !session ? (
          <div className="review-start surface-card">
            <span className="eyebrow">给今天留一小段时间</span>
            <h2>
              本批可学习 {due.length + Math.min(fresh.length, limit)} 个词
            </h2>
            <p>
              到期旧词 {due.length} 个 · 新词 {Math.min(fresh.length, limit)} 个
              · 今日稍后{" "}
              {
                enabled.filter(
                  (v) => v.dueAt && !isDue(v.dueAt) && isToday(v.dueAt),
                ).length
              }{" "}
              个
            </p>
            <button
              className="btn btn-primary"
              disabled={!due.length && !Math.min(fresh.length, limit)}
              onClick={() =>
                setSession({
                  date: localDateKey(new Date().toISOString()),
                  ids: [
                    ...due.map((v) => v.id),
                    ...fresh.slice(0, limit).map((v) => v.id),
                  ],
                  done: 0,
                  terms: [],
                })
              }
            >
              开始本批次 <ArrowRight size={16} />
            </button>
            <p className="muted">
              新词每日上限可在设置中调整。没有到期时，可以继续阅读。
            </p>
            {!due.length &&
              !Math.min(fresh.length, limit) &&
              onGoVocabulary && (
                <button className="btn" onClick={onGoVocabulary}>
                  查看词汇
                </button>
              )}
          </div>
        ) : !current ? (
          <div className="review-start surface-card">
            <h2>本批次暂时完成</h2>
            <p>
              已评分 {session.done} 次，涉及 {session.terms.length} 个词。
            </p>
            {waiting[0] && (
              <p>
                还有 {waiting.length} 个词稍后到期，最近一次在{" "}
                {fmtDateTime(waiting[0].dueAt!)}。到时会自动出现在这里。
              </p>
            )}
            <button
              className="btn btn-primary"
              onClick={() => setSession(null)}
            >
              结束本批次
            </button>
          </div>
        ) : (
          <>
            <div className="review-progress" aria-live="polite">
              现在可答 {ready.length} · 稍后 {waiting.length} · 已评分{" "}
              {session.done} 次
            </div>
            <div className="review-card">
              <div className="review-term">
                {cloze && !revealed ? "回忆句中词语" : current.term}
                <button
                  className="dict-icon"
                  aria-label="朗读词语"
                  onClick={() => void speakWord(current.term)}
                >
                  <Volume2 size={18} />
                </button>
              </div>
              {!!sentence && (
                <div className="review-sentence">
                  {revealed ? sentence : question()}
                  {src && !src.archived && (
                    <button
                      className="review-src"
                      onClick={() => onOpenArticle(src.articleId, src.noteId)}
                    >
                      查看出处
                    </button>
                  )}
                  {src?.archived && <span className="badge">归档语境</span>}
                </div>
              )}
              {!cardValid(current.fsrsCard) && (
                <p className="inline-feedback">
                  这张卡的旧排程数据不完整。原始数据会保留在备份与评分日志中，本次将按新卡重新安排。
                </p>
              )}
              {revealed ? (
                <div className="review-answer">
                  {dictLoading ? (
                    <p role="status">正在读取本地词典…</p>
                  ) : notes ? (
                    <p className="review-definition">{notes}</p>
                  ) : (
                    <div>
                      <p>这张卡还没有可用答案。补充释义后再评分，或先暂停。</p>
                      <label className="sr-only" htmlFor="review-definition">
                        补充释义
                      </label>
                      <textarea
                        id="review-definition"
                        className="answer-input"
                        value={answer}
                        onChange={(e) => setAnswer(e.target.value)}
                        placeholder="写下本词在语境中的含义"
                      />
                      <button
                        className="btn"
                        disabled={!answer.trim() || busy}
                        onClick={() => {
                          void repo
                            .updateVocab(current.id, {
                              definition: answer.trim(),
                            })
                            .then(refresh)
                            .catch((e) => setError(String(e)));
                        }}
                      >
                        保存释义
                      </button>
                    </div>
                  )}
                  <div className="rating-row">
                    {RATING_VALUES.map((r, index) => (
                      <button
                        key={r}
                        className={"rate-btn rate-" + r}
                        disabled={busy || dictLoading || !notes}
                        onClick={() => void rate(r)}
                      >
                        <span>
                          {index + 1} · {RATING_LABEL[r]}
                        </span>
                        <span className="rate-next">
                          {previewInterval(
                            current.fsrsCard,
                            r,
                            new Date(clock),
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <button
                  className="reveal-btn"
                  disabled={busy}
                  onClick={() => setRevealed(true)}
                >
                  显示答案 <kbd>空格</kbd>
                </button>
              )}
              <div className="review-foot">
                <button
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => void pause().catch((e) => setError(String(e)))}
                >
                  <Pause size={14} />
                  暂停此词
                </button>
                <span className="spacer" />
                <button
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => setSession(null)}
                >
                  结束本批次
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
