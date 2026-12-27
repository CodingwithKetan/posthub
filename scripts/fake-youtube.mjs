#!/usr/bin/env node
// A fake Google sign-in + YouTube Data API v3 for smoke tests and demos. Nothing reaches Google.
// It answers the calls PostHub makes: "Continue with Google" (an account chooser page), the token
// endpoint (code exchange and refresh), channels.list mine=true, resumable video uploads (session,
// chunks, 308 + Range, status queries), videos.list processing status, thumbnails.set,
// captions.insert (multipart/related) and playlistItems.insert.
//
//   node scripts/fake-youtube.mjs                  # listens on 127.0.0.1:11800
//   PORT=11900 HOST=0.0.0.0 node scripts/fake-youtube.mjs
//
// Point PostHub at it (from docker compose, use host.docker.internal for the two server-side bases):
//   GOOGLE_CLIENT_ID=1234-fake.apps.googleusercontent.com  GOOGLE_CLIENT_SECRET=GOCSPX-fake-secret-0000
//   GOOGLE_TOKEN_BASE=http://host.docker.internal:11800  YOUTUBE_API_BASE=http://host.docker.internal:11800
//   GOOGLE_AUTH_BASE=http://localhost:11800        (the browser goes here, so: as seen from your machine)
//
// The chooser offers these Google accounts (the name picks how each channel behaves):
//   Smoke Kitchen     uploads and processes normally
//   Slow Kitchen      processing takes 4 status checks
//   Flaky Kitchen     the second chunk of each upload fails once with 503 (the upload resumes)
//   Drop Kitchen      the connection is cut right after the last chunk arrives (the video exists)
//   Dup Kitchen       YouTube rejects every upload as a duplicate
//   Plain Kitchen     custom thumbnails aren't allowed (channel not phone-verified)
//   Quota Kitchen     videos.insert answers quotaExceeded
//   Revoked Kitchen   signs in, but its refresh token is refused (invalid_grant)
//   Limited Kitchen   the person unticks "manage your YouTube account" (no captions/playlists)
//   No Channel        a Google account without a YouTube channel
//
// Analytics: videos.list part=statistics gives views, likes and comments that grow with the
// video's age; channels.list part=statistics (mine=true or id=) gives the subscriber count.
//
// GET  /sent                    uploaded videos with their thumbnail, captions and playlists
// POST /next-login {"deny":true}  the next sign-in is canceled by the person
// POST /expire-sessions         every upload session in progress is forgotten (404 on resume)
// POST /reset                   forget everything
import { randomBytes } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.PORT ?? 11800);
const HOST = process.env.HOST ?? "127.0.0.1";
const CLIENT_ID = process.env.FAKE_GOOGLE_CLIENT_ID ?? "1234-fake.apps.googleusercontent.com";
const CLIENT_SECRET = process.env.FAKE_GOOGLE_CLIENT_SECRET ?? "GOCSPX-fake-secret-0000";
const TOKEN_TTL = Number(process.env.FAKE_YT_TOKEN_TTL ?? 3599);
const S = (s) => `https://www.googleapis.com/auth/${s}`;
const ALL_SCOPES = [S("youtube.upload"), S("youtube.readonly"), S("youtube.force-ssl")];

const ACCOUNTS = [
  { email: "smoke@example.com", channel: { id: "UCsmokekitchen000000001", title: "Smoke Kitchen", handle: "@smokekitchen" } },
  { email: "slow@example.com", channel: { id: "UCslowkitchen0000000002", title: "Slow Kitchen", handle: "@slowkitchen" } },
  { email: "flaky@example.com", channel: { id: "UCflakykitchen000000003", title: "Flaky Kitchen", handle: "@flakykitchen" } },
  { email: "drop@example.com", channel: { id: "UCdropkitchen0000000004", title: "Drop Kitchen", handle: "@dropkitchen" } },
  { email: "dup@example.com", channel: { id: "UCdupkitchen00000000005", title: "Dup Kitchen", handle: "@dupkitchen" } },
  { email: "plain@example.com", channel: { id: "UCplainkitchen000000006", title: "Plain Kitchen", handle: null } },
  { email: "quota@example.com", channel: { id: "UCquotakitchen000000007", title: "Quota Kitchen", handle: "@quotakitchen" } },
  { email: "revoked@example.com", channel: { id: "UCrevokedkitchen0000008", title: "Revoked Kitchen", handle: "@revokedkitchen" } },
  { email: "limited@example.com", channel: { id: "UClimitedkitchen0000009", title: "Limited Kitchen", handle: "@limitedkitchen" } },
  { email: "nochannel@example.com", channel: null },
];
const behaviour = (acct) => (acct.channel?.title.split(" ")[0] ?? "none").toLowerCase();

