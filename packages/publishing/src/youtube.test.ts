import { afterEach, describe, expect, it, vi } from "vitest";
import { requiredVariants, youtubeQuotaResetsAt } from "@posthub/core";
import { PublishError, memoryProgress, type AdapterAccount, type AdapterContext, type GoogleConfig, type PublishAsset } from "./adapter";
import { youtubeAdapter, type YouTubePayload } from "./youtube/adapter";
import { classifyYouTubeFailure } from "./youtube/api";
import { SCOPE_MANAGE, YOUTUBE_SCOPES, exchangeGoogleCode, googleAuthUrl, refreshGoogleToken, type YouTubeTokens } from "./youtube/oauth";

const KiB = 1024;
const CFG: GoogleConfig = {
  authBase: "http://accounts.test",
  tokenBase: "http://oauth.test",
  apiBase: "http://yt.test",
  clientId: "1234-x.apps.googleusercontent.com",
  clientSecret: "GOCSPX-secret-0000",
  dailyUnits: 10_000,
  dailyUploads: 100,
  chunkBytes: 256 * KiB,
};
const TOKENS: YouTubeTokens = { refreshToken: "1//refresh", accessToken: "ya29.access", accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: [...YOUTUBE_SCOPES] };

type Answer = { status?: number; json?: unknown; headers?: Record<string, string> } | Error | "drop";
type Call = { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: unknown; bytes: number };

/**
 * A stand-in for YouTube: resumable sessions that remember how many bytes arrived, and a router
 * for everything else. Records every call.
 */
function fakeYouTube(opts: { route?: (c: Call, n: number) => Answer | undefined; onChunk?: (c: Call, received: number) => Answer | undefined; privacy?: string } = {}) {
  const calls: Call[] = [];
  const sessions = new Map<string, { total: number; received: number; done: boolean }>();
  let nextSession = 1;
  const quota = { units: 0, uploads: 0 };
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const raw = init?.body;
    let body: unknown = raw;
    let bytes = 0;
    if (raw instanceof Blob) {
      bytes = raw.size;
      body = headers["content-type"]?.startsWith("multipart/") ? await raw.text() : null;
    } else if (typeof raw === "string") {
      body = raw.startsWith("{") ? JSON.parse(raw) : raw;
    } else if (raw instanceof URLSearchParams) body = Object.fromEntries(raw.entries());
    const c: Call = { method: init?.method ?? "GET", path: u.pathname, query: Object.fromEntries(u.searchParams.entries()), headers, body, bytes };
    calls.push(c);
    const n = calls.filter((x) => x.method === c.method && x.path === c.path).length;
    const respond = (a: Answer | undefined): Response => {
      if (a === "drop") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
      if (a instanceof Error) throw a;
      const answer = a ?? { status: 400, json: { error: { code: 400, message: `no route ${c.method} ${c.path}`, errors: [{ reason: "badRequest" }] } } };
      return new Response(answer.status === 308 || answer.json === undefined ? null : JSON.stringify(answer.json), { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } });
    };
    const custom = opts.route?.(c, n);
    if (custom) return respond(custom);

    if (c.method === "POST" && c.path === "/upload/youtube/v3/videos") {
      const id = `s${nextSession++}`;
      sessions.set(id, { total: Number(headers["x-upload-content-length"]), received: 0, done: false });
      return respond({ status: 200, json: {}, headers: { location: `http://upload.test/session/${id}` } });
    }
    if (c.method === "PUT" && c.path.startsWith("/session/")) {
      const s = sessions.get(c.path.split("/").pop()!);
      if (!s) return respond({ status: 404, json: { error: { code: 404, message: "gone" } } });
      const video = { id: "vid123", status: { uploadStatus: "uploaded", privacyStatus: opts.privacy ?? "private" } };
      const range = () => (s.received ? { range: `bytes=0-${s.received - 1}` } : undefined);
      if (/^bytes \*\//.test(headers["content-range"] ?? "")) return respond(s.done ? { status: 200, json: video } : { status: 308, headers: range() });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["content-range"] ?? "")!;
      const special = opts.onChunk?.(c, s.received);
      if (special && special !== "drop") return respond(special);
      if (Number(m[1]) === s.received) s.received = Number(m[2]) + 1;
      if (s.received === s.total) s.done = true;
      if (special === "drop") return respond("drop");
      return respond(s.done ? { status: 201, json: video } : { status: 308, headers: range() });
    }
    if (c.method === "GET" && c.path === "/youtube/v3/videos") {
      return respond({ json: { items: [{ id: c.query.id, status: { uploadStatus: "processed", privacyStatus: "private" }, processingDetails: { processingStatus: "succeeded" } }] } });
    }
    if (c.method === "POST" && (c.path === "/upload/youtube/v3/thumbnails/set" || c.path === "/upload/youtube/v3/captions" || c.path === "/youtube/v3/playlistItems")) return respond({ json: { id: "x" } });
    return respond(undefined);
  }) as typeof fetch;
  const ctx: AdapterContext = {
    fetch: fetchFn,
    readMedia: async (k) => Buffer.alloc(k.includes("video") ? 600 * KiB : 2 * KiB, 1),
    google: CFG,
    quota: {
      today: async () => ({ ...quota }),
      spend: async (units, uploads = 0) => {
        quota.units += units;
        quota.uploads += uploads;
      },
    },
    sleep: async () => {},
  };
  const of = (method: string, path: string) => calls.filter((c) => c.method === method && c.path.startsWith(path));
  return { ctx, calls, quota, of, sessions };
}

