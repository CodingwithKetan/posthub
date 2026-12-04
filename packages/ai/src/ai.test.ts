import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { applyProposal, cleanHashtag, cleanHashtags, markManual } from "@posthub/core";
import { createAdapter, createAiClient, type UsageEvent } from "./client";
import { packageChanges, packageOutputSchema, type PackageOutput } from "./content";
import { AiError } from "./errors";
import { allowedUrlsFrom, checkText } from "./guardrails";
import { extractJson, toProviderSchema } from "./json-schema";
import { renderTemplate, TEMPLATES, unknownVariables } from "./prompts";
import type { CompletionRequest, CompletionResult, ConnectionConfig, ProviderAdapter } from "./types";

// ---------- helpers ----------
type Call = { url: string; init: RequestInit; body: Record<string, unknown> };
function mockFetch(responses: Array<{ status?: number; json: unknown }>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : {} });
    const next = responses.shift() ?? { status: 500, json: { error: "no more mock responses" } };
    return new Response(JSON.stringify(next.json), { status: next.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}
const cfg = (over: Partial<ConnectionConfig>): ConnectionConfig => ({ provider: "anthropic", apiKey: "sk-ant-test-key-000000000000", baseUrl: null, structuredMode: "json_schema", timeoutMs: 5_000, ...over });

function fakeAdapter(replies: Array<Partial<CompletionResult>>): ProviderAdapter & { requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  return {
    id: "openai_compatible",
    capabilities: new Set(["text", "vision"]),
    requests,
    async complete(req) {
      requests.push(structuredClone({ ...req, signal: undefined }));
      const r = replies.shift()!;
      return { text: "", usage: { inputTokens: 10, outputTokens: 5 }, model: req.model, stopReason: "end", ...r };
    },
    async listModels() {
      return [];
    },
  };
}

// ---------- schema conversion ----------
describe("toProviderSchema", () => {
  it("makes every object strict and moves limits into descriptions", () => {
    const s = toProviderSchema(packageOutputSchema(["instagram", "youtube"], true)) as any;
    const walk = (n: any): void => {
      if (n?.type === "object") {
        expect(n.additionalProperties).toBe(false);
        expect(n.required).toEqual(Object.keys(n.properties));
      }
      for (const v of Object.values(n ?? {})) if (v && typeof v === "object") walk(v);
      expect(n?.maxLength).toBeUndefined();
      expect(n?.pattern).toBeUndefined();
    };
    walk(s);
    expect(s.properties.seo.properties.metaDescription.description).toMatch(/max 160 characters/);
    expect(s.properties.variants.properties.youtube.properties.description.description).toMatch(/5000 bytes/);
    expect(s.properties.variants.properties.instagram.properties.caption.description).toMatch(/2200 characters/);
  });

  it("refuses schemas with optional fields", () => {
    expect(() => toProviderSchema(z.object({ a: z.string().optional() }))).toThrow(/optional field/);
  });
});

describe("extractJson", () => {
  it("handles fences and chatter", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! Here it is: {"a":[1,2]} Hope that helps')).toEqual({ a: [1, 2] });
    expect(() => extractJson("no json here")).toThrow();
  });
});

