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

const NAV: { key: View["name"]; label: string }[] = [
  { key: "library", label: "文章库" },
  { key: "review", label: "复习" },
  { key: "vocab", label: "词汇库" },
  { key: "calendar", label: "日历" },
  { key: "stats", label: "统计" },
  { key: "settings", label: "设置" },
];

export default function App() {
  const [view, setView] = useState<View>({ name: "library" });
  const [showTop, setShowTop] = useState(false);
  const [dueCount, setDueCount] = useState(0);
  const mainRef = useRef<HTMLElement>(null);

  /** 到期词数（导航徽章 + 库页横幅）：启动/每次导航/复习评分后刷新 */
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
            {n.label}
            {n.key === "review" && dueCount > 0 && <span className="nav-badge">{dueCount}</span>}
          </button>
        ))}
        <div className="side-foot">v1.6 · FSRS 复习 + 词典 + AI 助手</div>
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