const account: AdapterAccount = { id: "a1", platform: "youtube", externalId: "UCchannel", displayName: "Kulhad Kitchen", handle: "@kulhad", defaultLanguage: null, defaultHashtags: [], defaultSignature: "", platformMeta: {} };
const video = (over: Record<string, unknown> = {}) => ({ id: "v1", assetId: "vid", type: "video", mimeType: "video/mp4", width: 1920, height: 1080, durationSec: 120, order: 0, ...over });
const photo = { id: "p1", assetId: "img", type: "image", mimeType: "image/jpeg", width: 1920, height: 1200, altText: "Chai", decorative: false, order: 1 };
const pkg = (yt: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  core: { language: "en" },
  text: { title: "Monsoon menu", body: "Chai is back." },
  media: [video()],
  platformOverrides: { youtube: yt },
  localizations: {},
  ...extra,
});
function assetsFor(p: unknown): Record<string, PublishAsset> {
  const out: Record<string, PublishAsset> = {};
  for (const { assetId, variant } of requiredVariants(p, ["youtube"])) {
    const isVideo = variant.includes("video");
    const a = (out[assetId] ??= { id: assetId, kind: isVideo ? "video" : "image", status: "ready", mimeType: isVideo ? "video/mp4" : "image/jpeg", sizeBytes: 1000, variants: [] });
    a.variants.push({ key: variant, status: "ready", storageKey: `k/${assetId}-${isVideo ? "video" : "thumb"}`, mimeType: isVideo ? "video/mp4" : "image/jpeg", width: 1280, height: 720, error: null });
  }
  out.cap = { id: "cap", kind: "caption", status: "ready", mimeType: "application/x-subrip", sizeBytes: 100, storageKey: "k/cap.srt", variants: [] };
  return out;
}
const opts = (p: unknown, publishAt: Date | null = null) => ({ language: "en", altPolicy: "block" as const, assets: assetsFor(p), publishAt });
const payloadOf = (p: ReturnType<typeof pkg>, publishAt: Date | null = null) => youtubeAdapter.transform(p, account, opts(p, publishAt)) as YouTubePayload;

afterEach(() => vi.useRealTimers());