// ---------- structured output + repair ----------
describe("generateStructured", () => {
  const schema = z.object({ title: z.string().max(10) });

  it("repairs invalid output by sending the issues back, and sums usage", async () => {
    const adapter = fakeAdapter([{ text: '{"title":"far too long a title"}' }, { text: '{"title":"Short"}' }]);
    const events: UsageEvent[] = [];
    const ai = createAiClient({ adapter, model: "m", modelCapabilities: ["text"], onUsage: (e) => void events.push(e) });
    const res = await ai.generateStructured({ task: "copywriting", operation: "t", prompt: "go", schema, name: "x" });
    expect(res.data).toEqual({ title: "Short" });
    expect(res.attempts).toBe(2);
    expect(res.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(events.map((e) => e.attempt)).toEqual([1, 2]);
    const repair = adapter.requests[1]!.messages.at(-1)!.content as string;
    expect(repair).toMatch(/title/);
    expect(adapter.requests[1]!.messages).toHaveLength(3);
  });

  it("gives up after the repair budget with invalid_output", async () => {
    const adapter = fakeAdapter([{ text: "nope" }, { text: "{}" }, { text: '{"title":5}' }]);
    const ai = createAiClient({ adapter, model: "m", modelCapabilities: ["text"] });
    await expect(ai.generateStructured({ task: "copywriting", operation: "t", prompt: "go", schema, name: "x" })).rejects.toMatchObject({ kind: "invalid_output" });
  });

  it("does not repair refusals or truncation", async () => {
    const refusing = fakeAdapter([{ stopReason: "refusal", refusalCategory: "cyber" }]);
    const ai = createAiClient({ adapter: refusing, model: "m", modelCapabilities: ["text"] });
    await expect(ai.generateStructured({ task: "copywriting", operation: "t", prompt: "go", schema, name: "x" })).rejects.toMatchObject({ kind: "refused" });
    expect(refusing.requests).toHaveLength(1);
    const cut = createAiClient({ adapter: fakeAdapter([{ text: '{"ti', stopReason: "max_tokens" }]), model: "m", modelCapabilities: ["text"] });
    await expect(cut.generateStructured({ task: "copywriting", operation: "t", prompt: "go", schema, name: "x" })).rejects.toMatchObject({ kind: "truncated" });
  });

  it("refuses tasks the model isn't configured for", async () => {
    const ai = createAiClient({ adapter: fakeAdapter([]), model: "m", modelCapabilities: ["text"] });
    await expect(ai.describeImage({ task: "vision", operation: "alt", prompt: "x", image: { mimeType: "image/png", data: Buffer.from("x") } })).rejects.toMatchObject({ kind: "unsupported" });
  });
});

// ---------- adapters over mocked HTTP ----------
describe("anthropic adapter", () => {
  const ok = (text: string, extra: object = {}) => ({
    json: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_details: null, usage: { input_tokens: 12, output_tokens: 7 }, ...extra },
  });

  it("sends native JSON output, effort and refusal fallback for Opus 5.5", async () => {
    const m = mockFetch([ok('{"title":"Hi"}')]);
    const adapter = createAdapter(cfg({ fetch: m.fetch }));
    const res = await adapter.complete({ model: "claude-opus-5-5", system: "sys", messages: [{ role: "user", content: "go" }], effort: "medium", json: { name: "x", schema: { type: "object" } } });
    expect(res).toMatchObject({ text: '{"title":"Hi"}', stopReason: "end", usage: { inputTokens: 12, outputTokens: 7 } });
    const call = m.calls[0]!;
    expect(call.url).toContain("/v1/messages");
    expect(call.body).toMatchObject({ model: "claude-opus-5-5", system: "sys", fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema", schema: { type: "object" } } } });
    expect(call.body.thinking).toBeUndefined();
    expect(new Headers(call.init.headers).get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  });

  it("puts the schema in the prompt for models without native JSON output, and no fallbacks for Haiku", async () => {
    const m = mockFetch([ok("{}", { model: "claude-haiku-5-5" }), ok("{}", { model: "claude-3-haiku" })]);
    const adapter = createAdapter(cfg({ fetch: m.fetch }));
    await adapter.complete({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "go" }], json: { name: "x", schema: { type: "object" } } });
    expect(m.calls[0]!.body.fallbacks).toBeUndefined();
    await adapter.complete({ model: "claude-3-haiku-20240307", messages: [{ role: "user", content: "go" }], json: { name: "x", schema: { type: "object" } } });
    expect(m.calls[1]!.body.output_config).toBeUndefined();
    expect(String(m.calls[1]!.body.system)).toMatch(/JSON Schema/);
  });

  it("reports refusals and maps auth errors", async () => {
    const m = mockFetch([ok("partial", { stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "" } }), { status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } }]);
    const adapter = createAdapter(cfg({ fetch: m.fetch }));
    const r = await adapter.complete({ model: "claude-opus-5-5", messages: [{ role: "user", content: "go" }] });
    expect(r).toMatchObject({ stopReason: "refusal", text: "", refusalCategory: "cyber" });
    await expect(adapter.complete({ model: "claude-opus-5-5", messages: [{ role: "user", content: "go" }] })).rejects.toMatchObject({ kind: "auth" });
  });

  it("sends images as base64 blocks", async () => {
    const m = mockFetch([ok("A cup of chai.")]);
    await createAdapter(cfg({ fetch: m.fetch })).complete({ model: "claude-opus-5-5", messages: [{ role: "user", content: [{ type: "image", image: { mimeType: "image/jpeg", data: Buffer.from("img") } }, { type: "text", text: "describe" }] }] });
    const content = (m.calls[0]!.body.messages as any[])[0].content;
    expect(content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from("img").toString("base64") } });
  });
});

