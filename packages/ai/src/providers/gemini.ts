import type { AiCapability } from "@posthub/core";
import { AiError, kindFromStatus } from "../errors";
import type { ChatMessage, CompletionRequest, CompletionResult, ConnectionConfig, ProviderAdapter, StopReason } from "../types";
import { schemaInstruction } from "./shared";

/**
 * Google Gemini over its REST API (generativelanguage.googleapis.com, v1beta).
 * JSON is requested with responseMimeType plus the schema in the system instruction, then
 * validated and repaired like every other provider.
 */
const DEFAULT_BASE = "https://generativelanguage.googleapis.com";

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };
type GeminiResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
};

function toContents(messages: ChatMessage[]) {
  return messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: (typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content).map((p): GeminiPart =>
      p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.image.mimeType, data: p.image.data.toString("base64") } },
    ),
  }));
}

function mapStop(reason: string | undefined): StopReason {
  if (reason === "STOP") return "end";
  if (reason === "MAX_TOKENS") return "max_tokens";
  if (reason && ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(reason)) return "refusal";
  return "other";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createGeminiAdapter(cfg: ConnectionConfig): ProviderAdapter {
  if (!cfg.apiKey) throw new AiError("auth", { message: "This connection has no API key." });
  const base = (cfg.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
  const doFetch = cfg.fetch ?? fetch;

  async function call<T>(path: string, init: RequestInit & { signal?: AbortSignal }): Promise<T> {
    let attempt = 0;
    for (;;) {
      const timeout = AbortSignal.timeout(cfg.timeoutMs);
      const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await doFetch(`${base}${path}`, {
          ...init,
          signal,
          headers: { "content-type": "application/json", "x-goog-api-key": cfg.apiKey!, ...(init.headers ?? {}) },
        });
      } catch (err) {
        const kind = timeout.aborted ? "timeout" : "network";
        if (attempt < 2 && kind === "network") {
          await sleep(500 * 2 ** attempt++);
          continue;
        }
        throw new AiError(kind, { detail: err instanceof Error ? err.message : String(err), cause: err });
      }
      if (res.ok) return (await res.json()) as T;
      const body = await res.text().catch(() => "");
      const kind = kindFromStatus(res.status, body);
      if (attempt < 2 && (kind === "rate_limit" || kind === "unavailable")) {
        await sleep(1000 * 2 ** attempt++);
        continue;
      }
      throw new AiError(kind, { status: res.status, detail: body });
    }
  }

  async function complete(req: CompletionRequest): Promise<CompletionResult> {
    const system = [req.system, req.json ? schemaInstruction(req.json.schema) : ""].filter(Boolean).join("\n\n");
    const data = await call<GeminiResponse>(`/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, {
      method: "POST",
      signal: req.signal,
      body: JSON.stringify({
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: toContents(req.messages),
        generationConfig: { maxOutputTokens: req.maxTokens ?? 16_000, ...(req.json ? { responseMimeType: "application/json" } : {}) },
      }),
    });
    const cand = data.candidates?.[0];
    const blocked = data.promptFeedback?.blockReason;
    const stopReason = blocked ? "refusal" : mapStop(cand?.finishReason);
    const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
    const u = data.usageMetadata ?? {};
    return {
      text: stopReason === "refusal" ? "" : text,
      // Thinking tokens are billed as output.
      usage: { inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
      model: data.modelVersion ?? req.model,
      stopReason,
      refusalCategory: blocked ?? (stopReason === "refusal" ? (cand?.finishReason ?? null) : null),
    };
  }

  return {
    id: "gemini",
    capabilities: new Set<AiCapability>(["text", "vision", "transcription"]),
    complete,

    async transcribe(req) {
      if (req.audio.length > 19 * 1024 * 1024) throw new AiError("unsupported", { message: "Audio over 19 MB can't be sent inline to Gemini." });
      const data = await call<GeminiResponse>(`/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, {
        method: "POST",
        signal: req.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "Transcribe the audio verbatim. Output only the transcript text." }] },
          contents: [
            {
              role: "user",
              parts: [
                { inlineData: { mimeType: req.mimeType, data: req.audio.toString("base64") } },
                { text: req.language ? `The audio is in ${req.language}.` : "Transcribe this audio." },
              ],
            },
          ],
        }),
      });
      const text = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
      const u = data.usageMetadata ?? {};
      return { text, usage: { inputTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) } };
    },

    async listModels(signal) {
      const data = await call<{ models?: Array<{ name: string; supportedGenerationMethods?: string[] }> }>("/v1beta/models?pageSize=200", { method: "GET", signal });
      return (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""))
        .sort();
    },
  };
}
