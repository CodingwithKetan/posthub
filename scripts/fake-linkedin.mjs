#!/usr/bin/env node
// A fake LinkedIn (sign-in + versioned REST API) for smoke tests and demos. Nothing reaches LinkedIn.
// It answers the calls PostHub makes: the consent screen, /oauth/v2/accessToken (code and refresh),
// /v2/userinfo (OpenID apps) and /v2/me (Community Management apps), organizationAcls and
// organizationsLookup, the Images and Videos APIs (initialize, PUT bytes or parts, finalize,
// status), and POST /rest/posts.
//
//   node scripts/fake-linkedin.mjs                 # listens on 127.0.0.1:12100
//   PORT=12200 HOST=0.0.0.0 node scripts/fake-linkedin.mjs
//   FAKE_LI_PART_BYTES=262144                      # video part size (LinkedIn uses 4 MiB)
//   FAKE_LI_REFRESH=1                              # also hand out refresh tokens (approved apps)
//
// Point PostHub at it (from docker compose, use host.docker.internal for the two server-side bases):
//   LINKEDIN_CLIENT_ID=fakeli0000client  LINKEDIN_CLIENT_SECRET=fake-linkedin-secret  LINKEDIN_PAGES=true
//   LINKEDIN_TOKEN_BASE=http://host.docker.internal:12100  LINKEDIN_API_BASE=http://host.docker.internal:12100
//   LINKEDIN_AUTH_BASE=http://localhost:12100      (the browser goes here, so: as seen from your machine)
//
// Members on the consent screen:
//   Asha Rao   administers these Company Pages (the name picks how each behaves):
//     Kulhad Café    Super admin; everything works
//     Slow Kitchen   Content admin; images and videos take two status checks to be ready
//     Busy Bakery    Super admin; posting answers 429 (a day's limit used up)
//     Drop Diner     Super admin; the post is made, then the connection is cut before the answer
//     Viewer Co      Analyst (can't post)
//   Dev Iyer   no Pages
// The same text twice from the same author is refused as a duplicate (as LinkedIn does).
// Analytics: organizationalEntityShareStatistics (Page posts, admins only), memberCreatorPostAnalytics
// (profile posts, one metric per call), networkSizes and memberFollowersCount. Numbers grow with
// a post's age; a post with no activity yet (under 2 minutes old) is left out, as LinkedIn does.
//
// GET  /sent                         posts, with what members see (escapes removed) and the uploads
// POST /next-login {"deny":true}     the next sign-in is canceled by the person
// POST /revoke {"member":"aSmoke01"} that member's tokens stop working (401)
// POST /set-role {"org":"1001","role":"ANALYST"}  change Asha's role on a Page
// POST /reset                        forget everything
import { randomBytes } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.PORT ?? 12100);
const HOST = process.env.HOST ?? "127.0.0.1";
const CLIENT_ID = process.env.FAKE_LI_CLIENT_ID ?? "fakeli0000client";
const CLIENT_SECRET = process.env.FAKE_LI_CLIENT_SECRET ?? "fake-linkedin-secret";
const PART = Number(process.env.FAKE_LI_PART_BYTES ?? 4 * 1024 * 1024);
const REFRESH = process.env.FAKE_LI_REFRESH === "1";
const TOKEN_TTL = 60 * 86400 - 1;

const MEMBERS = [
  { id: "aSmoke01", first: "Asha", last: "Rao", vanity: "asharao" },
  { id: "dIyer002", first: "Dev", last: "Iyer", vanity: "deviyer" },
];
const ORGS = [
  { id: "1001", name: "Kulhad Café", vanity: "kulhad-cafe", role: "ADMINISTRATOR" },
  { id: "1002", name: "Slow Kitchen", vanity: "slow-kitchen", role: "CONTENT_ADMINISTRATOR" },
  { id: "1003", name: "Busy Bakery", vanity: "busy-bakery", role: "ADMINISTRATOR" },
  { id: "1004", name: "Drop Diner", vanity: "drop-diner", role: "ADMINISTRATOR" },
  { id: "1005", name: "Viewer Co", vanity: "viewer-co", role: "ANALYST" },
];
const KNOWN_SCOPES = new Set(["openid", "profile", "email", "r_basicprofile", "w_member_social", "w_organization_social", "r_organization_social", "rw_organization_admin", "r_member_postAnalytics", "r_member_profileAnalytics"]);