describe("openai adapters", () => {
  const completion = (content: string, finish = "stop") => ({
    json: { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content, refusal: null }, finish_reason: finish }], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } },
  });

  it("OpenAI uses strict json_schema and max_completion_tokens", async () => {
    const m = mockFetch([completion("{}")]);
    await createAdapter(cfg({ provider: "openai", apiKey: "sk-test-0000000000000000", fetch: m.fetch })).complete({ model: "gpt-4.1", messages: [{ role: "user", content: "go" }], json: { name: "pkg", schema: { type: "object" } } });
    expect(m.calls[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(m.calls[0]!.body).toMatchObject({ max_completion_tokens: 16000, response_format: { type: "json_schema", json_schema: { name: "pkg", strict: true } } });
  });

  it("local servers: no key needed, base URL respected, schema in prompt when asked", async () => {
    const m = mockFetch([completion("{}"), completion("cut", "length")]);
    const adapter = createAdapter(cfg({ provider: "openai_compatible", apiKey: null, baseUrl: "http://host.docker.internal:11434/v1", structuredMode: "prompt", fetch: m.fetch }));
    await adapter.complete({ model: "llama3.1", messages: [{ role: "user", content: "go" }], json: { name: "pkg", schema: { type: "object" } } });
    const c = m.calls[0]!;
    expect(c.url).toBe("http://host.docker.internal:11434/v1/chat/completions");
    expect(c.body.max_tokens).toBe(16000);
    expect(c.body.response_format).toBeUndefined();
    expect(JSON.stringify(c.body.messages)).toMatch(/JSON Schema/);
    const r = await adapter.complete({ model: "llama3.1", messages: [{ role: "user", content: "go" }] });
    expect(r.stopReason).toBe("max_tokens");
  });

  it("maps connection failures to a network error", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const adapter = createAdapter(cfg({ provider: "openai_compatible", apiKey: null, baseUrl: "http://localhost:1/v1", fetch: failing, timeoutMs: 2_000 }));
    await expect(adapter.complete({ model: "x", messages: [{ role: "user", content: "go" }] })).rejects.toMatchObject({ kind: "network" });
  }, 20_000);
});

