import { isTauri } from "../db/env";
/**
 * 文件保存/读取：Tauri 走原生对话框 + Rust 命令；浏览器走下载/上传。
 * 统一返回语义：save 取消返回 "cancelled"。
 */

export type SaveResult = "saved" | "cancelled";

export async function saveTextFile(defaultName: string, contents: string): Promise<SaveResult> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: defaultName });
    if (!path) return "cancelled";
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("write_text_file", { path, contents });
    return "saved";
  }
  const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "saved";
}

export async function pickTextFile(filterName: string, extensions: string[]): Promise<{ name: string; contents: string } | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ multiple: false, filters: [{ name: filterName, extensions }] });
    if (!path || typeof path !== "string") return null;
    const { invoke } = await import("@tauri-apps/api/core");
    return { name: path.split(/[\\/]/).pop() ?? path, contents: await invoke<string>("read_text_file", { path }) };
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = extensions.map((e) => "." + e).join(",");
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, contents: String(reader.result ?? "") });
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