/** A post's lifetime numbers, growing with its age; null while it has had no activity. */
function liNumbers(post) {
  const minutes = (Date.now() - Date.parse(post.at)) / 60_000;
  if (minutes < 2) return null;
  const impressions = Math.round(30 + Math.min(minutes, 43_200) * 1.1);
  return { impressionCount: impressions, uniqueImpressionsCount: Math.round(impressions * 0.8), clickCount: Math.floor(impressions / 25), likeCount: Math.floor(impressions / 18), commentCount: Math.floor(impressions / 70), shareCount: Math.floor(impressions / 120) };
}
/** "List(a,b)" (as Rest.li sends it, already URL-decoded) → [a, b]. */
const restList = (v) => (/^List\((.*)\)$/.exec(v ?? "")?.[1] ?? "").split(",").filter(Boolean).map((x) => decodeURIComponent(x));
const POSTING = new Set(["ADMINISTRATOR", "CONTENT_ADMINISTRATOR"]);
const behaviour = (orgId) => ORGS.find((o) => o.id === orgId)?.name.split(" ")[0].toLowerCase() ?? "none";

// ---- state ----
let codes, access, refresh, roles, images, videos, posts, denyNext, calls;
function reset() {
  codes = new Map(); // code → { member, redirectUri, scopes }
  access = new Map(); // token → { member, scopes, exp }
  refresh = new Map(); // token → { member, scopes, exp }
  roles = new Map(ORGS.map((o) => [o.id, o.role])); // Asha's roles
  images = new Map(); // urn → { owner, status, bytes, type, checks }
  videos = new Map(); // urn → { owner, size, parts: [{first,last,etag,bytes}], status, checks, reason }
  posts = []; // { urn, author, commentary, content, ... }
  denyNext = false;
  calls = 0;
}
reset();
const rid = (n = 16) => randomBytes(24).toString("base64url").replace(/[-_]/g, "x").slice(0, n);
const digits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join("");

