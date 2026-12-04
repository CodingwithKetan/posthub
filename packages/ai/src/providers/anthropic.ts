import Anthropic from "@anthropic-ai/sdk";
import type { AiCapability } from "@posthub/core";
import { AiError, kindFromStatus } from "../errors";
import type { ChatMessage, CompletionRequest, CompletionResult, ConnectionConfig, ProviderAdapter, StopReason } from "../types";
import { schemaInstruction } from "./shared";

/** Models that accept native JSON output (`output_config.format`). Others get the schema in the prompt. */
const STRUCTURED = /^claude-(?:(?:fable|mythos|opus|sonnet|haiku)-5(?:-\d+)?|opus-4-[158]|haiku-4-5)(?:$|-)/;
/** Models that accept `output_config.effort`. */
const EFFORT = /^claude-(?:(?:fable|mythos|opus|sonnet|haiku)-5(?:-\d+)?|opus-4-[5-8]|sonnet-4-6)(?:$|-)/;
/**
 * Models with server-side refusal fallback. A safety decline is re-run on the model Anthropic
 * recommends for that category, inside the same call. Haiku has no fallback.
 */
const FALLBACK = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  return messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === "string"
        ? m.content
        : m.content.map((p): Anthropic.ContentBlockParam =>
            p.type === "text"
              ? { type: "text", text: p.text }
              : { type: "image", source: { type: "base64", media_type: p.image.mimeType, data: p.image.data.toString("base64") } },
          ),
  }));
}

function mapStop(reason: string | null | undefined): StopReason {
  if (reason === "end_turn" || reason === "stop_sequence") return "end";
  if (reason === "max_tokens") return "max_tokens";
  if (reason === "refusal") return "refusal";
  return "other";
}

function toAiError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiError("timeout", { cause: err });
  if (err instanceof Anthropic.APIConnectionError) return new AiError("network", { detail: err.message, cause: err });
  if (err instanceof Anthropic.APIError && typeof err.status === "number") {
    return new AiError(kindFromStatus(err.status, err.message), { status: err.status, detail: err.message, cause: err });
  }
  return new AiError("unavailable", { detail: err instanceof Error ? err.message : String(err), cause: err });
}

export function createAnthropicAdapter(cfg: ConnectionConfig): ProviderAdapter {
  if (!cfg.apiKey) throw new AiError("auth", { message: "This connection has no API key." });
  const client = new Anthropic({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseUrl ?? undefined,
    timeout: cfg.timeoutMs,
    maxRetries: 2, // 408/409/429/5xx and connection errors, with backoff
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
  });

  async function complete(req: CompletionRequest): Promise<CompletionResult> {
    const native = req.json && STRUCTURED.test(req.model);
    const system = [req.system, req.json && !native ? schemaInstruction(req.json.schema) : ""].filter(Boolean).join("\n\n");
    const output_config: Anthropic.OutputConfig = {
      ...(req.effort && EFFORT.test(req.model) ? { effort: req.effort } : {}),
      ...(native ? { format: { type: "json_schema" as const, schema: req.json!.schema } } : {}),
    };
    const params = {
      model: req.model,
      max_tokens: req.maxTokens ?? 16_000,
      ...(system ? { system } : {}),
      messages: toAnthropicMessages(req.messages),
      ...(Object.keys(output_config).length ? { output_config } : {}),
    };
    try {
      const res = FALLBACK.has(req.model)
        ? await client.beta.messages.create(
            { ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
            { signal: req.signal },
          )
        : await client.messages.create(params, { signal: req.signal });
      // Branch on stop_reason before reading content: a refusal may carry partial text.
      const stopReason = mapStop(res.stop_reason);
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return {
        text: stopReason === "refusal" ? "" : text,
        usage: { inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0), outputTokens: res.usage.output_tokens },
        model: res.model,
        stopReason,
        refusalCategory: res.stop_details?.category ?? null,
      };
    } catch (err) {
      throw toAiError(err);
    }
  }

  return {
    id: "anthropic",
    capabilities: new Set<AiCapability>(["text", "vision"]),
    complete,
    async listModels(signal) {
      try {
        const ids: string[] = [];
        for await (const m of client.models.list({ limit: 100 }, { signal })) ids.push(m.id);
        return ids;
      } catch (err) {
        throw toAiError(err);
      }
    },
  };
}