describe("YouTube error classification", () => {
  const cls = (f: Parameters<typeof classifyYouTubeFailure>[0]) => {
    const e = classifyYouTubeFailure(f);
    return [e.errorClass, e.code, e.countsAsAttempt, !!e.accountProblem];
  };
  const err = (reason: string, code = 403) => ({ code, message: reason, errors: [{ reason }] });
  it.each([
    [{ status: 401, error: err("authError", 401) }, ["permanent", "token_rejected", true, true]],
    [{ status: 403, error: err("quotaExceeded") }, ["retryable", "quota_exceeded", false, false]],
    [{ status: 400, error: err("uploadLimitExceeded", 400) }, ["retryable", "upload_limit", false, false]],
    [{ status: 403, error: err("rateLimitExceeded") }, ["retryable", "rate_limited", true, false]],
    [{ status: 401, error: err("youtubeSignupRequired", 401) }, ["permanent", "token_rejected", true, true]],
    [{ status: 403, error: err("youtubeSignupRequired") }, ["permanent", "no_channel", true, true]],
    [{ status: 403, error: err("insufficientPermissions") }, ["permanent", "no_rights", true, true]],
    [{ status: 400, error: err("invalidTitle", 400) }, ["permanent", "content_refused", true, false]],
    [{ status: 403, error: err("forbidden") }, ["permanent", "forbidden", true, false]],
    [{ status: 503, error: err("backendError", 503) }, ["retryable", "youtube_error", true, false]],
    [{ status: 502, error: null }, ["ambiguous", "unreadable_answer", true, false]],
    [{ network: "ECONNREFUSED" }, ["retryable", "network_unreachable", true, false]],
    [{ network: "TIMEOUT" }, ["ambiguous", "no_response", true, false]],
  ])("%j", (f, expected) => {
    expect(cls({ mutation: true, ...f })).toEqual(expected);
  });

  it("quota waits until the Pacific reset", () => {
    const now = new Date("2026-07-12T10:00:00Z");
    const e = classifyYouTubeFailure({ status: 403, error: err("quotaExceeded"), mutation: true, now });
    expect(e.retryAfterMs).toBe(youtubeQuotaResetsAt(now).getTime() - now.getTime() + 5 * 60_000);
    // 10:00 UTC is 03:00 in Los Angeles (summer): the reset is 21 h away.
    expect(Math.round(e.retryAfterMs! / 3600_000)).toBe(21);
  });

  it("reads retry after a timeout", () => {
    expect(cls({ network: "TIMEOUT", mutation: false })).toEqual(["retryable", "no_response", true, false]);
  });
});

describe("Google sign-in", () => {
  it("asks for offline access and always shows consent", () => {
    const u = new URL(googleAuthUrl(CFG, "http://app/cb", "st8"));
    expect(u.origin + u.pathname).toBe("http://accounts.test/o/oauth2/v2/auth");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: CFG.clientId, redirect_uri: "http://app/cb", response_type: "code", access_type: "offline", state: "st8", scope: YOUTUBE_SCOPES.join(" ") });
    expect(u.searchParams.get("prompt")).toContain("consent");
  });

  const tokenFetch = (json: unknown, status = 200) => (async () => new Response(JSON.stringify(json), { status })) as unknown as typeof fetch;

  it("needs a refresh token and the upload + read scopes", async () => {
    const scope = YOUTUBE_SCOPES.join(" ");
    const t = await exchangeGoogleCode(CFG, tokenFetch({ access_token: "a", refresh_token: "r", expires_in: 3599, scope }), "code", "http://app/cb", new Date("2026-01-01T00:00:00Z"));
    expect(t).toEqual({ refreshToken: "r", accessToken: "a", accessTokenExpiresAt: "2026-01-01T00:59:59.000Z", scopes: [...YOUTUBE_SCOPES] });
    await expect(exchangeGoogleCode(CFG, tokenFetch({ access_token: "a", expires_in: 3599, scope }), "code", "x")).rejects.toThrow(/lasting access/);
    await expect(exchangeGoogleCode(CFG, tokenFetch({ access_token: "a", refresh_token: "r", scope: YOUTUBE_SCOPES[1] }), "code", "x")).rejects.toThrow(/upload videos/);
    await expect(exchangeGoogleCode(CFG, tokenFetch({ error: "invalid_grant", error_description: "Bad code" }, 400), "code", "x")).rejects.toThrow(/Bad code/);
  });

  it("refresh: keeps the refresh token; invalid_grant means reconnect", async () => {
    const t = await refreshGoogleToken(CFG, tokenFetch({ access_token: "new", expires_in: 3599, scope: YOUTUBE_SCOPES.join(" ") }), TOKENS);
    expect(t).toMatchObject({ accessToken: "new", refreshToken: "1//refresh" });
    const e = await refreshGoogleToken(CFG, tokenFetch({ error: "invalid_grant" }, 400), TOKENS).catch((x: PublishError) => x);
    expect(e).toBeInstanceOf(PublishError);
    expect(e).toMatchObject({ errorClass: "permanent", code: "token_rejected" });
    expect((e as PublishError).accountProblem).toMatch(/Testing mode/);
    const bad = await refreshGoogleToken(CFG, tokenFetch({ error: "invalid_client" }, 401), TOKENS).catch((x: PublishError) => x);
    expect(bad).toMatchObject({ code: "not_configured" });
    const down = await refreshGoogleToken(CFG, tokenFetch({ error: "internal" }, 503), TOKENS).catch((x: PublishError) => x);
    expect(down).toMatchObject({ errorClass: "retryable" });
  });

  it("the adapter renews only when the access token is about to run out", async () => {
    const f = fakeYouTube({ route: (c) => (c.path === "/token" ? { json: { access_token: "fresh", expires_in: 3599 } } : undefined) });
    f.ctx.google = { ...CFG, tokenBase: "http://oauth.test" };
    expect(await youtubeAdapter.refreshToken(account, TOKENS, f.ctx)).toBeNull();
    const soon = { ...TOKENS, accessTokenExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
    const r = await youtubeAdapter.refreshToken(account, soon, f.ctx);
    expect(r?.tokens).toMatchObject({ accessToken: "fresh", refreshToken: "1//refresh" });
    expect(f.calls[0]!.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "1//refresh", client_id: CFG.clientId });
  });
});

