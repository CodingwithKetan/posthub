#!/usr/bin/env node
// A fake Meta (Facebook + Instagram) Graph API for smoke tests and demos. Nothing reaches Meta.
// It answers the calls PostHub makes: the "Continue with Facebook" sign-in, token checks, the
// Pages list, Facebook Page posts (text, link, photos, albums, videos) and the Instagram
// container flow (create → status → media_publish → permalink → first comment). It downloads
// every image_url / video_url it's given, the way Instagram does, so the public links are tested.
//
//   node scripts/fake-meta.mjs                  # listens on 127.0.0.1:11700
//   PORT=11800 HOST=0.0.0.0 node scripts/fake-meta.mjs
//
// Point PostHub at it (from docker compose, use host.docker.internal for the two API bases):
//   META_APP_ID=1234567890  META_APP_SECRET=0123456789abcdef0123456789abcdef
//   META_GRAPH_BASE=http://host.docker.internal:11700  META_GRAPH_VIDEO_BASE=http://host.docker.internal:11700
//   META_OAUTH_BASE=http://localhost:11700      (the browser goes here, so: as seen from your machine)
//
// The person who signs in manages these Pages (the name picks how each behaves):
//   Smoke Café      + Instagram @smoke.cafe   posts normally
//   Drop Page       + Instagram @drop.ig      Facebook: the connection is cut after the post is made
//                                             Instagram: media_publish posts, then the connection is cut
//   Slow Page       + Instagram @slow.ig      Instagram containers take 3 status checks to finish
//   Expired Page                              its Page token is rejected when posting (code 190)
//   Viewer Page                               the person can only view it (can't be added)
//
// Analytics: a post's numbers grow with its age (views, reach, reactions, comments, shares,
// clicks; Instagram likes, comments, saves). Pages and Instagram accounts have follower counts.
// Impressions metrics are refused, as Meta does since 2026.
//
// GET  /posts[?target=<page or ig id>]   what was posted, newest last
// POST /legacy-scopes [on=false]         tokens checked from now on lack the insights permissions
//                                        (an account connected before Analytics)
// GET  /fetched                          media downloaded from PostHub's public links
// POST /next-login  {"deny":true}        the next sign-in is canceled by the person
// POST /reset                            forget everything
import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.PORT ?? 11700);
const HOST = process.env.HOST ?? "127.0.0.1";
const APP_ID = process.env.FAKE_META_APP_ID ?? "1234567890";
const APP_SECRET = process.env.FAKE_META_APP_SECRET ?? "0123456789abcdef0123456789abcdef";
const BASE_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish", "instagram_manage_comments"];
const INSIGHT_SCOPES = ["read_insights", "instagram_manage_insights"];
let legacyScopes = false;
const scopesNow = () => (legacyScopes ? BASE_SCOPES : [...BASE_SCOPES, ...INSIGHT_SCOPES]);
const DAY = 86400;

const PAGES = [
  { id: "1000000001", name: "Smoke Café", username: "smokecafe", tasks: ["CREATE_CONTENT", "MANAGE"], ig: { id: "17841000000000001", username: "smoke.cafe", name: "Smoke Café" } },
  { id: "1000000002", name: "Drop Page", tasks: ["CREATE_CONTENT"], ig: { id: "17841000000000002", username: "drop.ig", name: "Drop" } },
  { id: "1000000003", name: "Slow Page", tasks: ["CREATE_CONTENT"], ig: { id: "17841000000000003", username: "slow.ig", name: "Slow" } },
  { id: "1000000004", name: "Expired Page", tasks: ["CREATE_CONTENT"] },
  { id: "1000000005", name: "Viewer Page", tasks: ["ANALYZE"] },
];
const behaviour = (name) => (/^drop/i.test(name) ? "drop" : /^slow/i.test(name) ? "slow" : /^expired/i.test(name) ? "expired" : "normal");
const pageToken = (id) => `EAAFakePage${id}${"x".repeat(24)}`;
const pageByToken = new Map(PAGES.map((p) => [pageToken(p.id), p]));

// ---- state ----
let codes = new Map(); // code → redirect_uri
let userTokens = new Set();
let containers = new Map(); // id → { ig, params, status, checks }
let media = new Map(); // id → { ig, caption, permalink, timestamp }
let posts = [];
let fetched = [];
let nextId = 1;
let denyNext = false;
const newId = (prefix = "") => `${prefix}${Date.now()}${String(nextId++).padStart(4, "0")}`;