// ---- helpers ----
const send = (res, status, body, headers = {}) => {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const type = body === undefined ? {} : { "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json" };
  res.writeHead(status, { ...type, ...headers });
  res.end(text);
};
const liErr = (res, status, message, extra = {}, headers = {}) => send(res, status, { status, message, ...extra }, headers);
const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
const json = async (req) => {
  try {
    return JSON.parse((await readBody(req)).toString() || "{}");
  } catch {
    return null;
  }
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const memberOf = (id) => MEMBERS.find((m) => m.id === id);
const back = (q, params) => `${q.get("redirect_uri")}?${new URLSearchParams({ ...params, state: q.get("state") ?? "" })}`;
/** What members see: LinkedIn's little text format with its backslash escapes removed. */
const shown = (t) => t.replace(/\\([|{}@[\]()<>#\\*_~])/g, "$1");
/** Reserved characters left unescaped (a # starting a hashtag is fine). LinkedIn cuts text at these. */
const unescaped = (t) => {
  const bad = [];
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if ("|{}@[]()<>*_~".includes(c)) bad.push(c);
    if (c === "#" && !/[\p{L}\p{N}]/u.test(t[i + 1] ?? "")) bad.push(c);
  }
  return bad;
};

function authed(req, res) {
  calls++;
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  const t = m ? access.get(m[1]) : null;
  if (!t || t.exp < Date.now()) {
    liErr(res, 401, "Invalid access token", { code: "INVALID_ACCESS_TOKEN", serviceErrorCode: 65600 });
    return null;
  }
  return t;
}
function restHeadersOk(req, res) {
  if (!/^20\d{4}$/.test(req.headers["linkedin-version"] ?? "")) {
    liErr(res, 426, "A version must be present. Please specify a version by adding the LinkedIn-Version header.", { code: "NONEXISTENT_VERSION" });
    return false;
  }
  if (req.headers["x-restli-protocol-version"] !== "2.0.0") {
    liErr(res, 400, "Rest.li protocol 2.0.0 is required (X-Restli-Protocol-Version).");
    return false;
  }
  return true;
}
/** May this token act as this author (person or Page)? null when allowed, else the error message. */
function canAct(t, author, write = true) {
  const p = /^urn:li:person:(.+)$/.exec(author ?? "");
  if (p) {
    if (p[1] !== t.member) return "Not enough permissions to act as this member";
    if (write && !t.scopes.includes("w_member_social")) return "Not enough permissions to access: partnerApiPostsExternal.CREATE (w_member_social)";
    return null;
  }
  const o = /^urn:li:organization:(\d+)$/.exec(author ?? "");
  if (!o) return "Unknown author";
  if (t.member !== "aSmoke01" || !POSTING.has(roles.get(o[1]) ?? "")) return `Member doesn't have a role on organization ${o[1]} that allows posting`;
  if (write && !t.scopes.includes("w_organization_social")) return "Not enough permissions (w_organization_social)";
  return null;
}
/** ids=List(a,b) → [a,b] (decoded). */
const idsList = (q) => (/^List\((.*)\)$/.exec(q.get("ids") ?? "")?.[1] ?? "").split(",").filter(Boolean).map(decodeURIComponent);
/** Asset status, moving a "slow" Page's assets along one step per check. */
function statusOf(asset) {
  if (asset.status === "PROCESSING") {
    asset.checks++;
    if (asset.checks >= (asset.slow ? 2 : 1)) asset.status = asset.failReason ? "PROCESSING_FAILED" : "AVAILABLE";
  }
  return { status: asset.status, ...(asset.status === "PROCESSING_FAILED" ? { processingFailureReason: asset.failReason } : {}) };
}
const isImage = (b) =>
  (b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") || b.toString("latin1", 0, 4) === "GIF8";

function consentPage(q, scopes) {
  const pick = (m) => `/oauth/v2/authorization/choose?${new URLSearchParams({ member: m.id, redirect_uri: q.get("redirect_uri"), state: q.get("state") ?? "", scope: scopes.join(" ") })}`;
  const rows = MEMBERS.map((m) => `<li><a href="${esc(pick(m))}"><b>Continue as ${esc(m.first)} ${esc(m.last)}</b><span>linkedin.com/in/${esc(m.vanity)}</span></a></li>`).join("");
  const cancel = back(q, { error: "user_cancelled_authorize", error_description: "The user cancelled the authorization" });
  return `<!doctype html><meta charset="utf-8"><title>Sign in with LinkedIn (fake)</title>
<style>body{font:15px system-ui;margin:0;background:#f4f2ee;display:grid;place-items:center;min-height:100vh}main{background:#fff;border-radius:12px;padding:32px 36px;width:460px;box-shadow:0 0 0 1px #00000014}
h1{font-size:22px;font-weight:600;margin:0 0 6px}p{color:#555;margin:0 0 14px}code{font-size:12px;background:#f4f2ee;padding:2px 5px;border-radius:4px}ul{list-style:none;margin:16px 0 0;padding:0}li a{display:flex;flex-direction:column;padding:12px;border:1px solid #ddd;border-radius:8px;margin-bottom:8px;color:#191919;text-decoration:none}
li a:hover{border-color:#0a66c2}li span{color:#666;font-size:13px}.c{display:inline-block;margin-top:10px;color:#0a66c2}</style>
<main><h1>PostHub would like to</h1><p>fake LinkedIn, nothing leaves this machine</p><p>${scopes.map((s) => `<code>${esc(s)}</code>`).join(" ")}</p><ul>${rows}</ul><a class="c" href="${esc(cancel)}">Cancel</a></main>`;
}

// ---- server ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const q = url.searchParams;
  const path = url.pathname;
  const base = `http://${req.headers.host}`;
  try {
    // --- test controls ---
    if (req.method === "GET" && path === "/sent") {
      return send(res, 200, {
        calls,
        posts: posts.map((p) => ({ ...p, shown: shown(p.commentary), unescaped: unescaped(p.commentary) })),
        images: [...images].map(([urn, i]) => ({ urn, owner: i.owner, status: i.status, type: i.type, bytes: i.bytes })),
        videos: [...videos].map(([urn, v]) => ({ urn, owner: v.owner, status: v.status, size: v.size, parts: v.parts.length, uploaded: v.parts.filter((p) => p.etag).length })),
      });
    }
    if (req.method === "POST" && path === "/reset") {
      reset();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/next-login") {
      denyNext = (await json(req))?.deny !== false;
      return send(res, 200, { denyNext });
    }
    if (req.method === "POST" && path === "/revoke") {
      const m = (await json(req))?.member;
      for (const [k, t] of access) if (t.member === m) access.delete(k);
      for (const [k, t] of refresh) if (t.member === m) refresh.delete(k);
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/set-role") {
      const b = (await json(req)) ?? {};
      if (!roles.has(String(b.org))) return send(res, 404, { error: "unknown org" });
      roles.set(String(b.org), String(b.role));
      return send(res, 200, { ok: true });
    }

    // --- sign-in ---
    if (req.method === "GET" && path === "/oauth/v2/authorization") {
      if (q.get("client_id") !== CLIENT_ID) return send(res, 400, "<h1>Invalid client_id</h1><p>The passed in client_id is invalid.</p>");
      if (!q.get("redirect_uri") || q.get("response_type") !== "code") return send(res, 400, "<h1>Invalid request</h1>");
      const scopes = (q.get("scope") ?? "").split(" ").filter(Boolean);
      const unknown = scopes.filter((s) => !KNOWN_SCOPES.has(s));
      if (unknown.length) return send(res, 302, undefined, { location: back(q, { error: "unauthorized_scope_error", error_description: `Scope "${unknown[0]}" is not authorized for your application` }) });
      if (scopes.includes("openid") && scopes.includes("w_organization_social")) {
        // LinkedIn won't put OpenID Connect on an app with the Community Management API.
        return send(res, 302, undefined, { location: back(q, { error: "unauthorized_scope_error", error_description: 'Scope "openid" is not authorized for your application' }) });
      }
      if (denyNext) {
        denyNext = false;
        return send(res, 302, undefined, { location: back(q, { error: "user_cancelled_authorize", error_description: "The user cancelled the authorization" }) });
      }
      return send(res, 200, consentPage(q, scopes));
    }
    if (req.method === "GET" && path === "/oauth/v2/authorization/choose") {
      if (denyNext) {
        denyNext = false;
        return send(res, 302, undefined, { location: back(q, { error: "user_cancelled_authorize", error_description: "The user cancelled the authorization" }) });
      }
      const m = memberOf(q.get("member"));
      if (!m) return send(res, 400, "<h1>Unknown member</h1>");
      const code = `AQ${rid(40)}`;
      codes.set(code, { member: m.id, redirectUri: q.get("redirect_uri"), scopes: (q.get("scope") ?? "").split(" ").filter(Boolean) });
      return send(res, 302, undefined, { location: back(q, { code }) });
    }
    if (req.method === "POST" && path === "/oauth/v2/accessToken") {
      const f = new URLSearchParams((await readBody(req)).toString());
      if (f.get("client_id") !== CLIENT_ID || f.get("client_secret") !== CLIENT_SECRET) return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
      const issue = (member, scopes, rt) => {
        const at = `AQV${rid(60)}`;
        access.set(at, { member, scopes, exp: Date.now() + TOKEN_TTL * 1000 });
        const out = { access_token: at, expires_in: TOKEN_TTL, scope: scopes.join(",") };
        if (rt) {
          out.refresh_token = rt.token;
          out.refresh_token_expires_in = Math.max(1, Math.round((rt.exp - Date.now()) / 1000));
        }
        return out;
      };
      if (f.get("grant_type") === "authorization_code") {
        const c = codes.get(f.get("code"));
        codes.delete(f.get("code"));
        if (!c) return send(res, 400, { error: "invalid_grant", error_description: "The authorization code is invalid or has expired" });
        if (c.redirectUri !== f.get("redirect_uri")) return send(res, 400, { error: "invalid_redirect_uri", error_description: "Unable to retrieve access token: appid/redirect uri/code verifier does not match authorization code" });
        let rt = null;
        if (REFRESH) {
          rt = { token: `AQX${rid(60)}`, exp: Date.now() + 365 * 86400_000 };
          refresh.set(rt.token, { member: c.member, scopes: c.scopes, exp: rt.exp });
        }
        return send(res, 200, issue(c.member, c.scopes, rt));
      }
      if (f.get("grant_type") === "refresh_token") {
        const r = refresh.get(f.get("refresh_token"));
        if (!r || r.exp < Date.now()) return send(res, 400, { error: "invalid_request", error_description: "The provided authorization grant or refresh token is invalid, expired or revoked" });
        return send(res, 200, issue(r.member, r.scopes, { token: f.get("refresh_token"), exp: r.exp }));
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }

    // --- uploads (URLs LinkedIn handed out) ---
    let m = /^\/upload\/image\/([A-Za-z0-9]+)$/.exec(path);
    if (req.method === "PUT" && m) {
      if (!authed(req, res)) return;
      const urn = `urn:li:image:${m[1]}`;
      const img = images.get(urn);
      if (!img) return liErr(res, 404, "Upload URL not found");
      const bytes = await readBody(req);
      img.bytes = bytes.length;
      img.type = isImage(bytes) ? (bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : "image/gif") : "unknown";
      img.status = "PROCESSING";
      img.failReason = isImage(bytes) ? null : "The file isn't a JPG, PNG or GIF";
      return send(res, 201);
    }
    m = /^\/upload\/video\/([A-Za-z0-9]+)\/(\d+)$/.exec(path);
    if (req.method === "PUT" && m) {
      if (!authed(req, res)) return;
      const v = videos.get(`urn:li:video:${m[1]}`);
      const part = v?.parts[Number(m[2])];
      if (!part) return liErr(res, 404, "Upload URL not found");
      const bytes = await readBody(req);
      if (bytes.length !== part.last - part.first + 1) return liErr(res, 400, `Part ${m[2]} should be ${part.last - part.first + 1} bytes, got ${bytes.length}`);
      part.bytes = bytes;
      part.etag = `/ambry-video/signedId/${rid(24)}`;
      return send(res, 200, undefined, { etag: part.etag });
    }

    // --- profile ---
    if (req.method === "GET" && path === "/v2/userinfo") {
      const t = authed(req, res);
      if (!t) return;
      if (!t.scopes.includes("openid")) return liErr(res, 403, "Not enough permissions to access: userinfo.GET.NO_VERSION");
      const p = memberOf(t.member);
      return send(res, 200, { sub: p.id, name: `${p.first} ${p.last}`, given_name: p.first, family_name: p.last, picture: null, locale: { country: "IN", language: "en" }, email_verified: true });
    }
    if (req.method === "GET" && path === "/v2/me") {
      const t = authed(req, res);
      if (!t) return;
      if (!t.scopes.includes("r_basicprofile")) return liErr(res, 403, "Not enough permissions to access: me.GET.NO_VERSION");
      const p = memberOf(t.member);
      return send(res, 200, { id: p.id, localizedFirstName: p.first, localizedLastName: p.last, vanityName: p.vanity });
    }

    if (!path.startsWith("/rest/")) return liErr(res, 404, `No route for ${req.method} ${path}`);
    if (!restHeadersOk(req, res)) return;
    const t = authed(req, res);
    if (!t) return;

    // --- Pages ---
    if (req.method === "GET" && path === "/rest/organizationAcls") {
      if (q.get("q") !== "roleAssignee") return liErr(res, 400, "Unsupported finder");
      if (!t.scopes.some((s) => s === "rw_organization_admin" || s === "r_organization_social" || s === "w_organization_social")) return liErr(res, 403, "Not enough permissions to access: organizationAcls.FINDER-roleAssignee");
      const all = t.member === "aSmoke01" ? [...roles].map(([org, role]) => ({ roleAssignee: `urn:li:person:${t.member}`, role, organization: `urn:li:organization:${org}`, state: "APPROVED" })) : [];
      const start = Number(q.get("start") ?? 0);
      const count = Math.min(Number(q.get("count") ?? 10), 100);
      const elements = all.slice(start, start + count);
      const links = start + count < all.length ? [{ rel: "next", type: "application/json", href: `/rest/organizationAcls?q=roleAssignee&start=${start + count}&count=${count}` }] : [];
      return send(res, 200, { elements, paging: { start, count, total: all.length, links } });
    }
    if (req.method === "GET" && path === "/rest/organizationsLookup") {
      const results = {};
      for (const id of idsList(q)) {
        const o = ORGS.find((x) => x.id === id);
        if (o) results[id] = { id: Number(o.id), localizedName: o.name, vanityName: o.vanity };
      }
      return send(res, 200, { results, statuses: {}, errors: {} });
    }

    // --- analytics ---
    if (req.method === "GET" && path === "/rest/organizationalEntityShareStatistics") {
      const org = /^urn:li:organization:(\d+)$/.exec(q.get("organizationalEntity") ?? "")?.[1];
      if (q.get("q") !== "organizationalEntity" || !org) return liErr(res, 400, "organizationalEntity is required");
      if (!t.scopes.includes("rw_organization_admin")) return liErr(res, 403, "Not enough permissions to access: organizationalEntityShareStatistics.FINDER-organizationalEntity");
      if (t.member !== "aSmoke01" || roles.get(org) !== "ADMINISTRATOR") return liErr(res, 403, "Not enough permissions to access: organizationalEntityShareStatistics (member is not an ADMINISTRATOR)");
      const kind = q.get("shares") ? "share" : "ugcPost";
      const elements = [];
      for (const urn of restList(q.get("shares") ?? q.get("ugcPosts"))) {
        const p = posts.find((x) => x.urn === urn && x.author === `urn:li:organization:${org}`);
        const n = p && liNumbers(p);
        if (n) elements.push({ organizationalEntity: `urn:li:organization:${org}`, [kind]: urn, totalShareStatistics: { ...n, engagement: (n.clickCount + n.likeCount + n.commentCount + n.shareCount) / n.impressionCount } });
      }
      return send(res, 200, { paging: { count: 10, start: 0, links: [] }, elements });
    }
    if (req.method === "GET" && path === "/rest/memberCreatorPostAnalytics") {
      if (!t.scopes.includes("r_member_postAnalytics")) return liErr(res, 403, "Not enough permissions to access: memberCreatorPostAnalytics.FINDER-entity");
      const m = /^\((share|ugc):(.+)\)$/.exec(q.get("entity") ?? "");
      const type = q.get("queryType");
      if (q.get("q") !== "entity" || !m || !["IMPRESSION", "MEMBERS_REACHED", "RESHARE", "REACTION", "COMMENT"].includes(type ?? "")) return liErr(res, 400, "Unsupported entity or queryType");
      const urn = decodeURIComponent(m[2]);
      const p = posts.find((x) => x.urn === urn && x.author === `urn:li:person:${t.member}`);
      const n = p && liNumbers(p);
      const count = !n ? 0 : { IMPRESSION: n.impressionCount, MEMBERS_REACHED: n.uniqueImpressionsCount, RESHARE: n.shareCount, REACTION: n.likeCount, COMMENT: n.commentCount }[type];
      return send(res, 200, { paging: { count: 10, start: 0, links: [] }, elements: [{ count, metricType: type, targetEntity: { [m[1] === "ugc" ? "ugcPost" : "share"]: urn } }] });
    }
    if (req.method === "GET" && path.startsWith("/rest/networkSizes/")) {
      const org = /^urn:li:organization:(\d+)$/.exec(decodeURIComponent(path.slice("/rest/networkSizes/".length)))?.[1];
      if (!org || q.get("edgeType") !== "COMPANY_FOLLOWED_BY_MEMBER") return liErr(res, 400, "Unsupported networkSizes request");
      return send(res, 200, { firstDegreeSize: 2100 + Number(org) % 100 * 13 + posts.filter((x) => x.author === `urn:li:organization:${org}`).length * 4 });
    }
    if (req.method === "GET" && path === "/rest/memberFollowersCount") {
      if (!t.scopes.includes("r_member_profileAnalytics")) return liErr(res, 403, "Not enough permissions to access: memberFollowersCount.FINDER-me");
      if (q.get("q") !== "me") return liErr(res, 400, "Unsupported finder");
      return send(res, 200, { paging: { count: 10, start: 0, links: [] }, elements: [{ memberFollowersCount: 640 + posts.filter((x) => x.author === `urn:li:person:${t.member}`).length * 3 }] });
    }

    // --- images ---
    if (req.method === "POST" && path === "/rest/images" && q.get("action") === "initializeUpload") {
      const b = await json(req);
      const owner = b?.initializeUploadRequest?.owner;
      const why = canAct(t, owner);
      if (why) return liErr(res, 403, why);
      const id = `D4D${rid(20)}`;
      images.set(`urn:li:image:${id}`, { owner, status: "WAITING_UPLOAD", bytes: 0, type: null, checks: 0, slow: behaviour(/\d+$/.exec(owner)?.[0]) === "slow" });
      return send(res, 200, { value: { uploadUrlExpiresAt: Date.now() + 86400_000, uploadUrl: `${base}/upload/image/${id}`, image: `urn:li:image:${id}` } });
    }
    m = /^\/rest\/images\/(.+)$/.exec(path);
    if (req.method === "GET" && m) {
      const urn = decodeURIComponent(m[1]);
      const img = images.get(urn);
      if (!img) return liErr(res, 404, "Image not found");
      return send(res, 200, { id: urn, owner: img.owner, ...statusOf(img) });
    }
    if (req.method === "GET" && path === "/rest/images" && q.get("ids")) {
      const results = {};
      for (const urn of idsList(q)) if (images.has(urn)) results[urn] = { id: urn, owner: images.get(urn).owner, ...statusOf(images.get(urn)) };
      return send(res, 200, { results, statuses: {}, errors: {} });
    }

    // --- videos ---
    if (req.method === "POST" && path === "/rest/videos" && q.get("action") === "initializeUpload") {
      const b = (await json(req))?.initializeUploadRequest ?? {};
      const why = canAct(t, b.owner);
      if (why) return liErr(res, 403, why);
      const size = Number(b.fileSizeBytes);
      if (!Number.isInteger(size) || size < 75 * 1024 || size > 500 * 1024 * 1024) return liErr(res, 400, "fileSizeBytes must be between 75 KB and 500 MB");
      const id = `D5D${rid(20)}`;
      const parts = [];
      for (let first = 0, n = 0; first < size; first += PART, n++) parts.push({ first, last: Math.min(first + PART, size) - 1, etag: null, bytes: null, url: `${base}/upload/video/${id}/${n}` });
      videos.set(`urn:li:video:${id}`, { owner: b.owner, size, parts, status: "WAITING_UPLOAD", checks: 0, slow: behaviour(/\d+$/.exec(b.owner)?.[0]) === "slow" });
      return send(res, 200, {
        value: {
          uploadUrlsExpireAt: Date.now() + 86400_000,
          video: `urn:li:video:${id}`,
          uploadInstructions: parts.map((p) => ({ uploadUrl: p.url, firstByte: p.first, lastByte: p.last })),
          uploadToken: "",
        },
      });
    }
    if (req.method === "POST" && path === "/rest/videos" && q.get("action") === "finalizeUpload") {
      const b = (await json(req))?.finalizeUploadRequest ?? {};
      const v = videos.get(b.video);
      if (!v) return liErr(res, 404, "Video not found");
      const want = v.parts.map((p) => p.etag);
      if (want.some((e) => !e) || JSON.stringify(want) !== JSON.stringify(b.uploadedPartIds ?? [])) return liErr(res, 400, "Uploaded part ids don't match the parts received");
      const file = Buffer.concat(v.parts.map((p) => p.bytes));
      v.status = "PROCESSING";
      v.failReason = file.toString("latin1", 4, 8) === "ftyp" ? null : "Not an MP4 file";
      return send(res, 200);
    }
    m = /^\/rest\/videos\/(.+)$/.exec(path);
    if (req.method === "GET" && m) {
      const urn = decodeURIComponent(m[1]);
      const v = videos.get(urn);
      if (!v) return liErr(res, 404, "Video not found");
      return send(res, 200, { id: urn, owner: v.owner, ...statusOf(v) });
    }

    // --- posts ---
    if (req.method === "POST" && path === "/rest/posts") {
      const b = await json(req);
      if (!b) return liErr(res, 400, "Request body isn't JSON");
      const why = canAct(t, b.author);
      if (why) return liErr(res, 403, why);
      const org = /^urn:li:organization:(\d+)$/.exec(b.author)?.[1];
      if (org && behaviour(org) === "busy") return liErr(res, 429, "Resource level throttle APPLICATION DAY limit for calls to this resource is reached.", {}, { "retry-after": "3600" });
      if (b.lifecycleState !== "PUBLISHED" || !b.visibility || !b.distribution) return liErr(res, 422, "/lifecycleState, /visibility and /distribution are required");
      const commentary = String(b.commentary ?? "");
      if (commentary.length > 3000) return liErr(res, 422, `/commentary :: length ${commentary.length} exceeds 3000`, { code: "UNPROCESSABLE_ENTITY" });
      const c = b.content ?? null;
      const ids = c?.media ? [c.media.id] : c?.multiImage ? (c.multiImage.images ?? []).map((i) => i.id) : c?.article?.thumbnail ? [c.article.thumbnail] : [];
      if (c?.multiImage && (ids.length < 2 || ids.length > 20)) return liErr(res, 422, "/content/multiImage/images :: must hold 2 to 20 images");
      if (c?.article && (!c.article.source || !c.article.title)) return liErr(res, 422, "/content/article :: source and title are required");
      for (const id of ids) {
        const a = images.get(id) ?? videos.get(id);
        if (!a) return liErr(res, 422, `${id} doesn't exist`);
        if (a.owner !== b.author) return liErr(res, 422, `${id} belongs to another author`);
        if (a.status !== "AVAILABLE") return liErr(res, 422, `${id} isn't ready (${a.status})`);
      }
      if (!c && !commentary.trim()) return liErr(res, 422, "/commentary :: a post needs text or content");
      const dup = posts.find((p) => p.author === b.author && p.commentary === commentary && commentary.trim());
      if (dup) return liErr(res, 422, `Content is a duplicate of ${dup.urn}`, { code: "DUPLICATE_POST" });
      const urn = `urn:li:share:7${digits(18)}`;
      posts.push({
        urn,
        author: b.author,
        commentary,
        visibility: b.visibility,
        kind: c?.media ? (c.media.id.startsWith("urn:li:video:") ? "video" : "image") : c?.multiImage ? "multi_image" : c?.article ? "article" : "text",
        content: c,
        at: new Date().toISOString(),
      });
      if (org && behaviour(org) === "drop") return req.socket.destroy();
      return send(res, 201, undefined, { "x-restli-id": urn, "x-linkedin-id": urn });
    }

    return liErr(res, 404, `No route for ${req.method} ${path}`);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) liErr(res, 500, "Internal Server Error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`fake LinkedIn on http://${HOST}:${PORT}  (client ${CLIENT_ID}, video parts of ${PART} bytes${REFRESH ? ", refresh tokens on" : ""})`);
});
