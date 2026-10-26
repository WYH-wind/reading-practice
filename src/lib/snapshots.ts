import { isTauri } from "../db/env";
import type { AppRepo } from "../db/repo";

/**
 * 每日自动快照（设计方案 11.4）：距上次快照 >24h 时，启动静默导出全量 JSON
 * 到 app_data/backups/，Rust 侧滚动保留最近 7 份。
 * 把「每周手动导出」从纪律变成默认；手动导出一等公民地位不变。
 */

const LAST = "reading-practice.last-snapshot";
const INTERVAL_MS = 24 * 3600 * 1000;

export interface SnapshotInfo {
  name: string;
  secs: number;
  size: number;
}

export function lastSnapshotAt(): number | null {
  const v = Number(localStorage.getItem(LAST));
  return Number.isFinite(v) && v > 0 ? v : null;
}

function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  // 动态 import：浏览器开发模式不触碰 Tauri IPC
  return import("@tauri-apps/api/core").then(({ invoke }) => invoke<T>(cmd, args));
}

/** 启动时调用：仅在 Tauri 桌面端生效；任何失败只告警，不阻塞应用 */
export async function maybeAutoSnapshot(repo: AppRepo): Promise<void> {
  if (!isTauri) return;
  const last = lastSnapshotAt();
  if (last && Date.now() - last < INTERVAL_MS) return;
  try {
    const data = await repo.exportAll();
    await invokeTauri("snapshot_backup", { contents: JSON.stringify(data) });
    localStorage.setItem(LAST, String(Date.now()));
  } catch (e) {
    console.warn("自动快照失败（不影响使用）:", e);
  }
}

export async function manualSnapshot(repo: AppRepo): Promise<SnapshotInfo> {
  const data = await repo.exportAll();
  const name = await invokeTauri<string>("snapshot_backup", { contents: JSON.stringify(data) });
  localStorage.setItem(LAST, String(Date.now()));
  return { name, secs: Number(name.slice("snapshot-".length, -".json".length)), size: JSON.stringify(data).length };
}

export async function listSnapshots(): Promise<SnapshotInfo[]> {
  return invokeTauri<SnapshotInfo[]>("list_backups");
}

export async function readSnapshot(name: string): Promise<string> {
  return invokeTauri<string>("read_backup", { name });
}
