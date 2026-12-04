#!/usr/bin/env node
// A fake Telegram Bot API for smoke tests and demos. Nothing reaches Telegram. It answers the
// methods PostHub uses (getMe, getChat, getChatMember, sendMessage, sendPhoto, sendVideo,
// sendMediaGroup) and remembers what was "posted" so a test can check it.
//
//   node scripts/fake-telegram.mjs              # listens on 127.0.0.1:11600
//   PORT=11700 HOST=0.0.0.0 node scripts/fake-telegram.mjs
//
// Point PostHub at it with TELEGRAM_API_BASE=http://localhost:11600 (from docker compose:
// http://host.docker.internal:11600). Any token shaped like 123456789:AAAA… works, except one
// containing "BADTOKEN" (401).
//
// The channel's username picks how it behaves:
//   @anything         posts normally
//   @flaky…           the first post answers 429 (retry after 1 s), then works
//   @kicked…          posting answers 403: the bot was removed
//   @drop…            the connection is cut after the request arrives (did it post? unknown)
//   @slow…            answers after 2 s
//   @norights…        the bot is an admin without "Post messages"
//   @notfound…        getChat says the chat doesn't exist
//
// GET  /sent[?chat=name]  what was posted, newest last
// POST /reset             forget everything
import http from "node:http";

const PORT = Number(process.env.PORT ?? 11600);
const HOST = process.env.HOST ?? "127.0.0.1";
const BOT = { id: 7000000001, is_bot: true, first_name: "PostHub test bot", username: "posthub_fake_bot" };

/** chat id → username, filled in by getChat. Ids are derived from the name, so restarts agree. */
const chats = new Map();
let sent = [];
const seen = new Map(); // chat → number of send attempts
let nextMessageId = 100;

const idFor = (name) => {
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 1_000_000_000;
  return -1000000000000 - h;
};
const nameOf = (chatId) => {
  const s = String(chatId);
  if (s.startsWith("@")) return s.slice(1).toLowerCase();
  return chats.get(s) ?? null;
};

const ok = (result) => [200, { ok: true, result }];
const fail = (code, description, parameters) => [code, { ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) }];

async function readParams(req, raw) {
  const type = req.headers["content-type"] ?? "";
  if (type.includes("multipart/form-data")) {
    // Let the platform parse multipart for us.
    const form = await new Request("http://x/", { method: "POST", headers: { "content-type": type }, body: raw }).formData();
    const out = {};
    for (const [k, v] of form.entries()) out[k] = typeof v === "string" ? v : { file: v.name, size: v.size, type: v.type };
    return out;
  }
  if (!raw.length) return {};
  return JSON.parse(raw.toString("utf8"));
}

function behaviour(name) {
  for (const k of ["flaky", "kicked", "drop", "slow", "norights", "notfound"]) if (name?.startsWith(k)) return k;
  return "normal";
}

async function handle(method, p, socket) {
  if (method === "getMe") return ok(BOT);

  if (method === "getChat") {
    const s = String(p.chat_id ?? "");
    if (s.startsWith("@")) {
      const name = s.slice(1).toLowerCase();
      if (behaviour(name) === "notfound") return fail(400, "Bad Request: chat not found");
      const id = idFor(name);
      chats.set(String(id), name);
      return ok({ id, type: "channel", title: `Fake ${name}`, username: name });
    }
    if (/^-100\d+$/.test(s)) return ok({ id: Number(s), type: "channel", title: `Private ${s.slice(-4)}` });
    return fail(400, "Bad Request: chat not found");
  }

  if (method === "getChatMember") {
    const name = nameOf(p.chat_id);
    return ok({ user: BOT, status: "administrator", can_post_messages: behaviour(name) !== "norights", can_edit_messages: true, can_delete_messages: true });
  }

  if (["sendMessage", "sendPhoto", "sendVideo", "sendMediaGroup"].includes(method)) {
    const name = nameOf(p.chat_id) ?? String(p.chat_id);
    const b = behaviour(name);
    const isTest = method === "sendMessage" && /PostHub is connected/.test(p.text ?? "");
    if (!isTest) {
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      if (b === "kicked") return fail(403, "Forbidden: bot was kicked from the channel chat");
      if (b === "flaky" && n === 1) return fail(429, "Too Many Requests: retry after 1", { retry_after: 1 });
      if (b === "drop") {
        socket.destroy();
        return null;
      }
      if (b === "slow") await new Promise((r) => setTimeout(r, 2000));
    }
    const count = method === "sendMediaGroup" ? JSON.parse(p.media ?? "[]").length : 1;
    const ids = Array.from({ length: count }, () => nextMessageId++);
    const at = new Date().toISOString();
    sent.push({ chat: name, method, text: p.text ?? p.caption ?? JSON.parse(p.media ?? "[]")[0]?.caption ?? "", parseMode: p.parse_mode ?? null, files: Object.keys(p).filter((k) => typeof p[k] === "object" && p[k]?.file), messageIds: ids, at, test: isTest });
    const message = (id) => ({ message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: Number(p.chat_id) || idFor(name), type: "channel", username: name } });
    return ok(method === "sendMediaGroup" ? ids.map(message) : message(ids[0]));
  }

  return fail(404, "Not Found: method not found");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && url.pathname === "/sent") {
    const chat = url.searchParams.get("chat")?.replace(/^@/, "").toLowerCase();
    return send(200, chat ? sent.filter((s) => s.chat === chat) : sent);
  }
  if (req.method === "POST" && url.pathname === "/reset") {
    sent = [];
    seen.clear();
    return send(200, { ok: true });
  }

  const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
  if (!m) return send(404, { ok: false, error_code: 404, description: "Not Found" });
  const [, token, method] = m;
  if (!/^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(token) || token.includes("BADTOKEN")) return send(401, { ok: false, error_code: 401, description: "Unauthorized" });

  let params;
  try {
    params = await readParams(req, raw);
  } catch {
    return send(400, { ok: false, error_code: 400, description: "Bad Request: can't parse request" });
  }
  const out = await handle(method, params, req.socket);
  if (!out) return; // connection cut on purpose
  const [code, body] = out;
  console.log(`${new Date().toISOString()} ${method} ${params.chat_id ?? ""} → ${code}`);
  send(code, body);
});

server.listen(PORT, HOST, () => console.log(`fake Telegram Bot API on http://${HOST}:${PORT}`));