describe("YouTube transform", () => {
  it("private by default; video copy, category, kids and AI disclosure", () => {
    const p = pkg({}, { disclosure: { aiGenerated: true, madeForKids: true } });
    const out = payloadOf(p);
    expect(out).toMatchObject({ channelId: "UCchannel", title: "Monsoon menu", description: "Chai is back.", privacyStatus: "private", publishAt: null, categoryId: "22", madeForKids: true, syntheticMedia: true, notifySubscribers: true, short: false, thumbnail: null, captions: [] });
    expect(out.video.mimeType).toBe("video/mp4");
  });

  it("publishAt only for public videos still ahead", () => {
    const later = new Date(Date.now() + 3600_000);
    expect(payloadOf(pkg({ privacyStatus: "public" }), later).publishAt).toBe(later.toISOString());
    expect(payloadOf(pkg({ privacyStatus: "unlisted" }), later).publishAt).toBeNull();
    expect(payloadOf(pkg({ privacyStatus: "public" }), new Date(Date.now() - 60_000)).publishAt).toBeNull();
  });

  it("chapters go into the description; thumbnail, captions and playlists come along", () => {
    const p = pkg(
      { chapters: [{ startSec: 0, title: "Intro" }, { startSec: 30, title: "Brewing" }, { startSec: 75, title: "Tasting" }], thumbnailAssetId: "img", playlistIds: ["PLabc"] },
      { media: [{ ...video(), captions: [{ assetId: "cap", format: "srt", language: "hi", name: "Hindi" }] }, photo] },
    );
    const out = payloadOf(p);
    expect(out.description).toMatch(/0:00 Intro\n0:30 Brewing\n1:15 Tasting/);
    expect(out.thumbnail).toEqual({ storageKey: "k/img-thumb", mimeType: "image/jpeg" });
    expect(out.captions).toEqual([{ storageKey: "k/cap.srt", mimeType: "application/x-subrip", format: "srt", language: "hi", name: "Hindi" }]);
    expect(out.playlistIds).toEqual(["PLabc"]);
  });

  it("waits for the thumbnail copy, naming it", () => {
    const p = pkg({ thumbnailAssetId: "img" }, { media: [video(), photo] });
    const assets = assetsFor(p);
    assets.img!.variants[0]!.status = "processing";
    const e = (() => {
      try {
        youtubeAdapter.transform(p, account, { language: "en", altPolicy: "block", assets });
      } catch (x) {
        return x as PublishError;
      }
    })();
    expect(e).toMatchObject({ errorClass: "retryable", code: "media_processing", countsAsAttempt: false });
    expect(e!.needsVariants?.[0]?.assetId).toBe("img");
  });

  it("other languages become localizations", () => {
    const p = pkg({}, { localizations: { hi: { text: { title: "मानसून मेन्यू", body: "चाय वापस आ गई है।" } } } });
    expect(payloadOf(p).localizations).toEqual({ hi: { title: "मानसून मेन्यू", description: "चाय वापस आ गई है।" } });
  });
});