describe("gemini adapter", () => {
  it("sends the key in a header, asks for JSON, ignores thought parts, detects safety blocks", async () => {
    const m = mockFetch([
      { json: { candidates: [{ content: { parts: [{ text: "thinking…", thought: true }, { text: '{"a":1}' }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 4 } } },
      { json: { candidates: [{ finishReason: "SAFETY" }] } },
    ]);
    const adapter = createAdapter(cfg({ provider: "gemini", apiKey: "AIzaTestKey", fetch: m.fetch }));
    const r = await adapter.complete({ model: "gemini-2.5-flash", system: "s", messages: [{ role: "user", content: "go" }], json: { name: "x", schema: { type: "object" } } });
    expect(r).toMatchObject({ text: '{"a":1}', usage: { inputTokens: 5, outputTokens: 6 } });
    expect(m.calls[0]!.url).toContain("/v1beta/models/gemini-2.5-flash:generateContent");
    expect(new Headers(m.calls[0]!.init.headers).get("x-goog-api-key")).toBe("AIzaTestKey");
    expect(m.calls[0]!.url).not.toContain("AIza");
    expect(m.calls[0]!.body).toMatchObject({ generationConfig: { responseMimeType: "application/json" } });
    const blocked = await adapter.complete({ model: "gemini-2.5-flash", messages: [{ role: "user", content: "go" }] });
    expect(blocked.stopReason).toBe("refusal");
  });
});

describe("AiError", () => {
  it("scrubs secrets from provider detail", () => {
    const e = new AiError("auth", { detail: "bad key sk-ant-abcdefghijklmnopqrstuvwxyz" });
    expect(e.detail).not.toContain("abcdefghijklmnop");
  });
});

// ---------- guardrails ----------
describe("guardrails", () => {
  const ctx = { allowedUrls: allowedUrlsFrom({ canonicalUrl: "https://kulhad.cafe/menu", notes: "Order at www.kulhad.cafe/order. 20% off on Fridays", topic: "Monsoon chai" }), bannedClaims: ["best in India"], dontWords: ["cheap", "सस्ता"], sourceText: "Monsoon chai. 20% off on Fridays" };

  it("blocks invented URLs but allows the brief's own (trailing punctuation/slash tolerated)", () => {
    expect(checkText("/text/body", "See https://kulhad.cafe/menu/. Or https://kulhad.cafe/order.", ctx).map((f) => f.match)).toEqual([]);
    const f = checkText("/text/body", "Details at https://kulhad-cafe.example.com/deals", ctx);
    expect(f).toMatchObject([{ severity: "block", code: "invented_url" }]);
  });

  it("flags banned claims, brand don't-words (any script), unsourced figures and promises", () => {
    const codes = (t: string) => checkText("/x", t, ctx).map((f) => `${f.severity}:${f.code}`);
    expect(codes("The best in India chai")).toEqual(["block:banned_claim"]);
    expect(codes("Not cheap, just good")).toEqual(["warn:dont_word"]);
    expect(codes("सबसे सस्ता")).toEqual(["warn:dont_word"]);
    expect(codes("cheaper today")).toEqual([]);
    expect(codes("20% off this Friday")).toEqual([]);
    expect(codes("Loved by 95% of customers")).toEqual(["warn:unsourced_figure"]);
    expect(codes("Guaranteed results")).toEqual(["warn:promise"]);
  });
});

// ---------- hashtags ----------
describe("hashtag cleaner", () => {
  it("cleans to CamelCase without # and dedupes", () => {
    expect(cleanHashtag("#morning routine")).toBe("MorningRoutine");
    expect(cleanHashtag("self-care!!")).toBe("SelfCare");
    expect(cleanHashtag("NASA")).toBe("NASA");
    expect(cleanHashtag("MONSOON")).toBe("Monsoon");
    expect(cleanHashtag("चाय प्रेमी")).toBe("चायप्रेमी");
    expect(cleanHashtag("2024")).toBeNull();
    expect(cleanHashtag("###")).toBeNull();
    expect(cleanHashtags(["chai", "#Chai", "chai lover", "spam"], { banned: ["#spam"], max: 5 })).toEqual(["Chai", "ChaiLover"]);
  });
});

// ---------- provenance-aware merge ----------
describe("applyProposal", () => {
  it("never silently overwrites a manual edit, but fills empty and AI fields", () => {
    const pkg = { text: { title: "My own title", body: "" } };
    const prov = markManual({}, "/text/title", "2026-01-01T00:00:00.000Z");
    const changes = [
      { pointer: "/text/title", value: "AI title", source: "ai" as const },
      { pointer: "/text/body", value: "AI body", source: "ai" as const },
      { pointer: "/platformOverrides/instagram/caption", value: "IG", source: "ai" as const },
    ];
    const r = applyProposal(pkg, prov, changes, { generationId: "a".repeat(24) });
    expect(r.pkg).toEqual({ text: { title: "My own title", body: "AI body" }, platformOverrides: { instagram: { caption: "IG" } } });
    expect(r.conflicts).toEqual([{ pointer: "/text/title", current: "My own title", proposed: "AI title" }]);
    expect(r.provenance["/text/body"]).toMatchObject({ source: "ai", generationId: "a".repeat(24) });
    const accepted = applyProposal(pkg, prov, changes, { accept: new Set(["/text/title"]) });
    expect(accepted.pkg.text.title).toBe("AI title");
    expect(pkg.text.title).toBe("My own title"); // input untouched
  });
});

// ---------- templates & package mapping ----------
describe("prompt templates", () => {
  it("rejects unknown variables and renders empty values as (none)", () => {
    expect(unknownVariables("package", "{{topic}} {{tpoic}}")).toEqual(["tpoic"]);
    expect(unknownVariables("package", TEMPLATES.package.body)).toEqual([]);
    for (const [key, t] of Object.entries(TEMPLATES)) expect(unknownVariables(key as never, t.body), key).toEqual([]);
    expect(renderTemplate("Tone: {{tone}}", { tone: " " })).toBe("Tone: (none)");
  });
});

describe("packageChanges", () => {
  const out: PackageOutput = {
    text: { title: "T", subtitle: "S", shortSummary: "Sum", body: "B", callToAction: "CTA" },
    seo: { metaDescription: "M", slug: "t", primaryKeyword: "k", keywords: ["k"] },
    taxonomy: { tags: ["monsoon chai"], hashtags: [], category: "Food", topics: [] },
    variants: { instagram: { caption: "C", hashtags: ["#chai", "spam", "rainy day"] } },
  };
  it("cleans hashtags, applies brand lists, derives hashtags from tags when none were given", () => {
    const voice = { name: "V", description: "", doWords: [], dontWords: [], examples: [], alwaysHashtags: ["KulhadCafe"], bannedHashtags: ["spam"] };
    const ch = packageChanges(out, ["instagram"], voice);
    const by = Object.fromEntries(ch.map((c) => [c.pointer, c]));
    expect(by["/platformOverrides/instagram/hashtags"]!.value).toEqual(["KulhadCafe", "Chai", "RainyDay"]);
    expect(by["/taxonomy/hashtags"]).toMatchObject({ source: "derived", derivedFrom: "/taxonomy/tags", value: ["KulhadCafe", "MonsoonChai"] });
    expect(by["/disclosure/aiGenerated"]!.value).toBe(true);
  });
});
