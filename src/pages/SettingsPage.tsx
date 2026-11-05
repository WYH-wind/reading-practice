import { useEffect, useState } from "react";
import { repo } from "../db";
import { isTauri } from "../db/env";
import { saveTextFile, pickTextFile } from "../lib/fileio";
import { buildVocabCsv, parseBackup } from "../lib/backup";
import { aiConfig, aiConfigured, setAiConfig, aiTestConnection, type AiConfig } from "../lib/ai";
import { ttsConfig, setTtsConfig, listVoices, speakWord, type TtsConfig, type VoiceOption } from "../lib/speech";
import { lastSnapshotAt, listSnapshots, manualSnapshot, readSnapshot, type SnapshotInfo } from "../lib/snapshots";
import { useConfirm } from "../components/Confirm";
import { fmtDateTime } from "../fmt";

function todayStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function fmtSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export default function SettingsPage() {
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dbPath, setDbPath] = useState("");
  const [snapshots, setSnapshots] = useState<SnapshotInfo[] | null>(null);
  const [ai, setAi] = useState<AiConfig>(() => aiConfig());
  const [tts, setTts] = useState<TtsConfig>(() => ttsConfig());
  const [voices, setVoices] = useState<VoiceOption[] | null>(null);
  const [voicesStatus, setVoicesStatus] = useState("");
  const [aiTest, setAiTest] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    (async () => {
      if (!isTauri) {
        setDbPath("浏览器开发模式：数据存于 localStorage（无独立文件，正式应用为 SQLite）");
        return;
      }
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        setDbPath(await join(await appDataDir(), "reading.db"));
        setSnapshots(await listSnapshots().catch(() => []));
      } catch {
        setDbPath("（无法读取路径）");
      }
    })();
  }, []);

  // 可选语音列表：speechSynthesis 的 voices 异步加载，晚一点再取
  useEffect(() => {
    let alive = true;
    (async () => {
      let list = await listVoices();
      if (!alive) return;
      if (!isTauri && list.length === 0 && "speechSynthesis" in window) {
        await new Promise((r) => setTimeout(r, 400));
        if (!alive) return;
        list = await listVoices();
      }
      setVoices(list);
      if (list.length === 0) setVoicesStatus("未能读取语音列表（桌面端需要 macOS `say` 可用）。");
    })();
    return () => {
      alive = false;
    };
  }, []);

  function updateAi(patch: Partial<AiConfig>) {
    setAiConfig(patch);
    setAi(aiConfig());
    setAiTest(null);
  }

  function updateTts(patch: Partial<TtsConfig>) {
    setTtsConfig(patch);
    setTts(ttsConfig());
  }

  async function testTts() {
    await speakWord("The quick brown fox jumps over the lazy dog.");
  }

  async function runAiTest() {
    setAiTest({ kind: "ok", text: "测试中…" });
    try {
      setAiTest({ kind: "ok", text: await aiTestConnection() });
    } catch (e) {
      setAiTest({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    }
  }

  /** 阅读体验开关（v1.5）：写 localStorage 并广播，阅读页监听后即时重放 */
  function setReadingFlag(key: string, value: boolean) {
    localStorage.setItem(key, value ? "1" : "0");
    window.dispatchEvent(new Event("rp-settings"));
  }

  async function snapshotNow() {
    setBusy(true);
    setStatus(null);
    try {
      const info = await manualSnapshot(repo);
      setSnapshots(await listSnapshots());
      setStatus({ kind: "ok", text: `已创建快照 ${info.name}（${fmtSize(info.size)}）。` });
    } catch (e) {
      setStatus({ kind: "err", text: "快照失败：" + String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function restoreSnapshot(s: SnapshotInfo) {
    if (
      !(await confirm(
        `恢复快照将清空现有全部数据，再写入 ${fmtDateTime(new Date(s.secs * 1000).toISOString())} 的备份内容。\n此操作不可恢复，确定继续吗？`,
        "恢复快照"
      ))
    )
      return;
    setBusy(true);
    setStatus(null);
    try {
      const contents = await readSnapshot(s.name);
      const data = parseBackup(contents);
      await repo.importAll(data, "overwrite");
      setStatus({ kind: "ok", text: `已恢复快照：文章 ${data.articles.length} 篇 · 笔记 ${data.notes.length} 条 · 词汇 ${data.vocabulary.length} 个。` });
    } catch (e) {
      setStatus({ kind: "err", text: "恢复失败：" + (e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(false);
    }
  }

  async function exportJson() {
    setBusy(true);
    setStatus(null);
    try {
      const data = await repo.exportAll();
      const result = await saveTextFile(`reading-practice-backup-${todayStamp()}.json`, JSON.stringify(data, null, 2));
      setStatus(
        result === "saved"
          ? { kind: "ok", text: `已导出：文章 ${data.articles.length} 篇 · 笔记 ${data.notes.length} 条 · 词汇 ${data.vocabulary.length} 个` }
          : { kind: "err", text: "已取消导出。" }
      );
    } catch (e) {
      console.error(e);
      setStatus({ kind: "err", text: "导出失败：" + String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function exportCsv() {
    setBusy(true);
    setStatus(null);
    try {
      const [items, articles] = await Promise.all([repo.listVocab(), repo.list({ query: "", sort: "date" })]);
      const result = await saveTextFile(`vocabulary-${todayStamp()}.csv`, buildVocabCsv(items, articles));
      setStatus(result === "saved" ? { kind: "ok", text: `已导出 ${items.length} 个词汇的 CSV。` } : { kind: "err", text: "已取消导出。" });
    } catch (e) {
      console.error(e);
      setStatus({ kind: "err", text: "导出失败：" + String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function importJson(mode: "merge" | "overwrite") {
    if (mode === "overwrite") {
      const ok = await confirm(
        "覆盖导入将清空现有全部数据（文章、笔记、词汇），再写入备份内容。\n此操作不可恢复，确定继续吗？",
        "覆盖导入"
      );
      if (!ok) return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const file = await pickTextFile("备份 JSON", ["json"]);
      if (!file) {
        setStatus({ kind: "err", text: "已取消导入。" });
        return;
      }
      const data = parseBackup(file.contents);
      await repo.importAll(data, mode);
      setStatus({
        kind: "ok",
        text: `导入完成（${mode === "overwrite" ? "覆盖" : "合并"}）：文章 ${data.articles.length} 篇 · 笔记 ${data.notes.length} 条 · 词汇 ${data.vocabulary.length} 个。`,
      });
    } catch (e) {
      console.error(e);
      setStatus({ kind: "err", text: "导入失败：" + (e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="main-inner">
      <h2 className="page-h2">设置</h2>
      <p className="page-sub">数据安全与备份（设计方案 4.7）· 导出是一等公民</p>

      <div className="settings-grid">
      <section className="settings-section">
        <h3 className="stat-h3">备份与恢复</h3>
        <p className="settings-desc">
          导出全部数据（文章 + 笔记 + 词汇库）为单个 JSON 文件；建议每周导出一次。
        </p>
        <div className="settings-actions">
          <button className="btn btn-primary" onClick={exportJson} disabled={busy}>
            导出全部数据（JSON）
          </button>
          <button className="btn" onClick={() => importJson("merge")} disabled={busy}>
            导入（合并，按 id 去重）
          </button>
          <button className="btn" onClick={() => importJson("overwrite")} disabled={busy}>
            导入（覆盖现有数据）
          </button>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">词汇导出</h3>
        <p className="settings-desc">CSV（词条 / 笔记 / 例句 / 状态 / 出处），可直接导入 Anki。</p>
        <div className="settings-actions">
          <button className="btn" onClick={exportCsv} disabled={busy}>
            导出词汇 CSV
          </button>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">自动快照（v1.4）</h3>
        <p className="settings-desc">
          启动时距上次快照超过 24 小时，自动把全量数据快照到数据目录 backups/（滚动保留 7 份）——无需手动操作。
          {isTauri && lastSnapshotAt() && (
            <>
              <br />
              上次快照：{fmtDateTime(new Date(lastSnapshotAt()!).toISOString())}
            </>
          )}
          {!isTauri && <><br />浏览器开发模式无快照（正式应用生效）。</>}
        </p>
        {isTauri && (
          <div className="settings-actions">
            <button className="btn" onClick={snapshotNow} disabled={busy}>
              立即快照
            </button>
          </div>
        )}
        {isTauri && snapshots && snapshots.length > 0 && (
          <div className="snap-list">
            {snapshots.map((s) => (
              <div className="snap-item" key={s.name}>
                <span className="snap-time">{fmtDateTime(new Date(s.secs * 1000).toISOString())}</span>
                <span className="snap-size">{fmtSize(s.size)}</span>
                <button onClick={() => restoreSnapshot(s)} disabled={busy}>
                  恢复
                </button>
              </div>
            ))}
          </div>
        )}
        {isTauri && snapshots && snapshots.length === 0 && (
          <p className="stat-muted">还没有快照——首次启动 24 小时后自动创建，或点「立即快照」。</p>
        )}
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">AI 助手（BYO Key，可选项）</h3>
        <p className="settings-desc">
          填入 OpenAI 兼容端点后，阅读页右侧出现「✨ AI 助手」对话面板，点词浮层出现「✨ AI 详解」，划选工具条出现「🤖 问 AI」。
          支持 OpenAI / DeepSeek / Moonshot / 本地 Ollama；<b>不填则完全不联网</b>，核心功能不受影响。
          Key 只保存在本机（localStorage），不进备份与同步。
        </p>
        <div className="ai-fields">
          <label>
            <span>接口地址</span>
            <input
              type="text"
              placeholder="https://api.openai.com/v1"
              value={ai.baseUrl}
              onChange={(e) => updateAi({ baseUrl: e.target.value })}
            />
          </label>
          <label>
            <span>API Key</span>
            <input
              type="password"
              placeholder="sk-…（留空 = 关闭 AI 功能）"
              value={ai.key}
              onChange={(e) => updateAi({ key: e.target.value })}
            />
          </label>
          <label>
            <span>模型</span>
            <input
              type="text"
              placeholder="gpt-4o-mini"
              value={ai.model}
              onChange={(e) => updateAi({ model: e.target.value })}
            />
          </label>
        </div>
        <div className="settings-actions">
          <button className="btn" onClick={runAiTest} disabled={!aiConfigured()}>
            测试连接
          </button>
        </div>
        <p className={"settings-status " + (aiTest ? (aiTest.kind === "ok" ? "ok" : "err") : "")}>
          {aiTest
            ? aiTest.text
            : aiConfigured()
              ? "AI 已启用：阅读页右侧「AI 助手」+ 点词「✨ AI 详解」。"
              : "当前未配置：AI 入口已隐藏。"}
        </p>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">查词发音（v1.6）</h3>
        <p className="settings-desc">
          点词朗读的语音与语速。桌面端走 macOS 本地 <code>say</code>（离线零成本）；列表只保留标准英语人声
          （整蛊/机器人语音已过滤，premium/enhanced 排最前）。想更接近真人，可在
          系统设置 → 辅助功能 → 朗读内容 → 管理语音 里下载 Premium 语音（推荐美音 Ava (Premium)，约 100–300MB），
          下载后自动出现在列表最上方并成为默认。浏览器开发模式走系统 Web 语音。
        </p>
        <div className="ai-fields">
          <label>
            <span>语音</span>
            <select
              value={tts.voice}
              onChange={(e) => updateTts({ voice: e.target.value })}
            >
              <option value="">自动（最佳可用英语语音）</option>
              {(voices ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>语速（词/分）</span>
            <input
              type="number"
              min={100}
              max={300}
              step={5}
              placeholder="系统默认（约 175）"
              value={tts.rate > 0 ? tts.rate : ""}
              onChange={(e) => updateTts({ rate: Number(e.target.value) || 0 })}
            />
          </label>
        </div>
        <div className="settings-actions">
          <button className="btn" onClick={testTts}>
            🔊 试听
          </button>
          {voicesStatus && <span className="stat-muted" style={{ alignSelf: "center" }}>{voicesStatus}</span>}
        </div>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">阅读体验（v1.5）</h3>
        <div className="check-rows">
          <label className="check-row">
            <input
              type="checkbox"
              defaultChecked={localStorage.getItem("reading-practice.familiar") !== "0"}
              onChange={(e) => setReadingFlag("reading-practice.familiar", e.target.checked)}
            />
            <span>
              <b>熟悉词淡高亮</b>——已收录的词汇在正文中显示淡绿底纹（Trancy 式被动复习曝光）。
            </span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              defaultChecked={localStorage.getItem("reading-practice.rare") === "1"}
              onChange={(e) => setReadingFlag("reading-practice.rare", e.target.checked)}
            />
            <span>
              <b>低频生词提示</b>——词典词频排名 ≥20000 的罕见词显示点状下划线（Relingo 式预判收词），需本地词典就绪。
            </span>
          </label>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">快捷键（阅读页生效）</h3>
        <div className="kbd-table">
          <span><kbd>S</kbd> 高亮选中</span>
          <span><kbd>N</kbd> 划线笔记</span>
          <span><kbd>E</kbd> 学习 / 查看 面板切换</span>
          <span><kbd>J</kbd> / <kbd>K</kbd> 下一篇 / 上一篇</span>
          <span><kbd>Esc</kbd> 收起工具条或浮层</span>
        </div>
        <div className="kbd-table">
          <span><kbd>空格</kbd> 回顾页显示答案</span>
          <span><kbd>1</kbd>-<kbd>4</kbd> 评分：忘记 / 困难 / 良好 / 简单</span>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="stat-h3">数据文件</h3>
        <p className="settings-desc">
          所有数据存在本机 SQLite；直接拷贝整个 db 文件也可备份。
          <br />
          <code className="db-path">{dbPath || "读取中…"}</code>
        </p>
      </section>
      </div>

      {status && <p className={"settings-status " + (status.kind === "ok" ? "ok" : "err")}>{status.text}</p>}
      {dialog}
    </div>
  );
}
