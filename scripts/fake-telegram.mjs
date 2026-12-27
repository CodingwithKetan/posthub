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
// Groups (Phase 10 member lists). A name starting with "group" is a supergroup, "basicgroup" a
// basic group; the rest of the name picks how its member list behaves:
//   @group…           12 members (owner, admins, the bot, a deleted account, two visible phones)
//   @groupbig…        450 members, read in pages of 200
//   @groupnotadmin…   the bot is only a member: Telegram answers CHAT_ADMIN_REQUIRED
//   @groupflood…      the first read answers FLOOD_WAIT_120
// Member lists come from GET /mtproto/bot<token>/participants?chat=<id>&offset=&limit=, which
// stands in for MTProto's channels.getParticipants (PostHub's TELEGRAM_MTPROTO_FAKE_BASE).
// Post numbers (Analytics) come from GET /mtproto/bot<token>/messages?chat=<id>&ids=1,2, which
// stands in for channels.getMessages: a channel post's views grow with its age; groups have no
// views, only reactions and replies. A message this fake didn't send counts as deleted.
// getChatMemberCount answers a steady count that grows by 7 with every post.
//
// GET  /sent[?chat=name]  what was posted, newest last
// GET  /member-reads      how many member pages were asked for, by chat
// POST /reset             forget everything
import http from "node:http";

const PORT = Number(process.env.PORT ?? 11600);
const HOST = process.env.HOST ?? "127.0.0.1";
const BOT = { id: 7000000001, is_bot: true, first_name: "PostHub test bot", username: "posthub_fake_bot" };

/** chat id → username, filled in by getChat. Ids are derived from the name, so restarts agree. */
const chats = new Map();
let sent = [];
const seen = new Map(); // chat → number of send attempts
const memberReads = new Map(); // chat → member pages asked for
const flooded = new Set(); // chats that already answered FLOOD_WAIT once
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

/** Supergroup, basic group or channel, from the name. */
const chatKind = (name) => (name?.startsWith("basicgroup") ? "group" : name?.startsWith("group") ? "supergroup" : "channel");
const groupBehaviour = (name) => (name?.includes("notadmin") ? "notadmin" : name?.includes("flood") ? "flood" : name?.includes("big") ? "big" : "normal");