describe("YouTube publish", () => {
  const go = (f: ReturnType<typeof fakeYouTube>, payload: YouTubePayload, state: Record<string, unknown> = {}, tokens = TOKENS) =>
    youtubeAdapter.publish(payload, account, tokens, "idem", f.ctx, memoryProgress(state));

  it("resumable upload in chunks, then processing, thumbnail, captions and playlists", async () => {
    const f = fakeYouTube();
    const p = pkg({ thumbnailAssetId: "img", playlistIds: ["PLabc"], notifySubscribers: false }, { media: [{ ...video(), captions: [{ assetId: "cap", format: "srt", language: "en" }] }, photo] });
    const state: Record<string, unknown> = {};
    const r = await go(f, payloadOf(p), state);
    expect(r).toMatchObject({ externalId: "vid123", url: "https://www.youtube.com/watch?v=vid123", notes: undefined });

    const [start] = f.of("POST", "/upload/youtube/v3/videos");
    expect(start!.query).toMatchObject({ uploadType: "resumable", part: "snippet,status", notifySubscribers: "false" });
    expect(start!.headers).toMatchObject({ authorization: "Bearer ya29.access", "x-upload-content-length": String(600 * KiB), "x-upload-content-type": "video/mp4" });
    expect(start!.body).toMatchObject({ snippet: { title: "Monsoon menu", categoryId: "22" }, status: { privacyStatus: "private", selfDeclaredMadeForKids: false } });
    // 600 KiB in 256 KiB chunks.
    expect(f.of("PUT", "/session/").map((c) => c.headers["content-range"])).toEqual([`bytes 0-262143/614400`, `bytes 262144-524287/614400`, `bytes 524288-614399/614400`]);

    expect(f.of("POST", "/upload/youtube/v3/thumbnails/set")[0]!.query).toEqual({ videoId: "vid123" });
    const cap = f.of("POST", "/upload/youtube/v3/captions")[0]!;
    expect(cap.query).toMatchObject({ part: "snippet", uploadType: "multipart" });
    expect(cap.body).toMatch(/"videoId":"vid123","language":"en"/);
    expect(f.of("POST", "/youtube/v3/playlistItems")[0]!.body).toMatchObject({ snippet: { playlistId: "PLabc", resourceId: { videoId: "vid123" } } });
    // 1 upload; units: 1 status read + 50 thumbnail + 400 caption + 50 playlist.
    expect(f.quota).toEqual({ uploads: 1, units: 501 });
    expect(state).toMatchObject({ videoId: "vid123", processed: true, thumbnailDone: true, session: null });
  });

  it("a scheduled public video is uploaded private with publishAt", async () => {
    const f = fakeYouTube();
    const at = new Date(Date.now() + 3600_000);
    await go(f, payloadOf(pkg({ privacyStatus: "public" }), at));
    expect(f.of("POST", "/upload/youtube/v3/videos")[0]!.body).toMatchObject({ status: { privacyStatus: "private", publishAt: at.toISOString() } });
  });

  it("resumes a saved session from where YouTube got to, without a new session", async () => {
    const f = fakeYouTube();
    const payload = payloadOf(pkg());
    // A first attempt that died after one chunk.
    const state: Record<string, unknown> = {};
    const first = fakeYouTube({ onChunk: (_c, received) => (received >= 256 * KiB ? new Error("worker died") : undefined) });
    await expect(go(first, payload, state)).rejects.toThrow();
    expect(state.session).toMatchObject({ uri: "http://upload.test/session/s1" });
    // The next attempt talks to the same session (moved into the second fake).
    f.sessions.set("s1", { total: 600 * KiB, received: 256 * KiB, done: false });
    const r = await go(f, payload, state);
    expect(r.externalId).toBe("vid123");
    expect(f.of("POST", "/upload/youtube/v3/videos")).toHaveLength(0);
    expect(f.of("PUT", "/session/").map((c) => c.headers["content-range"])).toEqual([`bytes */614400`, `bytes 262144-524287/614400`, `bytes 524288-614399/614400`]);
  });

  it("a session that finished on the last attempt returns the video; nothing is sent twice", async () => {
    const f = fakeYouTube();
    f.sessions.set("s9", { total: 600 * KiB, received: 600 * KiB, done: true });
    const r = await go(f, payloadOf(pkg()), { session: { uri: "http://upload.test/session/s9", total: 600 * KiB, at: Date.now(), finalSent: true } });
    expect(r.externalId).toBe("vid123");
    expect(f.of("PUT", "/session/")).toHaveLength(1);
  });

  it("the connection drops on the last chunk: asks the session, finds the video", async () => {
    const f = fakeYouTube({ onChunk: (c) => (c.headers["content-range"]?.endsWith("614399/614400") ? "drop" : undefined) });
    const r = await go(f, payloadOf(pkg()));
    expect(r.externalId).toBe("vid123");
    expect(f.of("POST", "/upload/youtube/v3/videos")).toHaveLength(1);
    expect(f.of("PUT", "/session/").at(-1)!.headers["content-range"]).toBe("bytes */614400");
  });

  it("a 503 mid-upload resumes from YouTube's offset", async () => {
    let failed = false;
    const f = fakeYouTube({ onChunk: (_c, received) => (received === 256 * KiB && !failed ? ((failed = true), { status: 503, json: { error: { code: 503, errors: [{ reason: "backendError" }] } } }) : undefined) });
    const r = await go(f, payloadOf(pkg()));
    expect(r.externalId).toBe("vid123");
    expect(f.of("PUT", "/session/").map((c) => c.headers["content-range"])).toEqual([`bytes 0-262143/614400`, `bytes 262144-524287/614400`, `bytes */614400`, `bytes 262144-524287/614400`, `bytes 524288-614399/614400`]);
  });

  it("session gone after the last chunk was sent: a person checks", async () => {
    const f = fakeYouTube();
    const e = await go(f, payloadOf(pkg()), { session: { uri: "http://upload.test/session/missing", total: 600 * KiB, at: Date.now(), finalSent: true } }).catch((x: PublishError) => x);
    expect(e).toMatchObject({ errorClass: "ambiguous", code: "upload_unconfirmed" });
  });

  it("session gone before the end: starts a new one", async () => {
    const f = fakeYouTube();
    const r = await go(f, payloadOf(pkg()), { session: { uri: "http://upload.test/session/missing", total: 600 * KiB, at: Date.now() } });
    expect(r.externalId).toBe("vid123");
    expect(f.of("POST", "/upload/youtube/v3/videos")).toHaveLength(1);
  });

  it("long uploads hand the worker back between slices, without using an attempt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = fakeYouTube({ onChunk: () => (vi.advanceTimersByTime(6 * 60_000), undefined) });
    const state: Record<string, unknown> = {};
    const e = await go(f, payloadOf(pkg()), state).catch((x: PublishError) => x);
    expect(e).toMatchObject({ errorClass: "retryable", code: "upload_continuing", countsAsAttempt: false });
    expect((e as PublishError).message).toMatch(/85% so far/);
    const r = await go(f, payloadOf(pkg()), state);
    expect(r.externalId).toBe("vid123");
    expect(f.of("POST", "/upload/youtube/v3/videos")).toHaveLength(1);
  });

  it("processing: polls, then hands the worker back; rejected videos fail with YouTube's reason", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const processing = fakeYouTube({
      route: (c) => (c.method === "GET" && c.path === "/youtube/v3/videos" ? { json: { items: [{ id: "vid123", status: { uploadStatus: "uploaded" }, processingDetails: { processingStatus: "processing" } }] } } : undefined),
    });
    processing.ctx.sleep = async (ms) => void vi.advanceTimersByTime(ms);
    const state: Record<string, unknown> = {};
    const e = await go(processing, payloadOf(pkg()), state).catch((x: PublishError) => x);
    expect(e).toMatchObject({ errorClass: "retryable", code: "platform_processing", countsAsAttempt: false });
    expect(state.videoId).toBe("vid123");
    // Next attempt: done, and no second upload.
    const done = fakeYouTube();
    expect((await go(done, payloadOf(pkg()), state)).externalId).toBe("vid123");
    expect(done.of("POST", "/upload/youtube/v3/videos")).toHaveLength(0);

    const dup = fakeYouTube({
      route: (c) => (c.method === "GET" && c.path === "/youtube/v3/videos" ? { json: { items: [{ id: "vid123", status: { uploadStatus: "rejected", rejectionReason: "duplicate" } }] } } : undefined),
    });
    const r = await go(dup, payloadOf(pkg())).catch((x: PublishError) => x);
    expect(r).toMatchObject({ errorClass: "permanent", code: "rejected" });
    expect((r as PublishError).message).toMatch(/duplicate/);
  });

  it("still processing after 3 hours: published with a note", async () => {
    const f = fakeYouTube({
      route: (c) => (c.method === "GET" && c.path === "/youtube/v3/videos" ? { json: { items: [{ id: "vid123", status: { uploadStatus: "uploaded" }, processingDetails: { processingStatus: "processing" } }] } } : undefined),
    });
    const r = await go(f, payloadOf(pkg()), { videoId: "vid123", uploadedAt: Date.now() - 4 * 3600_000 });
    expect(r.notes?.[0]).toMatch(/still processing/);
  });

  it("extras that fail become notes; the video still counts as published", async () => {
    const err = (reason: string, status = 403) => ({ status, json: { error: { code: status, message: `${reason} said`, errors: [{ reason }] } } });
    const f = fakeYouTube({
      privacy: "unlisted",
      route: (c) =>
        c.path === "/upload/youtube/v3/thumbnails/set" ? err("forbidden") : c.path === "/youtube/v3/playlistItems" ? err("playlistNotFound", 404) : undefined,
    });
    const p = pkg({ thumbnailAssetId: "img", playlistIds: ["PLgone"] }, { media: [{ ...video(), captions: [{ assetId: "cap", format: "srt", language: "en" }] }, photo] });
    const r = await go(f, payloadOf(p), {}, { ...TOKENS, scopes: TOKENS.scopes.filter((s) => s !== SCOPE_MANAGE) });
    expect(r.externalId).toBe("vid123");
    expect(r.notes).toEqual([
      expect.stringMatching(/set this video to unlisted instead of private/),
      expect.stringMatching(/custom thumbnail wasn’t set: this channel can’t use custom thumbnails/),
      expect.stringMatching(/Caption files weren’t added: PostHub wasn’t allowed/),
      expect.stringMatching(/playlist PLgone/),
    ]);
    expect(f.of("POST", "/upload/youtube/v3/captions")).toHaveLength(0);
  });

  it("checks today's quota before uploading, and waits for the reset", async () => {
    const f = fakeYouTube();
    f.quota.units = 9_995;
    const e = await go(f, payloadOf(pkg())).catch((x: PublishError) => x);
    expect(e).toMatchObject({ errorClass: "retryable", code: "quota_exceeded", countsAsAttempt: false });
    expect(f.calls).toHaveLength(0);
    f.quota.units = 0;
    f.quota.uploads = 100;
    expect(await go(f, payloadOf(pkg())).catch((x: PublishError) => x.code)).toBe("quota_exceeded");
  });

  it("a refused upload start is permanent with YouTube's words", async () => {
    const f = fakeYouTube({ route: (c) => (c.method === "POST" && c.path === "/upload/youtube/v3/videos" ? { status: 400, json: { error: { code: 400, message: "Bad title", errors: [{ reason: "invalidTitle", message: "Bad title" }] } } } : undefined) });
    const e = await go(f, payloadOf(pkg())).catch((x: PublishError) => x);
    expect(e).toMatchObject({ errorClass: "permanent", code: "content_refused" });
    expect((e as PublishError).message).toMatch(/Bad title/);
  });

  it("verify: the channel is there; a dead sign-in flags the account", async () => {
    const ok = fakeYouTube({ route: (c) => (c.path === "/youtube/v3/channels" ? { json: { items: [{ id: "UCchannel", snippet: { title: "K" } }] } } : undefined) });
    expect(await youtubeAdapter.verify(account, TOKENS, ok.ctx)).toEqual({ ok: true, scopes: TOKENS.scopes, expiresAt: null });
    const none = fakeYouTube({ route: (c) => (c.path === "/youtube/v3/channels" ? { json: { items: [] } } : undefined) });
    expect(await youtubeAdapter.verify(account, TOKENS, none.ctx)).toMatchObject({ ok: false });
    const dead = fakeYouTube({ route: (c) => (c.path === "/youtube/v3/channels" ? { status: 401, json: { error: { code: 401, errors: [{ reason: "authError" }] } } } : undefined) });
    expect(await youtubeAdapter.verify(account, TOKENS, dead.ctx)).toMatchObject({ ok: false, reason: expect.stringMatching(/Reconnect/) });
    const unset = fakeYouTube();
    unset.ctx.google = { ...CFG, clientId: undefined };
    expect(await youtubeAdapter.verify(account, TOKENS, unset.ctx)).toMatchObject({ ok: null });
  });
});
