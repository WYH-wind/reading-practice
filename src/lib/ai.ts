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

export interface ChatMsg {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * AI 助手对话（v1.6，阅读页右侧面板）：OpenAI 兼容流式 chat completions。
 * 服务端不支持 SSE 返回 JSON 时降级为一次性输出。signal 用于「停止生成」。
 */
export async function aiChatStream(
  messages: ChatMsg[],
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const { baseUrl, key, model } = aiConfig();
  if (!key) throw new Error("未配置 API Key，请到设置页填写");
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    signal,
    body: JSON.stringify({ model, temperature: 0.4, stream: true, messages }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`AI 请求失败（HTTP ${res.status}）${detail.slice(0, 160)}`);
  }
  if (!res.body) throw new Error("当前环境不支持流式读取");

  // 部分网关对 stream:true 仍返回整块 JSON：按 content-type 分流
  if ((res.headers.get("content-type") ?? "").includes("application/json")) {
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new Error("AI 返回为空");
    onDelta(text);
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let full = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trimEnd();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const delta = JSON.parse(payload)?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta) {
          full += delta;
          onDelta(delta);
        }
      } catch {
        /* 非 JSON 行（心跳等）忽略 */
      }
    }
  }
  if (!full.trim()) throw new Error("AI 返回为空");
  return full;
}

/** 设置页「测试连接」：最小请求验证端点 / Key / 模型可用性 */
export async function aiTestConnection(): Promise<string> {
  const { baseUrl, key, model } = aiConfig();
  if (!key) throw new Error("未配置 API Key");
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_tokens: 8,
      messages: [{ role: "user", content: "ping" }],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`连接失败（HTTP ${res.status}）${detail.slice(0, 160)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  return `连接成功（${model}）${typeof text === "string" && text.trim() ? `，模型回复「${text.trim().slice(0, 24)}」` : ""}`;
}
