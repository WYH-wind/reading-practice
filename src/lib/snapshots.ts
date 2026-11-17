import { isTauri } from "../db/env";
import type { AppRepo, BackupData, ImportMode } from "../db/repo";
import { allowedClientKey } from "../db/schema";
const LAST = "reading-practice.last-snapshot";
const ERROR = "reading-practice.snapshot-error";
let running: Promise<void> | null = null;
export interface SnapshotInfo {
  name: string;
  secs: number;
  size: number;
}
export function lastSnapshotAt(): number | null {
  const n = Number(localStorage.getItem(LAST));
  return Number.isFinite(n) && n > 0 ? n : null;
}
export function snapshotError(): string {
  return localStorage.getItem(ERROR) ?? "";
}
export function captureClientData(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && allowedClientKey(key)) out[key] = localStorage.getItem(key)!;
  }
  return out;
}
export async function exportBackup(repo: AppRepo): Promise<BackupData> {
  return { ...(await repo.exportAll()), clientData: captureClientData() };
}
export function restoreClientData(data: BackupData, mode: ImportMode) {
  if (!data.clientData) return;
  const before = captureClientData();
  const changes = new Map<string, string | null>();
  const remember = (key: string) => {
    if (!changes.has(key)) changes.set(key, localStorage.getItem(key));
  };
  try {
    if (mode === "overwrite") {
      for (const key of Object.keys(before)) {
        remember(key);
        localStorage.removeItem(key);
      }
    }
    for (const [key, value] of Object.entries(data.clientData)) {
      if (
        allowedClientKey(key) &&
        (mode !== "merge" || localStorage.getItem(key) === null)
      ) {
        remember(key);
        localStorage.setItem(key, value);
      }
    }
  } catch (e) {
    let rollbackError: unknown;
    for (const [key, value] of [...changes].reverse()) {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch (error) {
        rollbackError ??= error;
      }
    }
    if (rollbackError) {
      throw new Error(
        "学习数据已恢复，但本机偏好/对话写入失败，客户端回滚也失败。请停止操作，保留外部备份和恢复前保护点，在设置的自动快照或浏览器恢复点中查找保护点。错误：" +
          String(e) +
          "；回滚错误：" +
          String(rollbackError),
      );
    }
    throw new Error(
      "学习数据已恢复，但本机偏好/对话写入失败；客户端数据已回滚。请保留备份，检查空间后重新预览；恢复前保护点可在设置中查找：" +
        String(e),
    );
  }
  window.dispatchEvent(new Event("rp-settings"));
}
/** Create a protection point before changing either storage. */
export async function restoreBackup(
  repo: AppRepo,
  data: BackupData,
  mode: ImportMode,
) {
  await manualSnapshot(repo, true);
  const report = await repo.importAll(data, mode);
  restoreClientData(data, mode);
  return report;
}
async function invoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return (await import("@tauri-apps/api/core")).invoke<T>(cmd, args);
}
export function maybeAutoSnapshot(repo: AppRepo): Promise<void> {
  if (!isTauri) return Promise.resolve();
  if (running) return running;
  const last = lastSnapshotAt();
  if (last && Date.now() - last < 24 * 3600000) return Promise.resolve();
  running = (async () => {
    try {
      await manualSnapshot(repo);
      localStorage.removeItem(ERROR);
    } catch (e) {
      localStorage.setItem(ERROR, "自动快照失败：" + String(e));
      window.dispatchEvent(new Event("rp-snapshot"));
    } finally {
      running = null;
    }
  })();
  return running;
}
export async function manualSnapshot(
  repo: AppRepo,
  protectedPoint = false,
): Promise<SnapshotInfo> {
  const data = await exportBackup(repo),
    contents = JSON.stringify(data);
  if (!isTauri) {
    localStorage.setItem("reading-practice.restore-point", contents);
    return {
      name: "浏览器恢复前快照",
      secs: Date.now() / 1000,
      size: new Blob([contents]).size,
    };
  }
  const name = await invoke<string>("snapshot_backup", {
    contents,
    protected: protectedPoint,
  });
  if (!protectedPoint) localStorage.setItem(LAST, String(Date.now()));
  localStorage.removeItem(ERROR);
  window.dispatchEvent(new Event("rp-snapshot"));
  return {
    name,
    secs: Date.now() / 1000,
    size: new TextEncoder().encode(contents).length,
  };
}
export async function listSnapshots(): Promise<SnapshotInfo[]> {
  if (!isTauri) return [];
  return invoke("list_backups");
}
export async function readSnapshot(name: string): Promise<string> {
  return invoke("read_backup", { name });
}
