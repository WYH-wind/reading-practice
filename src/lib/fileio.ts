import { isTauri } from "../db/env";
/**
 * 文件保存/读取：Tauri 走原生对话框 + Rust 命令；浏览器走下载/上传。
 * 统一返回语义：save 取消返回 "cancelled"。
 */

export type SaveResult = "saved" | "cancelled";

export async function saveTextFile(
  defaultName: string,
  contents: string,
): Promise<SaveResult> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<boolean>("save_text_dialog", {
      defaultName,
      contents,
    }))
      ? "saved"
      : "cancelled";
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

export async function pickTextFile(
  filterName: string,
  extensions: string[],
): Promise<{ name: string; contents: string } | null> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<{ name: string; contents: string } | null>(
      "read_text_dialog",
    );
  }
  void filterName;
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = extensions.map((e) => "." + e).join(",");
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      if (file.size > 50 * 1024 * 1024) {
        reject(new Error("文件超过 50MB"));
        return;
      }
      const reader = new FileReader();
      reader.onload = () =>
        resolve({ name: file.name, contents: String(reader.result ?? "") });
      reader.onerror = () => reject(new Error("读取文件失败"));
      reader.readAsText(file);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export async function saveBinaryFile(
  defaultName: string,
  contents: Uint8Array,
  mime: string,
): Promise<SaveResult> {
  if (contents.byteLength > 50 * 1024 * 1024)
    throw new Error("导出文件超过 50MB，请缩短文章或选择其他格式。");
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<boolean>("save_binary_dialog", {
      defaultName,
      contents: Array.from(contents),
    }))
      ? "saved"
      : "cancelled";
  }
  const blob = new Blob([new Uint8Array(contents)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "saved";
}
