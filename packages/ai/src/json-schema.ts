import { z } from "zod";
import type { JsonSchema } from "./types";

/**
 * Zod → a JSON Schema every provider's structured-output mode accepts.
 *
 * Providers support a strict subset (Anthropic and OpenAI strict mode: every object has
 * additionalProperties:false and lists all keys as required; no length/numeric/pattern
 * keywords). We strip what they reject and move limits into `description`, so the model
 * still sees "max 160 characters". The full Zod schema validates the answer afterwards,
 * which is where the limits are actually enforced (and repaired).
 *
 * Rule for AI output schemas: no optional fields. Use "" / [] for "nothing". Anything
 * optional throws here so a schema that would break strict mode never ships.
 */
const DROP = new Set([
  "$schema", "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "exclusiveMinimum",
  "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems", "default", "examples",
]);

export function toProviderSchema(schema: z.ZodType): JsonSchema {
  const raw = z.toJSONSchema(schema, { io: "input", unrepresentable: "throw" }) as JsonSchema;
  return clean(raw, "$") as JsonSchema;
}

function describeLimits(node: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof node.maxLength === "number") out.push(`max ${node.maxLength} characters`);
  if (typeof node.minLength === "number" && node.minLength > 0) out.push(`at least ${node.minLength} characters`);
  if (typeof node.maxItems === "number") out.push(`at most ${node.maxItems} items`);
  if (typeof node.minItems === "number" && node.minItems > 0) out.push(`at least ${node.minItems} items`);
  if (typeof node.pattern === "string") out.push(`must match ${node.pattern}`);
  return out;
}

function clean(node: unknown, path: string): unknown {
  if (Array.isArray(node)) return node.map((n, i) => clean(n, `${path}[${i}]`));
  if (!node || typeof node !== "object") return node;
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const limits = describeLimits(src);

  for (const [k, v] of Object.entries(src)) {
    if (DROP.has(k)) continue;
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, clean(pv, `${path}.${pk}`)]));
    } else {
      out[k] = clean(v, `${path}.${k}`);
    }
  }
  if (limits.length) {
    const d = typeof out.description === "string" && out.description ? `${out.description} ` : "";
    out.description = `${d}(${limits.join(", ")})`;
  }
  if (out.type === "object") {
    const keys = Object.keys((out.properties as object | undefined) ?? {});
    const required = new Set((src.required as string[] | undefined) ?? []);
    const missing = keys.filter((k) => !required.has(k));
    if (missing.length) throw new Error(`AI output schema has optional field(s) at ${path}: ${missing.join(", ")}. Use "" or [] instead.`);
    out.required = keys;
    out.additionalProperties = false;
  }
  return out;
}

/**
 * Pull the JSON value out of a model reply. Handles ```json fences and chatter before or
 * after the object, which local models produce even in JSON mode.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through */
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      /* fall through */
    }
  }
  const start = trimmed.search(/[[{]/);
  const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
  if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
  throw new SyntaxError("No JSON object found in the reply");
}

/** Readable list of Zod issues for a repair prompt. */
export function describeIssues(error: z.ZodError, limit = 25): string {
  return error.issues
    .slice(0, limit)
    .map((i) => `- ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("\n");
}