// ---- state ----
let codes = new Map(); // code → { email, redirectUri, scopes }
let access = new Map(); // access token → { email, scopes, exp }
let refresh = new Map(); // refresh token → { email, scopes }
let sessions = new Map(); // upload id → { email, meta, total, received, type, done: video|null, flakyUsed }
let videos = new Map(); // id → video record
let denyNext = false;
const id = (n = 11) => randomBytes(16).toString("base64url").replace(/[-_]/g, "x").slice(0, n);

// ---- helpers ----
const send = (res, status, body, headers = {}) => {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json; charset=utf-8", ...headers });
  res.end(text);
};
const gErr = (res, status, reason, message, headers) =>
  send(res, status, { error: { code: status, message, errors: [{ reason, domain: "youtube", message }], status: status === 401 ? "UNAUTHENTICATED" : status === 403 ? "PERMISSION_DENIED" : "INVALID_ARGUMENT" } }, headers);
const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const accountOf = (email) => ACCOUNTS.find((a) => a.email === email);

function authed(req, res) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  const t = m ? access.get(m[1]) : null;
  if (!t || t.exp < Date.now()) {
    gErr(res, 401, "authError", "Invalid Credentials");
    return null;
  }
  return { ...t, acct: accountOf(t.email) };
}

function videoResource(v, parts = ["snippet", "status"]) {
  const out = { kind: "youtube#video", id: v.id };
  if (parts.includes("snippet")) out.snippet = { ...v.meta.snippet, channelId: v.channelId };
  if (parts.includes("status")) out.status = { ...v.meta.status, uploadStatus: v.uploadStatus, ...(v.rejectionReason ? { rejectionReason: v.rejectionReason } : {}) };
  if (parts.includes("processingDetails")) out.processingDetails = { processingStatus: v.processingStatus };
  if (parts.includes("statistics")) {
    const minutes = Math.max(1, (Date.now() - Date.parse(v.uploadedAt)) / 60_000);
    const views = Math.round(25 + Math.min(minutes, 43_200) * 0.8);
    // The API sends these as strings.
    out.statistics = { viewCount: String(views), likeCount: String(Math.floor(views / 20)), favoriteCount: "0", commentCount: String(Math.floor(views / 90)) };
  }
  return out;
}

function chooserPage(q) {
  const params = (email) => `/o/oauth2/v2/auth/choose?${new URLSearchParams({ email, redirect_uri: q.get("redirect_uri"), state: q.get("state") ?? "", scope: q.get("scope") ?? "" })}`;
  const rows = ACCOUNTS.map(
    (a) => `<li><a href="${esc(params(a.email))}"><b>${esc(a.channel?.title ?? "No Channel")}</b><span>${esc(a.email)}</span></a></li>`,
  ).join("");
  const cancel = `${q.get("redirect_uri")}?${new URLSearchParams({ error: "access_denied", state: q.get("state") ?? "" })}`;
  return `<!doctype html><meta charset="utf-8"><title>Choose an account (fake Google)</title>
<style>body{font:15px system-ui;margin:0;background:#f0f4f9;display:grid;place-items:center;min-height:100vh}main{background:#fff;border-radius:28px;padding:36px 40px;width:440px}
h1{font-size:24px;font-weight:400;margin:0 0 4px}p{color:#444;margin:0 0 20px}ul{list-style:none;margin:0;padding:0}li a{display:flex;flex-direction:column;padding:12px 8px;border-top:1px solid #ddd;color:#1f1f1f;text-decoration:none}
li a:hover{background:#f6f8fc}li span{color:#666;font-size:13px}.c{display:inline-block;margin-top:18px;color:#0b57d0}</style>
<main><h1>Choose an account</h1><p>to continue to <b>PostHub</b> · fake Google, nothing leaves this machine</p><ul>${rows}</ul><a class="c" href="${esc(cancel)}">Cancel</a></main>`;
}

