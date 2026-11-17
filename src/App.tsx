import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  BookOpen,
  Library,
  Repeat2,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowUp,
} from "lucide-react";
import { repo } from "./db";
import { maybeAutoSnapshot } from "./lib/snapshots";
import { hasNavigationGuard, navigateSafely } from "./lib/navigation";
import { initializeAi } from "./lib/ai";
import { isTauri } from "./db/env";
import ErrorBoundary from "./components/ErrorBoundary";
import { APP_VERSION } from "./version";
const LibraryPage = lazy(() => import("./pages/LibraryPage"));
const ReaderPage = lazy(() => import("./pages/ReaderPage"));
const ReviewPage = lazy(() => import("./pages/ReviewPage"));
const VocabularyPage = lazy(() => import("./pages/VocabularyPage"));
const CalendarPage = lazy(() => import("./pages/CalendarPage"));
const StatsPage = lazy(() => import("./pages/StatsPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
type View =
  | { name: "library" }
  | { name: "review" }
  | {
      name: "reader";
      id: string;
      focusNoteId?: string;
      returnTo?: "library" | "review" | "vocab";
    }
  | { name: "vocab" }
  | { name: "calendar" }
  | { name: "stats" }
  | { name: "settings" };
const NAV = [
  { key: "library", label: "文章", icon: Library },
  { key: "review", label: "学习", icon: Repeat2 },
  { key: "settings", label: "设置", icon: Settings },
] as const;
const LEARNING_TABS = [
  { key: "review", label: "复习" },
  { key: "vocab", label: "词汇" },
  { key: "calendar", label: "记录" },
] as const;
export default function App() {
  const [view, setView] = useState<View>({ name: "library" }),
    [dueCount, setDueCount] = useState(0),
    [showTop, setShowTop] = useState(false),
    [notice, setNotice] = useState("");
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("reading-practice.navCollapsed") === "1",
  );
  const main = useRef<HTMLElement>(null),
    positions = useRef(new Map<string, number>()),
    readingTimer = useRef<ReturnType<typeof setTimeout>>();
  const go = useCallback(
    (next: View) => {
      void navigateSafely(() => {
        if (main.current)
          positions.current.set(view.name, main.current.scrollTop);
        setView(next);
      });
    },
    [view.name],
  );
  const refreshDue = useCallback(() => {
    void repo
      .reviewCounts()
      .then((v) => setDueCount(v.due))
      .catch(() => {});
  }, []);
  useEffect(() => {
    refreshDue();
    void initializeAi().catch((e) =>
      setNotice("AI 凭据迁移未完成：" + String(e)),
    );
    void maybeAutoSnapshot(repo);
    const refresh = () => {
      refreshDue();
      void maybeAutoSnapshot(repo);
    };
    const t = setInterval(refresh, 60000);
    window.addEventListener("rp-data", refreshDue);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener("rp-data", refreshDue);
      window.removeEventListener("focus", refresh);
    };
  }, [refreshDue]);
  useEffect(() => {
    clearTimeout(readingTimer.current);
    main.current?.scrollTo({
      top:
        view.name === "library" ? (positions.current.get("library") ?? 0) : 0,
    });
    setShowTop(false);
    refreshDue();
  }, [view, refreshDue]);
  useEffect(() => {
    function before(e: BeforeUnloadEvent) {
      if (hasNavigationGuard()) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", before);
    let alive = true,
      unlisten: (() => void) | undefined;
    if (isTauri)
      void import("@tauri-apps/api/window").then(
        async ({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          const stop = await win.onCloseRequested((e) => {
            if (hasNavigationGuard()) {
              e.preventDefault();
              void navigateSafely(() => {
                void win.destroy();
              });
            }
          });
          if (alive) unlisten = stop;
          else stop();
        },
      );
    return () => {
      alive = false;
      window.removeEventListener("beforeunload", before);
      unlisten?.();
    };
  }, []);
  function scroll() {
    const el = main.current;
    if (!el) return;
    setShowTop(el.scrollTop > 300);
    if (view.name !== "reader") return;
    const id = view.id;
    clearTimeout(readingTimer.current);
    readingTimer.current = setTimeout(() => {
      const top = el.getBoundingClientRect().top + 80;
      const paragraphs = [...el.querySelectorAll<HTMLElement>("[data-para]")];
      let index = 0;
      for (const p of paragraphs) {
        if (p.getBoundingClientRect().top <= top)
          index = Number(p.dataset.para);
      }
      void repo.markOpened(id, index).catch(() => {});
    }, 1000);
  }
  return (
    <div className={"app" + (collapsed ? " nav-collapsed" : "")}>
      <aside className="side" aria-label="主导航">
        <div className="brand">
          <BookOpen size={23} />
          <span>阅读练习</span>
        </div>
        <button
          className="nav-toggle"
          aria-label={collapsed ? "展开导航" : "收起导航"}
          onClick={() =>
            setCollapsed((v) => {
              localStorage.setItem(
                "reading-practice.navCollapsed",
                v ? "0" : "1",
              );
              return !v;
            })
          }
        >
          {collapsed ? (
            <PanelLeftOpen size={18} />
          ) : (
            <PanelLeftClose size={18} />
          )}
        </button>
        <div className="nav-group-label">学习空间</div>
        {NAV.map((n) => (
          <button
            key={n.key}
            className={
              "nav-item" +
              (view.name === n.key ||
              (n.key === "review" &&
                ["vocab", "calendar", "stats"].includes(view.name))
                ? " active"
                : "")
            }
            aria-current={
              view.name === n.key ||
              (n.key === "review" &&
                ["vocab", "calendar", "stats"].includes(view.name))
                ? "page"
                : undefined
            }
            title={n.label}
            onClick={() => go({ name: n.key })}
          >
            <n.icon size={19} aria-hidden />
            <span className="nav-label">{n.label}</span>
            {n.key === "review" && dueCount > 0 && (
              <span className="nav-badge">{dueCount}</span>
            )}
          </button>
        ))}
        <div className="side-foot">
          <span>本地优先 · 离线可读</span>
          <span>v{APP_VERSION}</span>
        </div>
      </aside>
      <main className="main" ref={main} onScroll={scroll} id="main-content">
        {notice && (
          <div className="inline-feedback error" role="alert">
            {notice}
            <button className="btn" onClick={() => setNotice("")}>
              关闭
            </button>
          </div>
        )}
        {["review", "vocab", "calendar", "stats"].includes(view.name) && (
          <nav className="learning-tabs" aria-label="学习">
            {LEARNING_TABS.map((tab) => (
              <button
                key={tab.key}
                className={
                  "btn" + (view.name === tab.key ? " btn-primary" : "")
                }
                aria-current={view.name === tab.key ? "page" : undefined}
                onClick={() => go({ name: tab.key })}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        )}
        <ErrorBoundary key={view.name}>
          <Suspense
            fallback={
              <p className="page-loading" role="status">
                正在打开学习空间…
              </p>
            }
          >
            {view.name === "library" && (
              <LibraryPage
                onOpen={(id) => go({ name: "reader", id })}
                dueCount={dueCount}
                onGoReview={() => go({ name: "review" })}
                onReady={() => {
                  const top = positions.current.get("library") ?? 0;
                  const frame = requestAnimationFrame(() =>
                    main.current?.scrollTo({ top }),
                  );
                  return () => cancelAnimationFrame(frame);
                }}
                onOpenSaved={(id) => {
                  if (main.current)
                    positions.current.set("library", main.current.scrollTop);
                  setView({ name: "reader", id });
                }}
              />
            )}
            {view.name === "reader" && (
              <ReaderPage
                key={view.id}
                id={view.id}
                focusNoteId={view.focusNoteId}
                onBack={() => go({ name: view.returnTo ?? "library" })}
                backLabel={
                  view.returnTo === "review"
                    ? "返回复习"
                    : view.returnTo === "vocab"
                      ? "返回词汇"
                      : "返回文章"
                }
                onNavigate={(id) =>
                  go({ name: "reader", id, returnTo: view.returnTo })
                }
                onOpenSettings={() => go({ name: "settings" })}
                onGoLibrary={() => go({ name: "library" })}
                onGoReview={() => go({ name: "review" })}
                dueCount={dueCount}
              />
            )}
            {view.name === "review" && (
              <ReviewPage
                onOpenArticle={(id, note) =>
                  go({
                    name: "reader",
                    id,
                    focusNoteId: note,
                    returnTo: "review",
                  })
                }
                onReviewed={refreshDue}
                onGoVocabulary={() => go({ name: "vocab" })}
              />
            )}
            {view.name === "vocab" && (
              <VocabularyPage
                onOpenArticle={(id, note) =>
                  go({
                    name: "reader",
                    id,
                    focusNoteId: note,
                    returnTo: "vocab",
                  })
                }
                onGoLibrary={() => go({ name: "library" })}
              />
            )}
            {view.name === "calendar" && (
              <>
                <CalendarPage />
                <details className="learning-details">
                  <summary>更多统计</summary>
                  <StatsPage />
                </details>
              </>
            )}
            {view.name === "stats" && <StatsPage />}
            {view.name === "settings" && <SettingsPage />}
          </Suspense>
        </ErrorBoundary>
      </main>
      {showTop && (
        <button
          className="back-top"
          aria-label="回到顶部"
          onClick={() =>
            main.current?.scrollTo({
              top: 0,
              behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                ? "auto"
                : "smooth",
            })
          }
        >
          <ArrowUp size={18} />
        </button>
      )}
    </div>
  );
}
