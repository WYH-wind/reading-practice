/**
 * AI 详解（设计方案 11.3，BYO Key 可插拔）：
 * OpenAI 兼容 chat completions（OpenAI / DeepSeek / Moonshot / 本地 Ollama 均可）。
 * 无 Key 时入口隐藏，核心闭环纯离线；Key 存 localStorage（单用户单机，不进备份）。
 */

export interface AiConfig {
  baseUrl: string;
  key: string;
  model: string;
}

const K = { base: "rp.ai.baseUrl", key: "rp.ai.key", model: "rp.ai.model" };
const DEFAULTS: AiConfig = { baseUrl: "https://api.openai.com/v1", key: "", model: "gpt-4o-mini" };

export function aiConfig(): AiConfig {
  return {
    baseUrl: localStorage.getItem(K.base)?.trim() || DEFAULTS.baseUrl,
    key: localStorage.getItem(K.key)?.trim() || "",
    model: localStorage.getItem(K.model)?.trim() || DEFAULTS.model,
  };
}

export function setAiConfig(input: Partial<AiConfig>): void {
  if (input.baseUrl !== undefined) localStorage.setItem(K.base, input.baseUrl.trim());
  if (input.key !== undefined) localStorage.setItem(K.key, input.key.trim());
  if (input.model !== undefined) localStorage.setItem(K.model, input.model.trim());
}

export function aiConfigured(): boolean {
  return aiConfig().key !== "";
}

const SYSTEM_PROMPT =
  "你是贴身的英语学习助手。用中文回答，紧凑简洁，总长不超过 180 字，不要寒暄、不要复读题目。";

/** 划词 AI 详解：结合所在句子解释词义（结果可由用户存为笔记） */
export async function aiExplain(word: string, sentence: string): Promise<string> {
  const { baseUrl, key, model } = aiConfig();
  if (!key) throw new Error("未配置 API Key");
  const user = [
    `在句子「${sentence}」中解释「${word}」：`,
    "1) 本句中的词性与核心释义；",
    "2) 若有多个常见义项，点明本句取哪一个；",
    "3) 一个好记的搭配或词根提示。",
  ].join("\n");
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 400,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`AI 请求失败（HTTP ${res.status}）${detail.slice(0, 120)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("AI 返回为空");
  return text.trim();
}
