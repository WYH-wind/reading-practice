import { useCallback, useEffect, useRef, useState } from "react";
import LibraryPage from "./pages/LibraryPage";
import ReaderPage from "./pages/ReaderPage";
import ReviewPage from "./pages/ReviewPage";
import VocabularyPage from "./pages/VocabularyPage";
import CalendarPage from "./pages/CalendarPage";
import StatsPage from "./pages/StatsPage";
import SettingsPage from "./pages/SettingsPage";
import { repo } from "./db";
import { isDue } from "./lib/review";
import { maybeAutoSnapshot } from "./lib/snapshots";

type View =
  | { name: "library" }
  | { name: "review" }
  | { name: "reader"; id: string; focusNoteId?: string }
  | { name: "vocab" }
  | { name: "calendar" }
  | { name: "stats" }
  | { name: "settings" };

const NAV: { key: View["name"]; label: string; icon: string }[] = [
  { key: "library", label: "文章库", icon: "📚" },
  { key: "review", label: "复习", icon: "🔁" },
  { key: "vocab", label: "词汇库", icon: "🗂" },
  { key: "calendar", label: "日历", icon: "📅" },
  { key: "stats", label: "统计", icon: "📊" },
  { key: "settings", label: "设置", icon: "⚙️" },
];

export default function App() {
  const [view, setView] = useState<View>({ name: "library" });
  const [showTop, setShowTop] = useState(false);
  const [dueCount, setDueCount] = useState(0);
  const mainRef = useRef<HTMLElement>(null);

  /** 到期词数（导航徽章 + 侧栏复习卡）：启动/每次导航/复习评分后刷新 */
  const refreshDue = useCallback(() => {
    repo
      .listVocab()
      .then((vocab) =>
        setDueCount(vocab.filter((v) => v.favorite && v.status === "learning" && isDue(v.dueAt)).length)
      )
      .catch(console.error);
  }, []);

  useEffect(() => {
    refreshDue();
    void maybeAutoSnapshot(repo);
  }, [refreshDue]);

  useEffect(() => {
    refreshDue();
    mainRef.current?.scrollTo({ top: 0 });
    setShowTop(false);
  }, [view.name, refreshDue]);

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">🌸 阅读练习</div>
        {NAV.map((n) => (
          <button
            key={n.key}
            className={"nav-item" + (view.name === n.key ? " active" : "")}
            onClick={() => setView({ name: n.key } as View)}
          >
            <span className="nav-icon" aria-hidden>
              {n.icon}
            </span>
            {n.label}
            {n.key === "review" && dueCount > 0 && <span className="nav-badge">{dueCount}</span>}
          </button>
        ))}
        {dueCount > 0 ? (
          <div className="side-task">
            <div className="st-head">🌸 今日待复习</div>
            <div className="st-num">
              {dueCount}
              <span>词到期</span>
            </div>
            <button className="btn btn-primary btn-block" onClick={() => setView({ name: "review" })}>
              开始回顾
            </button>
          </div>
        ) : (
          <div className="side-task quiet">
            <div className="st-head">🌸 今日复习</div>
            <div className="st-sub">暂无到期词汇，去读一篇文章收录新词吧。</div>
          </div>
        )}
        <div className="side-foot">v1.7 · FSRS 复习 + 词典 + AI 助手</div>
      </aside>
      <main
        className="main"
        ref={mainRef}
        onScroll={(e) => setShowTop(e.currentTarget.scrollTop > 80)}
      >
        {view.name === "library" && (
          <LibraryPage
            onOpen={(id) => setView({ name: "reader", id })}
            dueCount={dueCount}
            onGoReview={() => setView({ name: "review" })}
          />
        )}
        {view.name === "review" && (
          <ReviewPage
            onOpenArticle={(articleId, noteId) => setView({ name: "reader", id: articleId, focusNoteId: noteId })}
            onReviewed={refreshDue}
          />
        )}
        {view.name === "reader" && (
          <ReaderPage
            id={view.id}
            focusNoteId={view.focusNoteId}
            onBack={() => setView({ name: "library" })}
            onNavigate={(nextId) => setView({ name: "reader", id: nextId })}
            onOpenSettings={() => setView({ name: "settings" })}
          />
        )}
        {view.name === "vocab" && (
          <VocabularyPage
            onOpenArticle={(articleId, noteId) => setView({ name: "reader", id: articleId, focusNoteId: noteId })}
            onGoLibrary={() => setView({ name: "library" })}
          />
        )}
        {view.name === "calendar" && <CalendarPage />}
        {view.name === "stats" && <StatsPage />}
        {view.name === "settings" && <SettingsPage />}
      </main>
      {showTop && (
        <button
          className="back-top"
          aria-label="回到顶部"
          title="回到顶部"
          onClick={() => mainRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
        >
          ↑
        </button>
      )}
    </div>
  );
}
