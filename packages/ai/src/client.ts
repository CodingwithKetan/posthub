import { z } from "zod";
import type { AiCapability, AiTask, Effort } from "@posthub/core";
import { logger } from "@posthub/log";
import { AiError } from "./errors";
import { describeIssues, extractJson, toProviderSchema } from "./json-schema";
import { createAnthropicAdapter } from "./providers/anthropic";
import { createGeminiAdapter } from "./providers/gemini";
import { createOpenAiAdapter } from "./providers/openai";
import type { ChatMessage, CompletionResult, ConnectionConfig, ImageInput, ProviderAdapter, Usage } from "./types";

export function createAdapter(cfg: ConnectionConfig): ProviderAdapter {
  switch (cfg.provider) {
    case "anthropic":
      return createAnthropicAdapter(cfg);
    case "openai":
    case "openai_compatible":
      return createOpenAiAdapter(cfg);
    case "gemini":
      return createGeminiAdapter(cfg);
  }
}

/** One provider call, reported for cost tracking whether it succeeded or not. */
export type UsageEvent = {
  task: AiTask | "moderation";
  operation: string;
  provider: string;
  model: string;
  usage: Usage;
  ms: number;
  ok: boolean;
  errorKind?: string;
  attempt: number;
};

export type AiClientOptions = {
  adapter: ProviderAdapter;
  model: string;
  /** Capabilities configured for this model on the connection. */
  modelCapabilities: readonly AiCapability[];
  effort?: Effort;
  onUsage?: (e: UsageEvent) => void | Promise<void>;
};

type Common = { task: AiTask | "moderation"; operation: string; system?: string; maxTokens?: number; signal?: AbortSignal };

export type StructuredResult<T> = { data: T; usage: Usage; attempts: number; model: string };

/**
 * The provider-neutral AI interface (spec: generateText, generateStructured, generateImage,
 * describeImage, transcribe). One instance = one connection + one model.
 */