/** multipart/related: the JSON part and the file part. */
function parseMultipart(buf, contentType) {
  const b = /boundary=("?)([^";]+)\1/.exec(contentType ?? "")?.[2];
  if (!b) return null;
  const text = buf.toString("utf8");
  const parts = text.split(`--${b}`).slice(1, -1).map((p) => {
    const i = p.indexOf("\r\n\r\n");
    return { head: p.slice(0, i), body: p.slice(i + 4).replace(/\r\n$/, "") };
  });
  if (parts.length < 2) return null;
  try {
    return { meta: JSON.parse(parts[0].body), file: parts[1].body };
  } catch {
    return null;
  }
}

// ---- server ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const q = url.searchParams;
  const path = url.pathname;
  try {
    // --- test controls ---
    if (req.method === "GET" && path === "/sent") return send(res, 200, { videos: [...videos.values()].map(({ meta, ...v }) => ({ ...v, title: meta.snippet.title, privacyStatus: meta.status.privacyStatus, publishAt: meta.status.publishAt ?? null, meta })) });
    if (req.method === "POST" && path === "/reset") {
      codes = new Map();
      access = new Map();
      refresh = new Map();
      sessions = new Map();
      videos = new Map();
      denyNext = false;
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/next-login") {
      denyNext = JSON.parse((await readBody(req)).toString() || "{}").deny === true;
      return send(res, 200, { denyNext });
    }
    if (req.method === "POST" && path === "/expire-sessions") {
      for (const [k, s] of sessions) if (!s.done) sessions.delete(k);
      return send(res, 200, { ok: true });
    }

    // --- sign-in ---
    if (req.method === "GET" && path === "/o/oauth2/v2/auth") {
      if (q.get("client_id") !== CLIENT_ID) return send(res, 400, "<h1>Error 401: invalid_client</h1><p>The OAuth client was not found.</p>");
      if (!q.get("redirect_uri") || q.get("response_type") !== "code") return send(res, 400, "<h1>Error 400: invalid_request</h1>");
      if (q.get("access_type") !== "offline") return send(res, 400, "<h1>PostHub must ask for offline access</h1>");
      if (denyNext) {
        denyNext = false;
        return send(res, 302, undefined, { location: `${q.get("redirect_uri")}?${new URLSearchParams({ error: "access_denied", state: q.get("state") ?? "" })}` });
      }
      return send(res, 200, chooserPage(q));
    }
    if (req.method === "GET" && path === "/o/oauth2/v2/auth/choose") {
      if (denyNext) {
        denyNext = false;
        return send(res, 302, undefined, { location: `${q.get("redirect_uri")}?${new URLSearchParams({ error: "access_denied", state: q.get("state") ?? "" })}` });
      }
      const acct = accountOf(q.get("email"));
      if (!acct) return send(res, 400, "<h1>Unknown account</h1>");
      let scopes = (q.get("scope") ?? "").split(" ").filter((s) => ALL_SCOPES.includes(s));
      if (behaviour(acct) === "limited") scopes = scopes.filter((s) => !s.endsWith("force-ssl"));
      const code = `4/fake-${id(24)}`;
      codes.set(code, { email: acct.email, redirectUri: q.get("redirect_uri"), scopes });
      return send(res, 302, undefined, { location: `${q.get("redirect_uri")}?${new URLSearchParams({ code, state: q.get("state") ?? "", scope: scopes.join(" ") })}` });
    }
    if (req.method === "POST" && path === "/token") {
      const f = new URLSearchParams((await readBody(req)).toString());
      if (f.get("client_id") !== CLIENT_ID || f.get("client_secret") !== CLIENT_SECRET) return send(res, 401, { error: "invalid_client", error_description: "The OAuth client was not found." });
      const issue = (email, scopes, withRefresh) => {
        const at = `ya29.fake-${id(32)}`;
        access.set(at, { email, scopes, exp: Date.now() + TOKEN_TTL * 1000 });
        const out = { access_token: at, expires_in: TOKEN_TTL, scope: scopes.join(" "), token_type: "Bearer" };
        if (withRefresh) {
          const rt = `1//fake-${id(40)}`;
          refresh.set(rt, { email, scopes });
          out.refresh_token = rt;
        }
        return out;
      };
      if (f.get("grant_type") === "authorization_code") {
        const c = codes.get(f.get("code"));
        codes.delete(f.get("code"));
        if (!c || c.redirectUri !== f.get("redirect_uri")) return send(res, 400, { error: "invalid_grant", error_description: "Malformed auth code." });
        return send(res, 200, issue(c.email, c.scopes, true));
      }
      if (f.get("grant_type") === "refresh_token") {
        const r = refresh.get(f.get("refresh_token"));
        if (!r || behaviour(accountOf(r.email)) === "revoked") return send(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
        return send(res, 200, issue(r.email, r.scopes, false));
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }

    // --- YouTube Data API ---
    if (req.method === "GET" && path === "/youtube/v3/channels") {
      const a = authed(req, res);
      if (!a) return;
      const c = a.acct.channel;
      if (q.get("mine") !== "true" && !(c && q.get("id") === c.id)) return gErr(res, 400, "invalidParameter", "Only mine=true or this channel's id is faked.");
      if ((q.get("part") ?? "").split(",").includes("statistics")) {
        const n = [...videos.values()].filter((v) => v.channelId === c?.id).length;
        return send(res, 200, { kind: "youtube#channelListResponse", items: c ? [{ kind: "youtube#channel", id: c.id, statistics: { viewCount: "0", subscriberCount: String(860 + n * 5), hiddenSubscriberCount: false, videoCount: String(n) } }] : [] });
      }
      return send(res, 200, {
        kind: "youtube#channelListResponse",
        items: c ? [{ kind: "youtube#channel", id: c.id, snippet: { title: c.title, customUrl: c.handle ?? undefined, thumbnails: { default: { url: `https://yt3.example.invalid/${c.id}.jpg` } } }, status: { longUploadsStatus: "allowed" } }] : [],
      });
    }

    if (req.method === "POST" && path === "/upload/youtube/v3/videos" && q.get("uploadType") === "resumable") {
      const a = authed(req, res);
      if (!a) return;
      if (!a.scopes.some((s) => s.endsWith("youtube.upload"))) return gErr(res, 403, "insufficientPermissions", "Request had insufficient authentication scopes.");
      if (!a.acct.channel) return gErr(res, 401, "youtubeSignupRequired", "The user doesn't have a YouTube channel.");
      if (behaviour(a.acct) === "quota") return gErr(res, 403, "quotaExceeded", "The request cannot be completed because you have exceeded your quota.");
      const total = Number(req.headers["x-upload-content-length"]);
      const type = req.headers["x-upload-content-type"];
      if (!total || !/^video\//.test(type ?? "")) return gErr(res, 400, "invalidValue", "X-Upload-Content-Length and X-Upload-Content-Type are required.");
      let meta;
      try {
        meta = JSON.parse((await readBody(req)).toString());
      } catch {
        return gErr(res, 400, "parseError", "Parse Error");
      }
      const title = meta?.snippet?.title ?? "";
      if (!title.trim() || [...title].length > 100 || /[<>]/.test(title)) return gErr(res, 400, "invalidTitle", "The request metadata specifies an invalid or empty video title.");
      if (Buffer.byteLength(meta?.snippet?.description ?? "") > 5000 || /[<>]/.test(meta?.snippet?.description ?? "")) return gErr(res, 400, "invalidDescription", "The request metadata specifies an invalid video description.");
      if (meta?.status?.publishAt && meta.status.privacyStatus !== "private") return gErr(res, 400, "invalidPublishAt", "The request metadata specifies an invalid scheduled publishing time.");
      if (!["private", "unlisted", "public"].includes(meta?.status?.privacyStatus)) return gErr(res, 400, "invalidVideoMetadata", "The request metadata is invalid.");
      const uploadId = `ADPycd${id(30)}`;
      sessions.set(uploadId, { email: a.email, meta, total, received: 0, type, done: null, flakyUsed: false, chunks: 0, notify: q.get("notifySubscribers") });
      return send(res, 200, undefined, { location: `http://${req.headers.host}/upload/youtube/v3/videos?uploadType=resumable&upload_id=${uploadId}` });
    }

    if (req.method === "PUT" && path === "/upload/youtube/v3/videos" && q.get("upload_id")) {
      const a = authed(req, res);
      if (!a) return;
      const s = sessions.get(q.get("upload_id"));
      if (!s || s.email !== a.email) {
        await readBody(req);
        return send(res, 404, { error: { code: 404, message: "Upload session not found." } });
      }
      const range = req.headers["content-range"] ?? "";
      const body = await readBody(req);
      const status = (r) => (s.received ? { range: `bytes=0-${s.received - 1}` } : {});
      if (/^bytes \*\/\d+$/.test(range)) {
        if (s.done) return send(res, 200, videoResource(s.done));
        return send(res, 308, undefined, status());
      }
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (!m || Number(m[3]) !== s.total) return gErr(res, 400, "badContent", "Bad Content-Range.");
      const [start, end] = [Number(m[1]), Number(m[2])];
      if (body.length !== end - start + 1) return gErr(res, 400, "badContent", "Content-Range doesn't match the body.");
      if (s.done) return send(res, 200, videoResource(s.done));
      s.chunks++;
      if (behaviour(a.acct) === "flaky" && s.chunks === 2 && !s.flakyUsed) {
        s.flakyUsed = true;
        return gErr(res, 503, "backendError", "Backend Error");
      }
      if (start !== s.received) return send(res, 308, undefined, status());
      s.received = end + 1;
      if (s.received < s.total) return send(res, 308, undefined, status());
      // Complete: the video exists from here on.
      const acct = a.acct;
      const v = {
        id: id(11),
        channelId: acct.channel.id,
        meta: s.meta,
        bytes: s.total,
        mimeType: s.type,
        notifySubscribers: s.notify,
        uploadStatus: behaviour(acct) === "dup" ? "rejected" : "uploaded",
        rejectionReason: behaviour(acct) === "dup" ? "duplicate" : undefined,
        processingStatus: behaviour(acct) === "dup" ? "terminated" : "processing",
        checks: 0,
        thumbnail: null,
        captions: [],
        playlists: [],
        uploadedAt: new Date().toISOString(),
      };
      videos.set(v.id, v);
      s.done = v;
      if (behaviour(acct) === "drop" && !s.dropped) {
        s.dropped = true;
        req.socket.destroy();
        return;
      }
      return send(res, 201, videoResource(v));
    }

    if (req.method === "GET" && path === "/youtube/v3/videos") {
      const a = authed(req, res);
      if (!a) return;
      const parts = (q.get("part") ?? "").split(",");
      const items = (q.get("id") ?? "").split(",").map((x) => videos.get(x)).filter((v) => v && v.channelId === a.acct.channel?.id);
      for (const v of items) {
        v.checks++;
        if (v.uploadStatus === "uploaded" && v.checks >= (behaviour(a.acct) === "slow" ? 4 : 1)) {
          v.uploadStatus = "processed";
          v.processingStatus = "succeeded";
        }
      }
      return send(res, 200, { kind: "youtube#videoListResponse", items: items.map((v) => videoResource(v, parts)) });
    }

    if (req.method === "POST" && path === "/upload/youtube/v3/thumbnails/set") {
      const a = authed(req, res);
      if (!a) return;
      const body = await readBody(req);
      const v = videos.get(q.get("videoId") ?? "");
      if (!v || v.channelId !== a.acct.channel?.id) return gErr(res, 404, "videoNotFound", "The video that you are trying to update cannot be found.");
      if (behaviour(a.acct) === "plain") return gErr(res, 403, "forbidden", "The authenticated user doesn't have permissions for uploading and setting custom video thumbnails.");
      if (!/^image\/(jpeg|png)$/.test(req.headers["content-type"] ?? "")) return gErr(res, 400, "invalidImage", "The provided image content is invalid.");
      if (body.length > 2 * 1024 * 1024) return gErr(res, 400, "mediaBodyTooLarge", "The image is too large.");
      v.thumbnail = { bytes: body.length, type: req.headers["content-type"] };
      return send(res, 200, { kind: "youtube#thumbnailSetResponse", items: [{ default: { url: `https://i.ytimg.example.invalid/vi/${v.id}/default.jpg` } }] });
    }

    if (req.method === "POST" && path === "/upload/youtube/v3/captions") {
      const a = authed(req, res);
      if (!a) return;
      const body = await readBody(req);
      if (!a.scopes.some((s) => s.endsWith("force-ssl"))) return gErr(res, 403, "insufficientPermissions", "Request had insufficient authentication scopes.");
      const mp = parseMultipart(body, req.headers["content-type"]);
      if (!mp) return gErr(res, 400, "parseError", "Expected multipart/related with metadata and the caption file.");
      const v = videos.get(mp.meta?.snippet?.videoId ?? "");
      if (!v || v.channelId !== a.acct.channel?.id) return gErr(res, 404, "videoNotFound", "The video identified by the videoId parameter could not be found.");
      const language = mp.meta.snippet.language;
      if (!language) return gErr(res, 400, "invalidMetadata", "The caption track's language is missing.");
      if (v.captions.some((c) => c.language === language && c.name === (mp.meta.snippet.name ?? ""))) return gErr(res, 409, "captionExists", "The specified video already has a caption track with the given snippet.language and snippet.name.");
      if (!/-->/.test(mp.file)) return gErr(res, 400, "invalidMetadata", "The caption file couldn't be read.");
      const cap = { id: id(20), language, name: mp.meta.snippet.name ?? "", lines: (mp.file.match(/-->/g) ?? []).length };
      v.captions.push(cap);
      return send(res, 200, { kind: "youtube#caption", id: cap.id, snippet: { videoId: v.id, language, name: cap.name, status: "serving" } });
    }

    if (req.method === "POST" && path === "/youtube/v3/playlistItems") {
      const a = authed(req, res);
      if (!a) return;
      if (!a.scopes.some((s) => s.endsWith("force-ssl"))) return gErr(res, 403, "insufficientPermissions", "Request had insufficient authentication scopes.");
      const meta = JSON.parse((await readBody(req)).toString() || "{}");
      const pl = meta?.snippet?.playlistId ?? "";
      const v = videos.get(meta?.snippet?.resourceId?.videoId ?? "");
      if (!v) return gErr(res, 404, "videoNotFound", "Video not found.");
      if (!/^PL/.test(pl)) return gErr(res, 404, "playlistNotFound", "The playlist identified with the request's playlistId parameter cannot be found.");
      v.playlists.push(pl);
      return send(res, 200, { kind: "youtube#playlistItem", id: id(20), snippet: { playlistId: pl, resourceId: { kind: "youtube#video", videoId: v.id } } });
    }

    return send(res, 404, { error: { code: 404, message: `fake YouTube doesn't know ${req.method} ${path}` } });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: { code: 500, message: "fake server error", errors: [{ reason: "backendError" }] } });
  }
});

server.listen(PORT, HOST, () => console.log(`fake Google + YouTube API on http://${HOST}:${PORT}`));