// ---- helpers ----
const json = (status, body, headers = {}) => ({ status, body, headers });
const gErr = (code, message, extra = {}, status = 400) => json(status, { error: { message, type: "OAuthException", code, fbtrace_id: "FAKE", ...extra } });
const proofOk = (p) => !p.appsecret_proof || p.appsecret_proof === createHmac("sha256", APP_SECRET).update(p.access_token ?? "").digest("hex");

async function readParams(req, url) {
  const p = Object.fromEntries(url.searchParams);
  const type = req.headers["content-type"] ?? "";
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  if (!raw.length) return { p, files: {} };
  const files = {};
  if (type.includes("multipart/form-data")) {
    const form = await new Request("http://x/", { method: "POST", headers: { "content-type": type }, body: raw }).formData();
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") p[k] = v;
      else files[k] = { name: v.name, size: v.size, type: v.type };
    }
  } else if (type.includes("application/x-www-form-urlencoded")) {
    for (const [k, v] of new URLSearchParams(raw.toString("utf8"))) p[k] = v;
  }
  return { p, files };
}

/** Download a public media link the way Instagram does. */
async function download(url) {
  const at = new Date().toISOString();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "follow" });
    const bytes = res.ok ? (await res.arrayBuffer()).byteLength : 0;
    const row = { url, status: res.status, type: res.headers.get("content-type"), bytes, at };
    fetched.push(row);
    return row;
  } catch (e) {
    const row = { url, status: 0, error: String(e?.cause?.code ?? e?.message ?? e), bytes: 0, at };
    fetched.push(row);
    return row;
  }
}

function record(target, kind, fields) {
  const row = { target, kind, at: new Date().toISOString(), ...fields };
  posts.push(row);
  return row;
}

/** A post's numbers, growing with its age (minutes since it went out), the same on every read. */
function numbers(id, at) {
  const minutes = Math.max(1, (Date.now() - Date.parse(at)) / 60_000);
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 997;
  const views = Math.round(60 + Math.min(minutes, 43_200) * 1.3 + h);
  return { views, reach: Math.round(views * 0.72), reactions: Math.floor(views / 15), likes: Math.floor(views / 14), comments: Math.floor(views / 50), shares: Math.floor(views / 80), saves: Math.floor(views / 90), clicks: Math.floor(views / 30) };
}
const insight = (name, value) => ({ name, period: "lifetime", values: [{ value }], title: name, id: `x/insights/${name}/lifetime` });
const BAD_METRIC = () => gErr(100, "(#100) The value must be a valid insights metric");