const FIRST = ["Aarav", "Diya", "Kabir", "Ananya", "Vihaan", "Isha", "Arjun", "Meera", "Rohan", "Sara", "Ishaan", "Tara", "Neel", "Riya", "Dev", "Kavya"];
const LAST = ["Sharma", "Iyer", "Khan", "Patel", "Das", "Reddy", "Nair", "Gill", "Bose", "Menon", "", "Joshi"];
/** The group's members, the same on every read. Index 0 owns the group; the bot is an admin. */
function membersOf(name) {
  const n = groupBehaviour(name) === "big" ? 450 : 12;
  const out = [];
  for (let i = 0; i < n; i++) {
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 7) % LAST.length];
    out.push({
      userId: String(5_000_000_000 + i * 7919),
      firstName: i === 3 ? "" : first,
      lastName: i === 3 ? "" : last,
      username: i === 3 || i % 3 === 0 ? null : `${first}_${last || "x"}${i}`.toLowerCase(),
      // Telegram shows a number only when the member's privacy settings allow it.
      phone: i === 7 || i === 8 ? `+9198200${String(10000 + i).slice(-5)}` : null,
      isBot: false,
      isPremium: i % 5 === 4,
      isDeleted: i === 3,
      role: i === 0 ? "creator" : i === 1 || i === 2 ? "admin" : i % 97 === 50 ? "restricted" : "member",
      joinedAt: new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString(),
    });
  }
  out.splice(1, 0, { userId: String(BOT.id), firstName: BOT.first_name, lastName: "", username: BOT.username, phone: null, isBot: true, isPremium: false, isDeleted: false, role: "admin", joinedAt: "2026-01-01T00:00:00.000Z" });
  return out;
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
      const kind = chatKind(name);
      // Basic groups have short negative ids; supergroups and channels -100….
      const id = kind === "group" ? -(4_000_000_000 + (Math.abs(idFor(name)) % 1_000_000)) : idFor(name);
      chats.set(String(id), name);
      return ok({ id, type: kind, title: `Fake ${name}`, username: name });
    }
    if (/^-100\d+$/.test(s)) return ok({ id: Number(s), type: "channel", title: `Private ${s.slice(-4)}` });
    return fail(400, "Bad Request: chat not found");
  }

  if (method === "getChatMember") {
    const name = nameOf(p.chat_id);
    if (chatKind(name) !== "channel" && groupBehaviour(name) === "notadmin") return ok({ user: BOT, status: "member" });
    return ok({ user: BOT, status: "administrator", can_post_messages: behaviour(name) !== "norights", can_edit_messages: true, can_delete_messages: true });
  }

  if (method === "getChatMemberCount") {
    const name = nameOf(p.chat_id);
    if (!name) return fail(400, "Bad Request: chat not found");
    return ok(1200 + (Math.abs(idFor(name)) % 500) + sent.filter((x) => x.chat === name && !x.test).length * 7);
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
    memberReads.clear();
    flooded.clear();
    return send(200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/member-reads") return send(200, Object.fromEntries(memberReads));

  // Stand-in for MTProto's channels.getParticipants, with Telegram's error names.
  const mt = /^\/mtproto\/bot([^/]+)\/participants$/.exec(url.pathname);
  if (mt) {
    if (!/^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(mt[1]) || mt[1].includes("BADTOKEN")) return send(401, { ok: false, error: "ACCESS_TOKEN_INVALID" });
    const name = chats.get(url.searchParams.get("chat") ?? "");
    if (!name || chatKind(name) === "channel") return send(400, { ok: false, error: "CHANNEL_INVALID" });
    memberReads.set(name, (memberReads.get(name) ?? 0) + 1);
    const b = groupBehaviour(name);
    if (b === "notadmin") return send(403, { ok: false, error: "CHAT_ADMIN_REQUIRED" });
    if (b === "flood" && !flooded.has(name)) {
      flooded.add(name);
      return send(420, { ok: false, error: "FLOOD_WAIT_120", seconds: 120 });
    }
    const all = membersOf(name);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 200), 200);
    console.log(`${new Date().toISOString()} participants ${name} offset=${offset} → ${Math.max(0, Math.min(limit, all.length - offset))}`);
    return send(200, { ok: true, total: all.length, users: all.slice(offset, offset + limit) });
  }

  // Stand-in for MTProto's channels.getMessages (views, forwards, reactions, replies).
  const mm = /^\/mtproto\/bot([^/]+)\/messages$/.exec(url.pathname);
  if (mm) {
    if (!/^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(mm[1]) || mm[1].includes("BADTOKEN")) return send(401, { ok: false, error: "ACCESS_TOKEN_INVALID" });
    const name = chats.get(url.searchParams.get("chat") ?? "");
    if (!name) return send(400, { ok: false, error: "CHANNEL_INVALID" });
    if (behaviour(name) === "kicked") return send(406, { ok: false, error: "CHANNEL_PRIVATE" });
    const ids = (url.searchParams.get("ids") ?? "").split(",").map(Number).filter(Number.isFinite);
    const channel = chatKind(name) === "channel";
    const messages = [];
    for (const id of ids) {
      const post = sent.find((x) => x.chat === name && x.messageIds.includes(id));
      if (!post) continue;
      const minutes = Math.max(1, (Date.now() - Date.parse(post.at)) / 60_000);
      const views = Math.round(40 + Math.min(minutes, 60 * 24 * 30) * 0.9 + (id % 17) * 11);
      messages.push({ id, views: channel ? views : null, forwards: channel ? Math.floor(views / 40) : null, reactions: Math.floor(views / 12), replies: channel ? null : Math.floor(views / 60) });
    }
    console.log(`${new Date().toISOString()} messages ${name} ids=${ids.join(",")} → ${messages.length}`);
    return send(200, { ok: true, messages });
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
