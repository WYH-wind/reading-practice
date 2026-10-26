import { isTauri } from "../db/env";

/**
 * 点词发音（v1.4，零成本离线）：桌面端走 macOS `say`（Rust 命令），
 * 失败或浏览器开发模式走 Web SpeechSynthesis。
 */
export async function speakWord(text: string): Promise<void> {
  const t = text.trim();
  if (!t) return;
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("speak_text", { text: t });
      return;
    } catch (e) {
      console.warn("say 不可用，改用浏览器 TTS:", e);
    }
  }
  try {
    const u = new SpeechSynthesisUtterance(t);
    u.lang = "en-US";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch (e) {
    console.warn("浏览器 TTS 不可用:", e);
  }
}