export function createAiClient(opts: AiClientOptions) {
  const { adapter, model } = opts;

  function requireCapability(cap: AiCapability) {
    if (!adapter.capabilities.has(cap) || !opts.modelCapabilities.includes(cap)) {
      throw new AiError("unsupported", { message: `${model} isn't set up for ${cap === "text" ? "writing" : cap}. Check the model's abilities in Settings → AI.` });
    }
  }

  async function report(e: Omit<UsageEvent, "provider" | "model"> & { model?: string }) {
    try {
      await opts.onUsage?.({ ...e, provider: adapter.id, model: e.model ?? model });
    } catch (err) {
      logger.error({ err }, "usage logging failed"); // never fail a generation because of bookkeeping
    }
  }

  async function completeOnce(c: Common, messages: ChatMessage[], json: { name: string; schema: Record<string, unknown> } | undefined, attempt: number) {
    const started = Date.now();
    try {
      const res = await adapter.complete({ model, system: c.system, messages, maxTokens: c.maxTokens, effort: opts.effort, json, signal: c.signal });
      await report({ task: c.task, operation: c.operation, usage: res.usage, ms: Date.now() - started, ok: res.stopReason !== "refusal", model: res.model, attempt, ...(res.stopReason === "refusal" ? { errorKind: "refused" } : {}) });
      return res;
    } catch (err) {
      const kind = err instanceof AiError ? err.kind : "unavailable";
      await report({ task: c.task, operation: c.operation, usage: { inputTokens: 0, outputTokens: 0 }, ms: Date.now() - started, ok: false, errorKind: kind, attempt });
      throw err;
    }
  }

  function check(res: CompletionResult) {
    if (res.stopReason === "refusal") throw new AiError("refused", { detail: res.refusalCategory ?? undefined });
    if (res.stopReason === "max_tokens") throw new AiError("truncated");
  }

  return {
    model,
    provider: adapter.id,

    async generateText(c: Common & { prompt: string; images?: ImageInput[] }): Promise<{ text: string; usage: Usage; model: string }> {
      requireCapability(c.images?.length ? "vision" : "text");
      const res = await completeOnce(c, [userMessage(c.prompt, c.images)], undefined, 1);
      check(res);
      return { text: res.text.trim(), usage: res.usage, model: res.model };
    },

    /**
     * JSON validated by `schema`. On a parse or validation failure the model gets its own
     * answer back with the exact issues and is asked for a corrected object, up to
     * `maxRepairs` times. Refusals and truncation are not repaired.
     */
    async generateStructured<S extends z.ZodType>(
      c: Common & { prompt: string; images?: ImageInput[]; schema: S; name: string; maxRepairs?: number },
    ): Promise<StructuredResult<z.output<S>>> {
      requireCapability(c.images?.length ? "vision" : "text");
      const json = { name: c.name, schema: toProviderSchema(c.schema) };
      const messages: ChatMessage[] = [userMessage(c.prompt, c.images)];
      const total: Usage = { inputTokens: 0, outputTokens: 0 };
      const maxRepairs = c.maxRepairs ?? 2;
      let lastProblem = "";
      for (let attempt = 1; attempt <= maxRepairs + 1; attempt++) {
        const res = await completeOnce(c, messages, json, attempt);
        total.inputTokens += res.usage.inputTokens;
        total.outputTokens += res.usage.outputTokens;
        check(res);
        let value: unknown;
        try {
          value = extractJson(res.text);
        } catch {
          lastProblem = "The reply was not valid JSON.";
          messages.push({ role: "assistant", content: res.text || "(empty)" }, { role: "user", content: `${lastProblem} Reply with only the corrected JSON object.` });
          continue;
        }
        const parsed = c.schema.safeParse(value);
        if (parsed.success) return { data: parsed.data, usage: total, attempts: attempt, model: res.model };
        lastProblem = describeIssues(parsed.error);
        logger.warn({ operation: c.operation, attempt, issues: parsed.error.issues.length }, "AI output failed validation, repairing");
        messages.push(
          { role: "assistant", content: res.text },
          { role: "user", content: `Your JSON has these problems:\n${lastProblem}\n\nFix every one and reply with the complete corrected JSON object only. Keep everything else the same.` },
        );
      }
      throw new AiError("invalid_output", { detail: lastProblem });
    },

    async describeImage(c: Common & { image: ImageInput; prompt: string }): Promise<{ text: string; usage: Usage }> {
      requireCapability("vision");
      const res = await completeOnce(c, [userMessage(c.prompt, [c.image])], undefined, 1);
      check(res);
      return { text: res.text.trim(), usage: res.usage };
    },

    async generateImage(c: { prompt: string; size: string; signal?: AbortSignal }) {
      requireCapability("image");
      if (!adapter.generateImage) throw new AiError("unsupported");
      const started = Date.now();
      try {
        const res = await adapter.generateImage({ model, prompt: c.prompt, size: c.size, signal: c.signal });
        await report({ task: "image", operation: "image.generate", usage: res.usage, ms: Date.now() - started, ok: true, attempt: 1 });
        return res;
      } catch (err) {
        await report({ task: "image", operation: "image.generate", usage: { inputTokens: 0, outputTokens: 0 }, ms: Date.now() - started, ok: false, errorKind: err instanceof AiError ? err.kind : "unavailable", attempt: 1 });
        throw err;
      }
    },

    async transcribe(c: { audio: Buffer; mimeType: string; language?: string; signal?: AbortSignal }) {
      requireCapability("transcription");
      if (!adapter.transcribe) throw new AiError("unsupported");
      const started = Date.now();
      try {
        const res = await adapter.transcribe({ model, ...c });
        await report({ task: "transcription", operation: "transcribe", usage: res.usage, ms: Date.now() - started, ok: true, attempt: 1 });
        return res;
      } catch (err) {
        await report({ task: "transcription", operation: "transcribe", usage: { inputTokens: 0, outputTokens: 0 }, ms: Date.now() - started, ok: false, errorKind: err instanceof AiError ? err.kind : "unavailable", attempt: 1 });
        throw err;
      }
    },
  };
}
export type AiClient = ReturnType<typeof createAiClient>;

function userMessage(prompt: string, images?: ImageInput[]): ChatMessage {
  if (!images?.length) return { role: "user", content: prompt };
  return { role: "user", content: [...images.map((image) => ({ type: "image" as const, image })), { type: "text" as const, text: prompt }] };
}
