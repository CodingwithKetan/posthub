import type { JsonSchema } from "../types";

/** For providers/modes without native JSON-schema output: the schema goes in the prompt. */
export function schemaInstruction(schema: JsonSchema): string {
  return [
    "Reply with a single JSON object and nothing else: no Markdown fences, no explanation.",
    "It must match this JSON Schema exactly (every property is required; use \"\" or [] when there is nothing to say):",
    JSON.stringify(schema),
  ].join("\n");
}

export const DEFAULT_TIMEOUT_MS = 300_000;
