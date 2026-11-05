import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { aiChatStream, aiConfigured, type ChatMsg } from "../lib/ai";

/**
 * 阅读页右侧 AI 助手（v1.6，设计方案 11.3 的对话化扩展）：
 * 常驻侧栏聊天，自动携带本文标题与正文作上下文；模型 / Key 在设置页配置（BYO Key）。
 * 对话按文章存 localStorage（J/K 切换文章互不串扰），无 Key 时只显示配置指引。
 */

const MAX_STORED = 40; // 每篇文章最多保留的对话条数（不含系统上下文）
const MAX_BODY_CHARS = 9000; // 注入正文的字符上限，防长文撑爆上下文

function loadChat(key: string): ChatMsg[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ChatMsg =>
        !!m &&
        typeof m === "object" &&
        ((m as ChatMsg).role === "user" || (m as ChatMsg).role === "assistant") &&
        typeof (m as ChatMsg).content === "string"
    );
  } catch {
    return [];
  }
}

function saveChat(key: string, msgs: ChatMsg[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(msgs.slice(-MAX_STORED)));
  } catch {
    /* 存储满时静默放弃持久化，会话仍在内存 */
  }
}

export default function AiCopilot({
  title,
  subtitle,
  bodyText,
  storageKey,
  draft,
  onDraftConsumed,
  onClose,
  onOpenSettings,
}: {
  title: string;
  subtitle?: string;
  bodyText: string;
  storageKey: string;
  draft: string | null;
  onDraftConsumed: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => loadChat(storageKey));
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const configured = aiConfigured();

  useEffect(() => {
    if (draft === null) return;
    setInput(draft);
    onDraftConsumed();
    inputRef.current?.focus();
  }, [draft, onDraftConsumed]);

  // 新内容/流式输出时贴底
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, streamText]);

  function buildContext(): string {
    const body = bodyText.length > MAX_BODY_CHARS ? bodyText.slice(0, MAX_BODY_CHARS) + "…（后文略）" : bodyText;
    return [
      `用户正在阅读英语文章《${title}》${subtitle ? `（${subtitle}）` : ""}。正文如下：`,
      "```",
      body,
      "```",
      "你是这篇英文文章的贴身学习助手。规则：",
      "1. 用中文回答，涉及语言点时保留英文原词与原句；",
      "2. 回答紧凑，先给结论再补充解释，不寒暄、不复读长段原文；",
      "3. 用户引用片段时结合上下文解释，必要时点明本句取哪个义项。",
    ].join("\n");
  }

  async function send() {
    const text = input.trim();
    if (!text || streaming) return;
    setError("");
    setInput("");
    const history = [...msgs, { role: "user" as const, content: text }];
    setMsgs(history);
    setStreaming(true);
    setStreamText("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let acc = ""; // 流式累积（streamText 是异步 state，abort 分支里读到的是过期闭包值）
    try {
      const full = await aiChatStream(
        [{ role: "system", content: buildContext() }, ...history],
        (chunk) => {
          acc += chunk;
          setStreamText((s) => s + chunk);
        },
        ctrl.signal
      );
      const done = [...history, { role: "assistant" as const, content: full }];
      setMsgs(done);
      saveChat(storageKey, done);
    } catch (e) {
      if (ctrl.signal.aborted) {
        // 用户手动停止：保留已有流式内容为不完整回答
        if (acc.trim()) {
          const done = [...history, { role: "assistant" as const, content: acc + "…（已停止）" }];
          setMsgs(done);
          saveChat(storageKey, done);
        }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
      setStreamText("");
    }
  }

  function clearChat() {
    abortRef.current?.abort();
    setMsgs([]);
    setStreamText("");
    setError("");
    saveChat(storageKey, []);
    inputRef.current?.focus();
  }

  function onInputKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <aside className="ai-copilot" aria-label="AI 助手">
      <div className="aip-head">
        <span className="aip-title">✨ AI 助手</span>
        <span className="aip-head-actions">
          <button className="dict-icon" title="清空本篇对话" onClick={clearChat}>
            🧹
          </button>
          <button className="dict-icon" title="收起" onClick={onClose}>
            ✕
          </button>
        </span>
      </div>

      {!configured ? (
        <div className="aip-empty">
          <p>AI 助手需要在设置页配置 OpenAI 兼容端点（接口地址 · API Key · 模型）。</p>
          <p className="aip-empty-sub">不配置不影响其他功能，全部数据仍在本机。</p>
          <button className="btn btn-primary" onClick={onOpenSettings}>
            去设置页配置
          </button>
        </div>
      ) : (
        <>
          <div className="aip-list" ref={listRef}>
            {msgs.length === 0 && !streaming && (
              <div className="aip-hint">
                就本文随便问：主旨、长难句、词义辨析……也可以划选正文后点「🤖 问 AI」。
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={"aip-msg " + (m.role === "user" ? "aip-user" : "aip-ai")}>
                <span className="aip-role">{m.role === "user" ? "我" : "AI"}</span>
                <div className="aip-text">{m.content}</div>
              </div>
            ))}
            {streaming && (
              <div className="aip-msg aip-ai">
                <span className="aip-role">AI</span>
                <div className="aip-text">
                  {streamText || "思考中…"}
                  <span className="aip-cursor" />
                </div>
              </div>
            )}
          </div>
          {error && <div className="aip-error">{error}</div>}
          <div className="aip-input-row">
            <textarea
              ref={inputRef}
              className="aip-input"
              placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onInputKey}
              disabled={streaming}
            />
            {streaming ? (
              <button className="btn aip-send" onClick={() => abortRef.current?.abort()}>
                停止
              </button>
            ) : (
              <button className="btn btn-primary aip-send" onClick={() => void send()} disabled={!input.trim()}>
                发送
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
