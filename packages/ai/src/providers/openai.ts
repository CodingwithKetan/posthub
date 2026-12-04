import OpenAI, { toFile } from "openai";
import type { AiCapability } from "@posthub/core";
import { AiError, kindFromStatus } from "../errors";
import type { ChatMessage, CompletionRequest, CompletionResult, ConnectionConfig, ProviderAdapter, StopReason } from "../types";
import { schemaInstruction } from "./shared";

/**
 * OpenAI, and every server that speaks its Chat Completions API (Ollama, LM Studio,
 * llama.cpp, vLLM, OpenRouter, Groq…). Differences between them are handled by config,
 * not by sniffing: `structuredMode` says how to ask for JSON, and `compatible` switches
 * the token-limit parameter name local servers expect.
 */
type Part = OpenAI.Chat.Completions.ChatCompletionContentPart;

function toMessages(system: string | undefined, messages: ChatMessage[]): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const out: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = system ? [{ role: "system", content: system }] : [];
  for (const m of messages) {
    if (m.role === "assistant") {
      out.push({ role: "assistant", content: typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("") });
      continue;
    }
    out.push({
      role: "user",
      content:
        typeof m.content === "string"
          ? m.content
          : m.content.map((p): Part =>
              p.type === "text"
                ? { type: "text", text: p.text }
                : { type: "image_url", image_url: { url: `data:${p.image.mimeType};base64,${p.image.data.toString("base64")}` } },
            ),
    });
  }
  return out;
}

function mapStop(reason: string | null | undefined): StopReason {
  if (reason === "stop") return "end";
  if (reason === "length") return "max_tokens";
  if (reason === "content_filter") return "refusal";
  return "other";
}

function toAiError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new AiError("timeout", { cause: err });
  if (err instanceof OpenAI.APIConnectionError) return new AiError("network", { detail: err.message, cause: err });
  if (err instanceof OpenAI.APIError && typeof err.status === "number") {
    return new AiError(kindFromStatus(err.status, err.message), { status: err.status, detail: err.message, cause: err });
  }
  return new AiError("unavailable", { detail: err instanceof Error ? err.message : String(err), cause: err });
}

export function createOpenAiAdapter(cfg: ConnectionConfig): ProviderAdapter {
  const compatible = cfg.provider === "openai_compatible";
  if (!compatible && !cfg.apiKey) throw new AiError("auth", { message: "This connection has no API key." });
  const client = new OpenAI({
    // Local servers ignore the key, but the SDK requires a non-empty string.
    apiKey: cfg.apiKey || "no-key",
    baseURL: cfg.baseUrl ?? undefined,
    timeout: cfg.timeoutMs,
    maxRetries: 2,
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
  });
  const mode = compatible ? cfg.structuredMode : "json_schema";

  async function complete(req: CompletionRequest): Promise<CompletionResult> {
    const promptSchema = req.json && mode !== "json_schema";
    const system = [req.system, promptSchema ? schemaInstruction(req.json!.schema) : ""].filter(Boolean).join("\n\n");
    const response_format: OpenAI.Chat.Completions.ChatCompletionCreateParams["response_format"] = !req.json
      ? undefined
      : mode === "json_schema"
        ? { type: "json_schema", json_schema: { name: req.json.name, schema: req.json.schema, strict: true } }
        : mode === "json_object"
          ? { type: "json_object" }
          : undefined;
    const maxTokens = req.maxTokens ?? 16_000;
    try {
      const res = await client.chat.completions.create(
        {
          model: req.model,
          messages: toMessages(system || undefined, req.messages),
          ...(compatible ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens }),
          ...(response_format ? { response_format } : {}),
          ...(!compatible && req.effort && /^(o\d|gpt-5)/.test(req.model) ? { reasoning_effort: req.effort } : {}),
        },
        { signal: req.signal },
      );
      const choice = res.choices[0];
      const refusal = choice?.message.refusal;
      const stopReason = refusal ? "refusal" : mapStop(choice?.finish_reason);
      return {
        text: stopReason === "refusal" ? "" : (choice?.message.content ?? ""),
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
        model: res.model || req.model,
        stopReason,
        refusalCategory: refusal ? "content_policy" : null,
      };
    } catch (err) {
      throw toAiError(err);
    }
  }

  return {
    id: cfg.provider,
    capabilities: new Set<AiCapability>(["text", "vision", "image", "transcription"]),
    complete,

    async generateImage(req) {
      try {
        const legacy = /^dall-e/.test(req.model);
        const res = await client.images.generate(
          {
            model: req.model,
            prompt: req.prompt,
            n: 1,
            size: req.size as OpenAI.Images.ImageGenerateParams["size"],
            ...(legacy ? { response_format: "b64_json" as const } : {}),
          },
          { signal: req.signal },
        );
        const item = res.data?.[0];
        if (!item?.b64_json) throw new AiError("bad_request", { detail: "No image data in the response" });
        return {
          image: Buffer.from(item.b64_json, "base64"),
          mimeType: "image/png",
          usage: { inputTokens: res.usage?.input_tokens ?? 0, outputTokens: res.usage?.output_tokens ?? 0 },
          revisedPrompt: item.revised_prompt ?? undefined,
        };
      } catch (err) {
        throw toAiError(err);
      }
    },

    async transcribe(req) {
      try {
        const ext = req.mimeType.split("/")[1]?.replace("mpeg", "mp3") ?? "mp3";
        const res = await client.audio.transcriptions.create(
          { file: await toFile(req.audio, `audio.${ext}`, { type: req.mimeType }), model: req.model, ...(req.language ? { language: req.language.split("-")[0] } : {}) },
          { signal: req.signal },
        );
        return { text: res.text, usage: { inputTokens: 0, outputTokens: 0 } };
      } catch (err) {
        throw toAiError(err);
      }
    },

    async listModels(signal) {
      try {
        const ids: string[] = [];
        for await (const m of client.models.list({ signal })) ids.push(m.id);
        return ids.sort();
      } catch (err) {
        throw toAiError(err);
      }
    },
  };
}
