import { useEffect, useState } from "react";
import {
  Download,
  Upload,
  ShieldCheck,
  Volume2,
  RotateCcw,
  Trash2,
  Sparkles,
  BookOpen,
  Database,
  Keyboard,
  Settings2,
} from "lucide-react";
import { repo } from "../db";
import { isTauri } from "../db/env";
import { saveTextFile, pickTextFile } from "../lib/fileio";
import { buildVocabCsv, parseBackup } from "../lib/backup";
import {
  aiConfig,
  setAiConfig,
  aiTestConnection,
  keyAvailable,
} from "../lib/ai";
import {
  ttsConfig,
  setTtsConfig,
  listVoices,
  speakWord,
  type VoiceOption,
} from "../lib/speech";
import {
  lastSnapshotAt,
  listSnapshots,
  manualSnapshot,
  readSnapshot,
  snapshotError,
  exportBackup,
  restoreBackup,
  captureClientData,
} from "../lib/snapshots";
import type { SnapshotInfo } from "../lib/snapshots";
import type {
  BackupData,
  ImportMode,
  ImportReport,
  TrashItem,
} from "../db/repo";
import { useConfirm } from "../components/Confirm";
import Dialog from "../components/Dialog";
import { fmtDateTime } from "../fmt";
import { diagnosticsSnapshot } from "../lib/diagnostics";
import { APP_VERSION } from "../version";
type Section = "reading" | "review" | "ai" | "data" | "about";
const SECTIONS = [
  ["reading", "阅读与显示", BookOpen],
  ["review", "复习设置", Settings2],
  ["ai", "AI 与发音", Sparkles],
  ["data", "数据与恢复", Database],
  ["about", "关于与快捷键", Keyboard],
] as const;
function stamp() {
  return new Date().toLocaleDateString("sv-SE");
}
export default function SettingsPage() {
  const [section, setSection] = useState<Section>("reading"),
    [status, setStatus] = useState<{ error: boolean; text: string } | null>(
      null,
    ),
    [busy, setBusy] = useState(false);
  const [ai, setAi] = useState(aiConfig),
    [password, setPassword] = useState(""),
    [hasKey, setHasKey] = useState(false),
    [tts, setTts] = useState(ttsConfig),
    [voices, setVoices] = useState<VoiceOption[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]),
    [trash, setTrash] = useState<TrashItem[]>([]),
    [dbPath, setDbPath] = useState("");
  const [preview, setPreview] = useState<{
    data: BackupData;
    mode: ImportMode;
    report: ImportReport;
  } | null>(null);
  const [font, setFont] = useState(() =>
      Number(localStorage.getItem("reading-practice.font") ?? 18),
    ),
    [line, setLine] = useState(() =>
      Number(localStorage.getItem("reading-practice.line") ?? 1.8),
    );
  const { confirm, dialog } = useConfirm();
  async function refresh() {
    const [sn, tr] = await Promise.all([listSnapshots(), repo.listTrash()]);
    setSnapshots(sn);
    setTrash(tr);
  }
  useEffect(() => {
    void refresh().catch((e) => setStatus({ error: true, text: String(e) }));
    void listVoices()
      .then(setVoices)
      .catch(() => {});
    void keyAvailable()
      .then(setHasKey)
      .catch(() => {});
    if (isTauri)
      void import("@tauri-apps/api/path").then(async (p) =>
        setDbPath(await p.join(await p.appConfigDir(), "reading.db")),
      );
  }, []);
  async function run(fn: () => Promise<string | void>) {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const text = await fn();
      if (text) setStatus({ error: false, text });
    } catch (e) {
      setStatus({
        error: true,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      await refresh().catch(() => {});
      setBusy(false);
    }
  }
  function flag(key: string, value: string) {
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event("rp-settings"));
  }
  async function inspect(contents: string, mode: ImportMode) {
    const data = parseBackup(contents),
      report = await repo.previewImport(data, mode);
    setPreview({ data, mode, report });
  }
  async function pickImport(mode: ImportMode) {
    await run(async () => {
      const file = await pickTextFile("备份 JSON", ["json"]);
      if (file) await inspect(file.contents, mode);
    });
  }
  async function restore() {
    if (!preview) return;
    const p = preview;
    // A restore attempt invalidates its preview, including after a partial failure.
    // A retry must inspect current data again before creating another protection point.
    setPreview(null);
    await run(async () => {
      const report = await restoreBackup(repo, p.data, p.mode);
      setAi(aiConfig());
      setTts(ttsConfig());
      setFont(Number(localStorage.getItem("reading-practice.font") ?? 18));
      setLine(Number(localStorage.getItem("reading-practice.line") ?? 1.8));
      return `恢复完成：新增 ${report.added} 条，更新 ${report.updated} 条，跳过 ${report.skipped} 条。恢复前快照已保留。`;
    });
  }
  return (
    <div className="main-inner settings-page">
      <div className="page-head">
        <div>
          <h1 className="page-h2">设置</h1>
          <p className="page-sub">按你的阅读习惯调整，资料始终保存在本机。</p>
        </div>
      </div>
      <div className="settings-layout">
        <div className="settings-tabs" role="navigation" aria-label="设置分类">
          {SECTIONS.map(([key, label, Icon]) => (
            <button
              key={key}
              className={"btn" + (section === key ? " active" : "")}
              aria-current={section === key ? "page" : undefined}
              onClick={() => {
                setSection(key);
                document
                  .getElementById(`settings-${key}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <div className="settings-content">
          {status && (
            <div
              role="status"
              className={
                "inline-feedback" + (status.error ? " error" : " success")
              }
            >
              {status.text}
            </div>
          )}
          <div id="settings-reading" className="settings-grid">
            <section className="settings-section">
              <h2>正文排版</h2>
              <label className="setting-field">
                字号{" "}
                <input
                  type="range"
                  min="16"
                  max="24"
                  value={font}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setFont(v);
                    flag("reading-practice.font", String(v));
                  }}
                />
                <span>{font}px</span>
              </label>
              <label className="setting-field">
                行高{" "}
                <input
                  type="range"
                  min="1.5"
                  max="2.1"
                  step="0.05"
                  value={line}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setLine(v);
                    flag("reading-practice.line", String(v));
                  }}
                />
                <span>{line.toFixed(2)}</span>
              </label>
              <p
                className="reading-preview"
                style={{ fontSize: font, lineHeight: line }}
              >
                Reading slowly makes room for thought. Let each sentence find
                its own pace.
              </p>
            </section>
            <section className="settings-section">
              <h2>阅读提示</h2>
              {[
                ["reading-practice.familiar", "显示已收录词汇提示", false],
                ["reading-practice.rare", "显示低频词提示", false],
                [
                  "reading-practice.autoCollect",
                  "单词笔记默认勾选加入词汇",
                  false,
                ],
              ].map(([key, label, defaultValue]) => (
                <label className="check-row" key={String(key)}>
                  <input
                    type="checkbox"
                    defaultChecked={
                      localStorage.getItem(String(key)) === "1" ||
                      (localStorage.getItem(String(key)) === null &&
                        !!defaultValue)
                    }
                    onChange={(e) =>
                      flag(String(key), e.target.checked ? "1" : "0")
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
              <p className="muted">
                单纯高亮用于整理文章，不会自动加入复习。词典中可直接收词。
              </p>
            </section>
          </div>
          <div id="settings-review" className="settings-grid">
            <section className="settings-section">
              <h2>让复习保持轻量</h2>
              <label className="setting-field">
                每日新词上限
                <input
                  type="number"
                  min="0"
                  max="100"
                  defaultValue={
                    localStorage.getItem("reading-practice.review.newLimit") ??
                    10
                  }
                  onChange={(e) =>
                    flag(
                      "reading-practice.review.newLimit",
                      String(
                        Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                      ),
                    )
                  }
                />
              </label>
              <label className="setting-field">
                卡片形式
                <select
                  defaultValue={
                    localStorage.getItem("reading-practice.review.cardMode") ??
                    "meaning"
                  }
                  onChange={(e) =>
                    flag("reading-practice.review.cardMode", e.target.value)
                  }
                >
                  <option value="meaning">词语 → 回忆含义</option>
                  <option value="cloze">语境挖空 → 回忆词语</option>
                </select>
              </label>
              <p className="settings-desc">
                先复习已到期的词，再加入新词。分钟级学习步到时才会出现。收藏用于整理，暂停复习用于控制排程。
              </p>
            </section>
          </div>
          <div id="settings-ai" className="settings-grid">
            <section className="settings-section">
              <h2>AI 助手</h2>
              <p className="settings-desc">
                主动提问时，会把所示原文范围和近期对话发送到你配置的服务。桌面
                Key 存入 macOS 钥匙串；浏览器演示仅在当前会话内保留。
              </p>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={ai.enabled}
                  onChange={(e) => setAi({ ...ai, enabled: e.target.checked })}
                />
                启用 AI
              </label>
              <div className="ai-fields">
                <label>
                  接口地址
                  <input
                    value={ai.baseUrl}
                    onChange={(e) => setAi({ ...ai, baseUrl: e.target.value })}
                  />
                </label>
                <label>
                  模型
                  <input
                    value={ai.model}
                    onChange={(e) => setAi({ ...ai, model: e.target.value })}
                  />
                </label>
                <label>
                  API Key
                  <input
                    type="password"
                    autoComplete="off"
                    value={password}
                    placeholder={
                      hasKey
                        ? "已有安全保存的 Key，留空保留"
                        : "本机无鉴权服务可留空"
                    }
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              </div>
              <div className="settings-actions">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await setAiConfig({ ...ai, key: password || undefined });
                      setPassword("");
                      setHasKey(await keyAvailable(ai.baseUrl));
                      return "AI 配置已保存";
                    })
                  }
                >
                  保存配置
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await setAiConfig({ ...ai, key: password || undefined });
                      setPassword("");
                      setHasKey(await keyAvailable(ai.baseUrl));
                      return aiTestConnection();
                    })
                  }
                >
                  保存并测试
                </button>
                {hasKey && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await setAiConfig({ baseUrl: ai.baseUrl, key: "" });
                        setHasKey(false);
                        return "已清除安全存储中的 Key";
                      })
                    }
                  >
                    清除 Key
                  </button>
                )}
              </div>
              <p className="muted">
                支持 HTTPS；本机 Ollama 可用 http://127.0.0.1:11434/v1。关闭 AI
                不影响离线功能。
              </p>
            </section>
            <section className="settings-section">
              <h2>本地发音</h2>
              <div className="ai-fields">
                <label>
                  语音
                  <select
                    value={tts.voice}
                    onChange={(e) => {
                      const next = { ...tts, voice: e.target.value };
                      setTts(next);
                      setTtsConfig(next);
                    }}
                  >
                    <option value="">自动选择英语语音</option>
                    {voices.map((v) => (
                      <option value={v.id} key={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  语速
                  <input
                    type="number"
                    min="100"
                    max="300"
                    value={tts.rate || 175}
                    onChange={(e) => {
                      const next = {
                        ...tts,
                        rate: Math.min(
                          300,
                          Math.max(100, Number(e.target.value) || 175),
                        ),
                      };
                      setTts(next);
                      setTtsConfig(next);
                    }}
                  />
                </label>
              </div>
              <button
                className="btn"
                onClick={() =>
                  void run(async () => {
                    await speakWord("Reading makes room for thought.");
                  })
                }
              >
                <Volume2 size={16} />
                试听
              </button>
              <p className="muted">
                使用系统英语语音，离线可用。系统未安装的语音需要先在系统设置中下载。
              </p>
            </section>
          </div>
          <div id="settings-data" className="settings-grid">
            <section className="settings-section">
              <h2>
                <ShieldCheck size={18} />
                备份与恢复
              </h2>
              <p className="settings-desc">
                JSON 包含文章、标注、词汇、复习日志、修订历史、非敏感偏好及本机
                AI 对话/草稿，包含已删除资料，不包含
                Key。恢复前会先预览并创建保护快照。
              </p>
              <div className="settings-actions">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const data = await exportBackup(repo);
                      const result = await saveTextFile(
                        `reading-practice-${stamp()}.json`,
                        JSON.stringify(data, null, 2),
                      );
                      return result === "saved"
                        ? "完整备份已导出"
                        : "已取消导出";
                    })
                  }
                >
                  <Download size={16} />
                  导出完整备份
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void pickImport("merge")}
                >
                  <Upload size={16} />
                  导入备份
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const [v, a] = await Promise.all([
                        repo.listVocab(),
                        repo.list({ query: "", sort: "date" }),
                      ]);
                      await saveTextFile(
                        `vocabulary-${stamp()}.csv`,
                        buildVocabCsv(v, a),
                      );
                      return "词汇 CSV 已导出";
                    })
                  }
                >
                  导出词汇 CSV
                </button>
              </div>
            </section>
            <section className="settings-section">
              <h2>自动快照</h2>
              <p className="settings-desc">
                桌面端启动、回到应用和常开期间都会检查。滚动保留最近七份，恢复保护点单独保留。
              </p>
              {snapshotError() && (
                <p className="form-error">{snapshotError()}</p>
              )}
              <p className="muted">
                {isTauri
                  ? lastSnapshotAt()
                    ? `最近成功：${fmtDateTime(new Date(lastSnapshotAt()!).toISOString())}`
                    : "首次快照尚未完成"
                  : "浏览器演示不生成桌面自动快照。覆盖导入前会保留一份浏览器恢复点。"}
              </p>
              {isTauri && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await manualSnapshot(repo);
                      return "快照已创建";
                    })
                  }
                >
                  立即快照
                </button>
              )}
              {snapshots.map((s) => (
                <div className="snap-item" key={s.name}>
                  <span>
                    {fmtDateTime(new Date(s.secs * 1000).toISOString())}
                    {s.name.startsWith("restore-point") ? " · 恢复保护点" : ""}
                  </span>
                  <span className="snap-size">
                    {Math.ceil(s.size / 1024)}KB
                  </span>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await inspect(await readSnapshot(s.name), "overwrite");
                      })
                    }
                  >
                    预览恢复
                  </button>
                </div>
              ))}
              {!isTauri &&
                localStorage.getItem("reading-practice.restore-point") && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await inspect(
                          localStorage.getItem(
                            "reading-practice.restore-point",
                          )!,
                          "overwrite",
                        );
                      })
                    }
                  >
                    预览浏览器恢复点
                  </button>
                )}
            </section>
            <section className="settings-section">
              <h2>回收站</h2>
              <p className="muted">
                删除文章或笔记会保留词汇与复习记录。恢复标注时会同时恢复所属文章。
              </p>
              {!trash.length ? (
                <p>回收站为空</p>
              ) : (
                trash.map((t) => (
                  <div className="trash-row" key={t.kind + t.id}>
                    <span className="truncate">{t.label}</span>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await repo.restore(t.kind, t.id);
                          return "已恢复";
                        })
                      }
                    >
                      <RotateCcw size={14} />
                      恢复
                    </button>
                    <button
                      className="btn danger"
                      disabled={busy}
                      onClick={() =>
                        void (async () => {
                          if (
                            await confirm(
                              "彻底删除后无法从回收站找回。关联原文和出处可能一并移除，学习事件仍保留。",
                              "彻底删除",
                            )
                          )
                            await run(async () => {
                              await repo.purge(t.kind, t.id);
                              return "已彻底删除";
                            });
                        })()
                      }
                      aria-label={"彻底删除" + t.label}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </section>
          </div>
          <div id="settings-about" className="settings-grid">
            <section className="settings-section">
              <h2>阅读练习 {APP_VERSION}</h2>
              <p>本地优先的英语阅读与复习工具。</p>
              <button
                className="btn"
                onClick={() =>
                  void run(async () => {
                    const res = await fetch(
                      new URL("THIRD_PARTY_NOTICES.txt", document.baseURI),
                    );
                    if (!res.ok) throw new Error("无法读取许可声明");
                    const result = await saveTextFile(
                      "THIRD_PARTY_NOTICES.txt",
                      await res.text(),
                    );
                    return result === "saved"
                      ? "已导出第三方许可声明"
                      : "已取消导出";
                  })
                }
              >
                第三方许可声明
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const data = await repo.exportAll();
                    const counts = Object.fromEntries(
                      Object.entries(data)
                        .filter(([, value]) => Array.isArray(value))
                        .map(([key, value]) => [
                          key,
                          (value as unknown[]).length,
                        ]),
                    );
                    const result = await saveTextFile(
                      `reading-diagnostics-${stamp()}.json`,
                      JSON.stringify(diagnosticsSnapshot(counts), null, 2),
                    );
                    return result === "saved"
                      ? "已导出诊断信息（版本、资料数量和本次运行的错误类别）"
                      : "已取消导出";
                  })
                }
              >
                导出诊断信息
              </button>
              <p className="muted">
                诊断信息不包含文章、词条、对话、文件路径或凭据。
              </p>
              <p className="muted">
                数据库：{dbPath || "浏览器开发模式：独立 localStorage 存储"}
              </p>
              <p className="muted">
                如需直接复制数据库，请关闭应用后复制完整数据目录，或使用上面的完整导出。升级前的
                SQLite 保护副本位于数据目录 backups 中。
              </p>
            </section>
            <section className="settings-section">
              <h2>键盘操作</h2>
              <p>
                <kbd>S</kbd> 高亮选区　<kbd>N</kbd> 记笔记
              </p>
              <p>
                <kbd>E</kbd> 切换阅读模式　<kbd>J</kbd>/<kbd>K</kbd> 切换文章
              </p>
              <p>
                <kbd>Esc</kbd> 关闭浮层　<kbd>⌘↩</kbd> 保存笔记
              </p>
              <p>
                <kbd>空格</kbd> 显示复习答案　<kbd>1</kbd>–<kbd>3</kbd> 评分
              </p>
              <p className="muted">
                输入时不会触发阅读快捷键，长按评分不会重复提交。
              </p>
            </section>
          </div>
        </div>
      </div>
      {preview && (
        <Dialog
          title="预览备份恢复"
          onClose={() => {
            if (!busy) setPreview(null);
          }}
          busy={busy}
        >
          <p>备份时间 {fmtDateTime(preview.data.exportedAt)}</p>
          <p>
            文章 {preview.data.articles.length} · 标注{" "}
            {preview.data.notes.length} · 词汇 {preview.data.vocabulary.length}{" "}
            · 评分日志 {preview.data.review_logs?.length ?? 0}
          </p>
          <label className="setting-field">
            恢复方式
            <select
              disabled={busy}
              value={preview.mode}
              onChange={(e) => {
                const mode = e.target.value as ImportMode;
                void repo
                  .previewImport(preview.data, mode)
                  .then((report) => setPreview({ ...preview, mode, report }));
              }}
            >
              <option value="merge">只追加新资料，保留已有版本</option>
              <option value="newer">按修改时间恢复较新资料</option>
              <option value="overwrite">完整替换当前资料</option>
            </select>
          </label>
          <p className={preview.mode === "overwrite" ? "form-error" : "muted"}>
            数据库和本机偏好、日历分步恢复，并非一个事务。恢复前须成功创建保护点；请先导出独立备份。
            {preview.mode === "overwrite"
              ? "数据库将替换当前资料。"
              : "词条冲突按所选模式处理。"}
          </p>
          <h3>本机数据与日历</h3>
          <p className="muted">
            {preview.data.clientData === undefined
              ? "此旧备份不含本机数据；本机数据将保留。"
              : preview.mode === "merge"
                ? "仅导入本机不存在的键；同一个日历键中的记录不会逐条追加。"
                : preview.mode === "newer"
                  ? "备份包含的同名键整体替换，不比较日历记录时间；备份缺少的键保留。"
                  : "当前允许恢复的本机键将清除，再写入备份中的键；空对象会清除这些键。"}
            新旧日历键同时存在时优先读取新格式，不自动合并。
          </p>
          {preview.data.clientData !== undefined &&
            (() => {
              const current = captureClientData();
              const incoming = preview.data.clientData;
              const keys = [
                ...new Set([...Object.keys(current), ...Object.keys(incoming)]),
              ]
                .filter((key) => key.startsWith("reading-practice.calendar."))
                .sort();
              return keys.length ? (
                <ul>
                  {keys.map((key) => {
                    const hasCurrent = key in current,
                      hasIncoming = key in incoming;
                    const action =
                      preview.mode === "merge"
                        ? hasCurrent
                          ? "保留当前"
                          : "导入"
                        : preview.mode === "newer"
                          ? hasIncoming
                            ? hasCurrent
                              ? "整体替换"
                              : "导入"
                            : "保留当前"
                          : hasIncoming
                            ? hasCurrent
                              ? "整体替换"
                              : "导入"
                            : "清除";
                    return (
                      <li key={key}>
                        <code>{key}</code>：当前{hasCurrent ? "有" : "无"}，备份
                        {hasIncoming ? "有" : "无"}；{action}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">当前和备份均无日历键。</p>
              );
            })()}
          <p>
            预计新增 {preview.report.added} · 更新 {preview.report.updated} ·
            跳过 {preview.report.skipped}
          </p>
          {preview.report.conflicts.map((c, i) => (
            <p className="muted" key={i}>
              {c}
            </p>
          ))}
          <div className="modal-actions">
            <button
              className="btn"
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              取消
            </button>
            <button
              className={
                "btn " +
                (preview.mode === "overwrite" ? "btn-danger" : "btn-primary")
              }
              disabled={busy}
              onClick={() => void restore()}
            >
              {busy ? "恢复中…" : "创建保护点并恢复"}
            </button>
          </div>
        </Dialog>
      )}
      {dialog}
    </div>
  );
}
