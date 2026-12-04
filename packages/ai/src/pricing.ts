import type { AiCapability, AiModelConfig, AiProviderId } from "@posthub/core";
import type { Usage } from "./types";

/** USD cost of one call; null when the connection has no price for the model. */
export function costUsd(usage: Usage, model: Pick<AiModelConfig, "inputPricePerM" | "outputPricePerM"> | undefined): number | null {
  if (!model || model.inputPricePerM === null || model.outputPricePerM === null) return null;
  return (usage.inputTokens * model.inputPricePerM + usage.outputTokens * model.outputPricePerM) / 1_000_000;
}

type Suggestion = AiModelConfig & { label: string };

/**
 * Models offered when a connection is first added. Anthropic prices are first-party API
 * list prices (USD per 1M tokens) at the time of writing; other providers change prices
 * often, so their prices are left for the user to fill in rather than guessed.
 */
export const SUGGESTED_MODELS: Record<AiProviderId, Suggestion[]> = {
  anthropic: [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5 (most capable)", capabilities: ["text", "vision"], inputPricePerM: 4, outputPricePerM: 20 },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", capabilities: ["text", "vision"], inputPricePerM: 2, outputPricePerM: 10 },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest)", capabilities: ["text", "vision"], inputPricePerM: 0.1, outputPricePerM: 0.5 },
  ],
  openai: [],
  gemini: [],
  openai_compatible: [],
};

/** A reasonable starting capability list for a model id the user typed or picked. */
export function guessCapabilities(provider: AiProviderId, id: string): AiCapability[] {
  const m = id.toLowerCase();
  if (/whisper|transcribe|speech-to-text|stt/.test(m)) return ["transcription"];
  if (/dall-e|gpt-image|imagen|stable-diffusion|sdxl|flux/.test(m)) return ["image"];
  if (provider === "anthropic") return ["text", "vision"];
  if (/vision|llava|vl\b|-vl|pixtral|gemma3|gemma-3|llama3\.2-vision|minicpm-v|qwen2\.5vl|qwen.*vl|gpt-4o|gpt-4\.1|gpt-5|gemini/.test(m)) return ["text", "vision"];
  return ["text"];
}
