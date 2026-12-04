#!/usr/bin/env node
// A fake OpenAI-compatible model server for smoke tests and demos. No API key, no network,
// no cost. It answers /v1/models, /v1/chat/completions (shaped by the request's JSON schema)
// and /v1/images/generations. It is NOT a model: the text is canned, built from the topic.
//
//   node scripts/fake-llm.mjs            # listens on 127.0.0.1:11500
//   PORT=11600 HOST=0.0.0.0 node scripts/fake-llm.mjs
//
// Add a connection in Settings → AI: provider "OpenAI-compatible", base URL
// http://localhost:11500/v1 (or http://host.docker.internal:11500/v1 from docker compose),
// model "fake-writer" with Writing + Vision abilities.
//
// Test switches, put in the brief's topic:
//   [bad-json]   first reply is not JSON, so the repair loop runs
//   [url]        the body includes a URL that wasn't in the brief (guardrail test)
//   [slow]       waits 3 s before answering
import http from "node:http";
import zlib from "node:zlib";

const PORT = Number(process.env.PORT ?? 11500);
const HOST = process.env.HOST ?? "127.0.0.1";
const MODELS = ["fake-writer", "fake-vision", "fake-image"];

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" "));

function topicFrom(all) {
  const m = /Topic:\s*(.+)/i.exec(all) ?? /about, for relevance only[^:]*:\s*(.+)/i.exec(all);
  return (m?.[1] ?? "your announcement").replace(/\[(bad-json|url|slow)\]/g, "").trim() || "your announcement";
}
const languageFrom = (all) => /native ([A-Z][a-z]+) (?:\(|version)/.exec(all)?.[1] ?? null;
const maxFrom = (d = "") => Number(/max (\d[\d,]*)/.exec(d)?.[1]?.replace(/,/g, "") ?? 0) || null;
// Deliberately sloppy (accents become hyphens, cut mid-word) like a real model's slug can be;
// the server normalizes it.
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60) || "post";
const camel = (s) => s.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("");
const cap = (s, n) => (n && s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function stringFor(name, desc, t, i, flags) {
  const T = t.charAt(0).toUpperCase() + t.slice(1);
  const lang = flags.lang ? `(${flags.lang}) ` : "";
  const table = {
    title: `${T}: what you need to know`,
    subtitle: `A short guide to ${t}, with the details that matter.`,
    shortSummary: `Everything about ${t} in one quick read.`,
    body: `## ${T}\n\nHere is the short version of ${t}, written for people who want the facts without the fluff.\n\n- What it is and who it's for\n- How to get started this week\n- Where to find more details\n\nReply with your questions and we'll answer them.${flags.url ? "\n\nBook now at https://deals.example.net/offer" : ""}`,
    callToAction: "Tell us what you think in the comments.",
    metaDescription: `${T}: what it is, who it's for and how to start. A short, practical guide.`,
    slug: slugify(t),
    primaryKeyword: t.split(/\s+/).slice(0, 3).join(" ").toLowerCase(),
    category: "Announcements",
    message: `${T} is here. We put together the essentials so you can decide in two minutes whether it's for you. Questions? Ask below.`,
    caption: `${T}, explained in one post. Save this for later and share it with someone who needs it.`,
    text: `${T}\n\nThe essentials in three lines:\n• what it is\n• who it's for\n• how to start`,
    description: `${T}. In this video we cover what it is, who it's for and how to get started.\n\nChapters and links are in the comments.`,
    altText: "A steaming glass of masala chai on a wooden table next to a small plate of biscuits.",
    reason: "No problems found.",
    value: `${T}, said a little differently.`,
  };
  let s = table[name] ?? `${T} ${name}`;
  if (name === "keywords" || name === "topics") s = [`${t.split(/\s+/)[0] ?? "post"}`, "guide", "how to start", "tips", "basics"][i] ?? `idea ${i}`;
  if (name === "tags") s = [t.split(/\s+/).slice(0, 2).join(" "), "guide", "announcement", "tips", "news"][i] ?? `tag ${i}`;
  if (name === "hashtags") s = [camel(t).slice(0, 40) || "Update", "Guide", "HowTo", "Tips", "NewThisWeek", "LearnSomething"][i] ?? `Tag${String.fromCharCode(65 + i)}`;
  if (name === "slug" || name === "hashtags") return s;
  return cap(lang + s, maxFrom(desc));
}

function sample(schema, name, ctx, i = 0) {
  if (!schema) return null;
  if (schema.anyOf) return sample(schema.anyOf.find((s) => s.type !== "null") ?? schema.anyOf[0], name, ctx, i);
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  switch (schema.type) {
    case "object":
      return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, sample(v, k, ctx)]));
    case "array": {
      if (name === "findings") return [];
      const n = name === "hashtags" ? 6 : name === "tags" ? 5 : 3;
      return Array.from({ length: n }, (_, j) => sample(schema.items, name, ctx, j));
    }
    case "string":
      return stringFor(name, schema.description, ctx.topic, i, ctx);
    case "boolean":
      return name === "ok";
    case "number":
    case "integer":
      return 1;
    default:
      return null;
  }
}

// ---------- tiny PNG encoder (solid colour), for /v1/images/generations ----------
function png(w, h, [r, g, b]) {
  const crc = (buf) => zlib.crc32(buf);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") : {};
    const url = req.url.replace(/^\/v1/, "");
    console.log(new Date().toISOString().slice(11, 19), req.method, req.url, body.model ?? "");

    if (req.method === "GET" && url === "/models") return send(res, 200, { object: "list", data: MODELS.map((id) => ({ id, object: "model", owned_by: "fake" })) });

    if (req.method === "POST" && url === "/images/generations") {
      const [w, h] = String(body.size ?? "1024x1024").split("x").map((n) => Math.min(Number(n) || 512, 512));
      return send(res, 200, { created: Date.now() / 1000, data: [{ b64_json: png(w, h, [43, 89, 255]).toString("base64"), revised_prompt: body.prompt }] });
    }

    if (req.method === "POST" && url === "/chat/completions") {
      const all = (body.messages ?? []).map((m) => textOf(m.content)).join("\n");
      const flags = { topic: topicFrom(all), url: /\[url\]/.test(all), lang: languageFrom(all) };
      if (/\[slow\]/.test(all)) await new Promise((r) => setTimeout(r, 3000));
      const schema = body.response_format?.json_schema?.schema;
      let content;
      if (/\[bad-json\]/.test(all) && body.messages.length <= 2) content = "Sure! Here is your content package (not JSON, on purpose).";
      else if (schema) content = JSON.stringify(sample(schema, "root", flags));
      else content = `Fake reply about ${flags.topic}.`;
      const prompt_tokens = Math.ceil(all.length / 4);
      return send(res, 200, {
        id: `fake-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
        usage: { prompt_tokens, completion_tokens: Math.ceil(content.length / 4), total_tokens: prompt_tokens + Math.ceil(content.length / 4) },
      });
    }
    send(res, 404, { error: { message: `No route ${req.method} ${req.url}` } });
  })
  .listen(PORT, HOST, () => console.log(`fake LLM on http://${HOST}:${PORT}/v1 (models: ${MODELS.join(", ")})`));
