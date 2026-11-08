import { isTauri } from "../db/env";

/**
 * 点词发音（v1.6）：桌面端走 macOS `say`（Rust 命令），可指定语音与语速；
 * 未配置语音时 Rust 端自动挑发音最自然的英语语音（premium > enhanced > compact Samantha）。
 * 失败或浏览器开发模式走 Web SpeechSynthesis，显式选英文 voice。
 */

export interface TtsConfig {
  /** 语音名（桌面 = `say -v` 的名字；浏览器 = SpeechSynthesisVoice.name），空 = 自动 */
  voice: string;
  /** 语速（词/分钟，`say -r` 尺度，桌面端生效）；0 = 系统默认 */
  rate: number;
}

const K = { voice: "rp.tts.voice", rate: "rp.tts.rate" };

export function ttsConfig(): TtsConfig {
  return {
    voice: localStorage.getItem(K.voice)?.trim() || "",
    rate: Number(localStorage.getItem(K.rate)) || 0,
  };
}

export function setTtsConfig(input: Partial<TtsConfig>): void {
  if (input.voice !== undefined)
    localStorage.setItem(K.voice, input.voice.trim());
  if (input.rate !== undefined)
    localStorage.setItem(K.rate, String(Math.round(input.rate)));
}

export interface VoiceOption {
  id: string;
  label: string;
  lang: string;
  /** 0=compact 1=enhanced 2=premium（桌面端来自 `say -v ?` 名字后缀；浏览器端不区分） */
  quality?: number;
}

/** 整蛊/机器人语音（与 Rust 端 NOVELTY_VOICES 保持一致），从可选列表剔除 */
const NOVELTY_VOICES = new Set([
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Good News",
  "Jester",
  "Junior",
  "Organ",
  "Superstar",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
  "Fred",
  "Kathy",
  "Ralph",
  "Agnes",
  "Bruce",
  "Vicki",
  "Victoria",
]);
/** Eloquence 多语变体家族前缀（与 Rust 端 NOVELTY_FAMILIES 保持一致） */
const NOVELTY_FAMILIES = [
  "Eddy",
  "Flo",
  "Grandma",
  "Grandpa",
  "Reed",
  "Sandy",
  "Shelley",
  "Rocko",
];

function isNovelty(name: string): boolean {
  return (
    NOVELTY_VOICES.has(name) ||
    NOVELTY_FAMILIES.some(
      (f) =>
        name === f || name.startsWith(`${f} (`) || name.startsWith(`${f}（`),
    )
  );
}

/** 可选语音列表：仅标准英语人声，premium/enhanced 排前、美音 > 英音 > 其他英语。
 *  桌面 = `say -v ?`（Rust 端已过滤排序）；浏览器 = speechSynthesis（同规则过滤排序） */
export async function listVoices(): Promise<VoiceOption[]> {
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const raw = (await invoke("list_say_voices")) as {
        name: string;
        locale: string;
        quality?: number;
      }[];
      return raw.map((v) => ({
        id: v.name,
        label: `${v.name}（${v.locale}）`,
        lang: v.locale,
        quality: v.quality ?? 0,
      }));
    } catch (e) {
      console.warn("list_say_voices 不可用:", e);
      return [];
    }
  }
  if (!("speechSynthesis" in window)) return [];
  const rank = (lang: string) =>
    lang.replace("_", "-") === "en-US"
      ? 0
      : lang.replace("_", "-") === "en-GB"
        ? 1
        : 2;
  const voices = window.speechSynthesis
    .getVoices()
    .filter((v) => v.lang.toLowerCase().startsWith("en") && !isNovelty(v.name))
    .map((v) => ({
      id: v.name,
      label: `${v.name}（${v.lang}）`,
      lang: v.lang,
      quality: 0,
    }));
  voices.sort(
    (a, b) => rank(a.lang) - rank(b.lang) || a.label.localeCompare(b.label),
  );
  return voices;
}

/** 浏览器 TTS 挑 voice：优先按配置名，其次 en-US，再次任意英文（系统默认可能是中文语音） */
function pickWebVoice(preferred: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (preferred) {
    const hit = voices.find((v) => v.name === preferred);
    if (hit) return hit;
  }
  return (
    voices.find((v) => v.lang.replace("_", "-") === "en-US") ??
    voices.find((v) => v.lang.toLowerCase().startsWith("en")) ??
    null
  );
}

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  // voices 异步加载：提前触发一次，保证首次查词就能选到英文 voice
  window.speechSynthesis.getVoices();
  window.speechSynthesis.onvoiceschanged = () =>
    window.speechSynthesis.getVoices();
}

export async function speakWord(text: string): Promise<void> {
  const t = text.trim();
  if (!t) return;
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const { voice, rate } = ttsConfig();
      await invoke("speak_text", {
        text: t,
        voice: voice || null,
        rate: rate > 0 ? rate : null,
      });
      return;
    } catch (e) {
      console.warn("say 不可用，改用浏览器 TTS:", e);
    }
  }
  try {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(t);
    u.lang = "en-US";
    const v = pickWebVoice(ttsConfig().voice);
    if (v) u.voice = v;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch (e) {
    console.warn("浏览器 TTS 不可用:", e);
  }
}
