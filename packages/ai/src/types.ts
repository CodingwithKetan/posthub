import type { AiCapability, AiProviderId, Effort, StructuredMode } from "@posthub/core";

export type JsonSchema = Record<string, unknown>;

export type ImageInput = { mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: Buffer };

export type ContentPart = { type: "text"; text: string } | { type: "image"; image: ImageInput };

export type ChatMessage = { role: "user" | "assistant"; content: string | ContentPart[] };

export type Usage = { inputTokens: number; outputTokens: number };

export type CompletionRequest = {
  model: string;
  system?: string;
  messages: ChatMessage[];
  maxTokens?: number;
  effort?: Effort;
  /** Ask for JSON matching this (already provider-safe) schema. */
  json?: { name: string; schema: JsonSchema };
  signal?: AbortSignal;
};

export type StopReason = "end" | "max_tokens" | "refusal" | "other";

export type CompletionResult = {
  text: string;
  usage: Usage;
  /** The model that actually answered (differs from the request after a server-side fallback). */
  model: string;
  stopReason: StopReason;
  refusalCategory?: string | null;
};

export type ImageGenRequest = { model: string; prompt: string; size: string; signal?: AbortSignal };
export type ImageGenResult = { image: Buffer; mimeType: "image/png" | "image/jpeg" | "image/webp"; usage: Usage; revisedPrompt?: string };

export type TranscribeRequest = { model: string; audio: Buffer; mimeType: string; language?: string; signal?: AbortSignal };
export type TranscribeResult = { text: string; usage: Usage };

/** What one provider adapter implements. Everything above it is provider-neutral. */
export interface ProviderAdapter {
  readonly id: AiProviderId;
  /** Capabilities the provider's API offers at all; each model's own list narrows this. */
  readonly capabilities: ReadonlySet<AiCapability>;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  generateImage?(req: ImageGenRequest): Promise<ImageGenResult>;
  transcribe?(req: TranscribeRequest): Promise<TranscribeResult>;
  listModels(signal?: AbortSignal): Promise<string[]>;
}

export type ConnectionConfig = {
  provider: AiProviderId;
  apiKey: string | null;
  baseUrl: string | null;
  structuredMode: StructuredMode;
  timeoutMs: number;
  /** Injected in tests; defaults to global fetch. */
  fetch?: typeof fetch;
};