// ---- the API ----
async function graph(method, path, p, files, socket) {
  // The sign-in token endpoints use the app's credentials, not a user token.
  if (path === "oauth/access_token") {
    if (p.client_id !== APP_ID || p.client_secret !== APP_SECRET) return gErr(1, "Error validating client secret.");
    if (p.code) {
      const redirect = codes.get(p.code);
      codes.delete(p.code);
      if (!redirect) return gErr(100, "This authorization code has been used.", { error_subcode: 36009 });
      if (redirect !== p.redirect_uri) return gErr(100, "Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request");
      const t = `EAAFakeUserShort${randomBytes(12).toString("hex")}`;
      userTokens.add(t);
      return json(200, { access_token: t, token_type: "bearer", expires_in: 3600 });
    }
    if (p.grant_type === "fb_exchange_token" && userTokens.has(p.fb_exchange_token)) {
      const t = `EAAFakeUserLong${randomBytes(12).toString("hex")}`;
      userTokens.add(t);
      return json(200, { access_token: t, token_type: "bearer", expires_in: 60 * DAY });
    }
    return gErr(190, "Invalid OAuth access token - Cannot parse access token");
  }

  const token = p.access_token ?? "";
  if (path === "debug_token") {
    if (token !== `${APP_ID}|${APP_SECRET}`) return gErr(190, "Invalid OAuth access token signature.");
    const input = p.input_token ?? "";
    const page = pageByToken.get(input);
    const now = Math.floor(Date.now() / 1000);
    const valid = userTokens.has(input) || (page && behaviour(page.name) !== "expired");
    return json(200, {
      data: valid
        ? { app_id: APP_ID, type: page ? "PAGE" : "USER", is_valid: true, scopes: scopesNow(), expires_at: page ? 0 : now + 60 * DAY, data_access_expires_at: now + 90 * DAY, user_id: "9000000001", ...(page ? { profile_id: page.id } : {}) }
        : { app_id: APP_ID, is_valid: false, error: { code: 190, message: "Error validating access token: The session has been invalidated because the user changed their password." }, scopes: [] },
    });
  }

  if (!proofOk(p)) return gErr(100, "Invalid appsecret_proof provided in the API argument");
  const isUser = userTokens.has(token);
  const page = pageByToken.get(token);
  if (!isUser && !page) return gErr(190, "Invalid OAuth access token - Cannot parse access token");

  if (method === "GET" && path === "me/accounts") {
    if (!isUser) return gErr(190, "This method must be called with a User access token.");
    return json(200, {
      data: PAGES.map((pg) => ({
        id: pg.id,
        name: pg.name,
        ...(pg.username ? { username: pg.username } : {}),
        access_token: pageToken(pg.id),
        tasks: pg.tasks,
        picture: { data: { url: `https://example.com/fake/${pg.id}.png` } },
        ...(pg.ig ? { instagram_business_account: { id: pg.ig.id, username: pg.ig.username, name: pg.ig.name, profile_picture_url: `https://example.com/fake/${pg.ig.id}.png` } } : {}),
      })),
      paging: { cursors: { before: "b", after: "a" } },
    });
  }

  // Everything below acts for a Page (or its Instagram account).
  if (!page) return gErr(200, "This action requires a Page access token.", {}, 403);
  if (behaviour(page.name) === "expired") return gErr(190, "Error validating access token: The session has been invalidated because the user changed their password.", { error_subcode: 460 });
  const segs = path.split("/");
  const [id, edge] = segs;
  const obj = containers.get(id) ?? media.get(id);
  // A Page post or video this fake made (a photo post answers by its post id).
  const fbPost = posts.find((x) => x.target === page.id && x.id === id);
  const ownsIt = id === page.id || (page.ig && id === page.ig.id) || (obj && obj.ig === page.ig?.id) || !!fbPost;
  if (!ownsIt) return gErr(10, "(#10) The user does not have permission to act on this object.", {}, 403);

  // ---- Facebook Page ----
  if (id === page.id) {
    if (method === "GET" && !edge) {
      const followers = 5200 + Number(page.id.slice(-2)) * 100 + posts.filter((x) => x.target === page.id).length * 9;
      return json(200, { id: page.id, name: page.name, ...(String(p.fields ?? "").includes("followers_count") ? { followers_count: followers, fan_count: followers } : {}) });
    }
    if (method === "POST" && edge === "feed") {
      if (!p.message && !p.link && !Object.keys(p).some((k) => k.startsWith("attached_media"))) return gErr(100, "(#100) Missing message or attachment.");
      const attached = Object.keys(p)
        .filter((k) => k.startsWith("attached_media"))
        .sort()
        .map((k) => JSON.parse(p[k]).media_fbid);
      const postId = `${page.id}_${newId()}`;
      record(page.id, attached.length ? "album" : p.link ? "link" : "text", { id: postId, message: p.message ?? "", link: p.link ?? null, attached });
      if (behaviour(page.name) === "drop") {
        socket.destroy();
        return null;
      }
      return json(200, { id: postId });
    }
    if (method === "POST" && edge === "photos") {
      if (!files.source?.size) return gErr(324, "(#324) Requires upload file");
      const photoId = newId("77");
      const published = p.published !== "false";
      const postId = published ? `${page.id}_${newId()}` : null;
      record(page.id, published ? "photo" : "unpublished_photo", { id: postId ?? photoId, photoId, message: p.message ?? "", altText: p.alt_text_custom ?? null, file: files.source });
      return json(200, published ? { id: photoId, post_id: postId } : { id: photoId });
    }
    if (method === "POST" && edge === "videos") {
      if (!files.source?.size) return gErr(390, "There was a problem uploading your video file. Please try again.");
      const vid = newId("88");
      record(page.id, "video", { id: vid, description: p.description ?? "", title: p.title ?? "", file: files.source });
      return json(200, { id: vid });
    }
  }

  // ---- Facebook post and video numbers ----
  if (fbPost && method === "GET") {
    const n = numbers(fbPost.id, fbPost.at);
    if (!edge) return json(200, { id, shares: { count: n.shares }, reactions: { data: [], summary: { total_count: n.reactions } }, comments: { data: [], summary: { total_count: n.comments, order: "chronological" } } });
    if (edge === "insights" || edge === "video_insights") {
      if (legacyScopes) return gErr(10, "(#10) Requires read_insights permission", {}, 403);
      const want = String(p.metric ?? "").split(",").filter(Boolean);
      const known = {
        post_media_view: n.views,
        post_total_media_view_unique: n.reach,
        post_clicks: n.clicks,
        total_video_views: n.views,
        total_video_reactions_by_type_total: { like: n.reactions - Math.floor(n.reactions / 4), love: Math.floor(n.reactions / 4) },
        total_video_stories_by_action_type: { share: n.shares, like: n.likes, comment: n.comments },
      };
      if (want.some((m) => !(m in known))) return BAD_METRIC();
      return json(200, { data: want.map((m) => insight(m, known[m])) });
    }
  }

  // ---- Instagram ----
  const ig = page.ig;
  if (ig && id === ig.id) {
    if (method === "GET" && !edge) {
      const followers = 3400 + [...media.values()].filter((m) => m.ig === ig.id).length * 11;
      return json(200, { id: ig.id, username: ig.username, name: ig.name, ...(String(p.fields ?? "").includes("followers_count") ? { followers_count: followers } : {}) });
    }
    if (method === "GET" && edge === "content_publishing_limit") {
      const since = Date.now() - DAY * 1000;
      const used = [...media.values()].filter((m) => m.ig === ig.id && Date.parse(m.timestamp) > since).length;
      return json(200, { data: [{ quota_usage: used, config: { quota_total: 100, quota_duration: DAY } }] });
    }
    if (method === "POST" && edge === "media") {
      const link = p.image_url ?? p.video_url;
      if (p.media_type !== "CAROUSEL") {
        if (!link) return gErr(100, "(#100) The parameter image_url is required.");
        const got = await download(link);
        if (got.status !== 200 || !got.bytes) return gErr(9004, "Media download has failed. The media URI doesn't meet our requirements.", { error_subcode: 2207052, error_user_title: "Media download has failed", error_user_msg: `Couldn't download ${link}` });
      } else {
        const kids = String(p.children ?? "").split(",").filter(Boolean);
        if (kids.length < 2 || kids.some((k) => containers.get(k)?.status !== "FINISHED")) return gErr(100, "(#100) Carousel children must be finished containers.", { error_subcode: 2207024 });
      }
      const cid = newId("18");
      containers.set(cid, { ig: ig.id, params: { ...p, access_token: undefined, appsecret_proof: undefined }, status: "IN_PROGRESS", checks: 0, slow: behaviour(page.name) === "slow" });
      return json(200, { id: cid });
    }
    if (method === "POST" && edge === "media_publish") {
      const c = containers.get(p.creation_id);
      if (!c || c.ig !== ig.id) return gErr(100, "(#100) Invalid creation_id.");
      if (c.status === "PUBLISHED") return gErr(9, "(#9) The media has already been published.", { error_subcode: 2207008 });
      if (c.status !== "FINISHED") return gErr(9007, "Media ID is not available", { error_subcode: 2207027 });
      c.status = "PUBLISHED";
      const mid = newId("179");
      const caption = c.params.caption ?? "";
      const product = c.params.media_type === "STORIES" ? "STORY" : c.params.media_type === "REELS" ? "REELS" : "FEED";
      media.set(mid, { ig: ig.id, caption, permalink: `https://www.instagram.com/p/FAKE${mid.slice(-8)}/`, timestamp: new Date().toISOString(), container: p.creation_id, product });
      const children = c.params.children ? c.params.children.split(",").map((k) => containers.get(k)?.params) : [c.params];
      record(ig.id, (c.params.media_type ?? "IMAGE").toLowerCase(), {
        id: mid,
        container: p.creation_id,
        caption,
        items: children.map((x) => ({ image_url: x?.image_url ?? null, video_url: x?.video_url ?? null, alt_text: x?.alt_text ?? null, user_tags: x?.user_tags ?? null })),
        params: c.params,
      });
      if (behaviour(page.name) === "drop") {
        socket.destroy();
        return null;
      }
      return json(200, { id: mid });
    }
    if (method === "GET" && edge === "media") {
      const data = [...media.entries()].filter(([, m]) => m.ig === ig.id).reverse().slice(0, Number(p.limit ?? 25)).map(([mid, m]) => ({ id: mid, caption: m.caption, timestamp: m.timestamp }));
      return json(200, { data });
    }
  }
  const c = containers.get(id);
  if (c && method === "GET" && !edge) {
    c.checks++;
    if (c.status === "IN_PROGRESS" && c.checks >= (c.slow ? 3 : 1)) c.status = "FINISHED";
    return json(200, { id, status_code: c.status, status: c.status === "FINISHED" ? "Finished: Media has been uploaded and it is ready to be published." : c.status });
  }
  const m = media.get(id);
  if (m && method === "GET" && !edge) {
    const n = numbers(id, m.timestamp);
    return json(200, { id, permalink: m.permalink, caption: m.caption, timestamp: m.timestamp, media_product_type: m.product ?? "FEED", like_count: n.likes, comments_count: n.comments });
  }
  if (m && method === "GET" && edge === "insights") {
    if (legacyScopes) return gErr(10, "(#10) Application does not have permission for this action", {}, 403);
    const n = numbers(id, m.timestamp);
    const known = m.product === "STORY" ? { views: n.views, reach: n.reach, shares: n.shares, replies: n.comments } : { views: n.views, reach: n.reach, likes: n.likes, comments: n.comments, saved: n.saves, shares: n.shares };
    const want = String(p.metric ?? "").split(",").filter(Boolean);
    if (want.some((k) => !(k in known))) return gErr(100, "(#100) Incompatible metric for this media type");
    return json(200, { data: want.map((k) => insight(k, known[k])) });
  }
  if (m && method === "POST" && edge === "comments") {
    if (!p.message) return gErr(100, "(#100) Missing message.");
    const cm = newId("178");
    record(id, "comment", { id: cm, message: p.message });
    return json(200, { id: cm });
  }
  return gErr(100, `(#100) Unsupported ${method} request. Object with ID '${id}' does not exist or does not support this operation.`, { error_subcode: 33 });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const send = (r) => {
    res.writeHead(r.status, { "content-type": "application/json", ...r.headers });
    res.end(JSON.stringify(r.body));
  };

  if (req.method === "GET" && url.pathname === "/posts") {
    const t = url.searchParams.get("target");
    return send(json(200, t ? posts.filter((x) => x.target === t) : posts));
  }
  if (req.method === "GET" && url.pathname === "/fetched") return send(json(200, fetched));
  if (req.method === "POST" && url.pathname === "/next-login") {
    const { p } = await readParams(req, url).catch(() => ({ p: {} }));
    denyNext = true;
    return send(json(200, { ok: true, ...p }));
  }
  if (req.method === "POST" && url.pathname === "/legacy-scopes") {
    const { p } = await readParams(req, url).catch(() => ({ p: {} }));
    legacyScopes = p.on !== "false" && p.on !== false;
    return send(json(200, { ok: true, legacyScopes }));
  }
  if (req.method === "POST" && url.pathname === "/reset") {
    codes = new Map();
    userTokens = new Set();
    containers = new Map();
    media = new Map();
    posts = [];
    fetched = [];
    denyNext = false;
    legacyScopes = false;
    return send(json(200, { ok: true }));
  }

  const v = /^\/v\d+\.\d+\/(.+)$/.exec(url.pathname);
  if (!v) return send(json(404, { error: { message: "Unknown path", code: 803 } }));
  const path = v[1].replace(/\/+$/, "");

  // The consent dialog: the person "allows" at once and goes back to PostHub with a code.
  if (path === "dialog/oauth") {
    const redirect = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("client_id") !== APP_ID || !redirect) return send(json(400, { error: { message: "Invalid App ID or redirect_uri", code: 191 } }));
    const back = new URL(redirect);
    if (denyNext) {
      denyNext = false;
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("error_reason", "user_denied");
      back.searchParams.set("error_description", "Permissions error");
    } else {
      const code = randomBytes(16).toString("hex");
      codes.set(code, redirect);
      back.searchParams.set("code", code);
    }
    back.searchParams.set("state", state);
    console.log(`${new Date().toISOString()} dialog/oauth → ${back.origin}${back.pathname}`);
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }

  let parsed;
  try {
    parsed = await readParams(req, url);
  } catch {
    return send(gErr(100, "Could not parse the request"));
  }
  const out = await graph(req.method ?? "GET", path, parsed.p, parsed.files, req.socket);
  if (!out) return; // connection cut on purpose
  console.log(`${new Date().toISOString()} ${req.method} ${path} → ${out.status}`);
  send(out);
});

server.listen(PORT, HOST, () => console.log(`fake Meta Graph API on http://${HOST}:${PORT}`));
