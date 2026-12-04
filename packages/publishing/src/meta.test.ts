import { describe, expect, it, vi } from "vitest";
import { requiredVariants } from "@posthub/core";
import { PublishError, memoryProgress, type AdapterAccount, type AdapterContext, type MetaConfig, type PublishAsset } from "./adapter";
import { facebookAdapter, type FacebookPayload } from "./facebook/adapter";
import { instagramAdapter, type InstagramPayload } from "./instagram/adapter";
import { appSecretProof, classifyGraphFailure, graphCall, regainAccessMs } from "./meta/graph";
import { META_SCOPES, listMetaTargets, metaAuthUrl } from "./meta/oauth";

const CFG: MetaConfig = { graphBase: "http://graph.test", videoBase: "http://video.test", oauthBase: "http://www.test", version: "v25.0", appId: "1234567890", appSecret: "a".repeat(32) };
const TOKEN = "EAAGpagetoken";

type Answer = { status?: number; json?: unknown; headers?: Record<string, string> } | Error;
type Call = { method: string; host: string; path: string; params: Record<string, string>; files: Record<string, { name: string; size: number }> };

/** A stand-in for the Graph API: answers by "METHOD path" (path after the version) and records calls. */
function fakeGraph(route: (c: Call, n: number) => Answer | undefined) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const params: Record<string, string> = {};
    const files: Call["files"] = {};
    u.searchParams.forEach((v, k) => (params[k] = v));
    if (init?.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        if (typeof v === "string") params[k] = v;
        else files[k] = { name: v.name, size: v.size };
      }
    } else if (init?.body instanceof URLSearchParams) init.body.forEach((v, k) => (params[k] = v));
    const c: Call = { method: init?.method ?? "GET", host: u.host, path: u.pathname.replace(/^\/v25\.0\//, ""), params, files };
    calls.push(c);
    const a = route(c, calls.filter((x) => x.method === c.method && x.path === c.path).length) ?? { status: 400, json: { error: { message: `no route ${c.method} ${c.path}`, code: 100 } } };
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.json ?? {}), { status: a.status ?? 200, headers: { "content-type": "application/json", ...a.headers } });
  }) as typeof fetch;
  const ctx: AdapterContext = {
    fetch: fetchFn,
    readMedia: async (k) => Buffer.from(`bytes-of-${k}`),
    meta: CFG,
    publicMediaUrl: async (assetId, variant) => `https://media.example/m/${assetId}/${variant}?sig=x`,
    sleep: async () => {},
  };
  return { ctx, calls, posts: (path: string) => calls.filter((c) => c.method === "POST" && c.path === path) };
}
const ok = (json: unknown): Answer => ({ json });
const gErr = (code: number, message: string, extra: Record<string, unknown> = {}, status = 400): Answer => ({ status, json: { error: { message, type: "OAuthException", code, ...extra } } });

const account = (platform: "facebook" | "instagram", externalId: string): AdapterAccount => ({
  id: "a1",
  platform,
  externalId,
  displayName: "Kulhad Café",
  handle: null,
  defaultLanguage: null,
  defaultHashtags: [],
  defaultSignature: "",
  platformMeta: { pageId: "111" },
});
const pkg = (media: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  core: { language: "en" },
  text: { title: "Monsoon menu", body: "Chai is back." },
  media,
  platformOverrides: {},
  localizations: {},
  ...extra,
});
const photo = (n: number, over: Record<string, unknown> = {}) => ({ id: `m${n}`, assetId: `as${n}`, type: "image", mimeType: "image/jpeg", width: 1080, height: 1350, altText: `Cup ${n}`, decorative: false, order: n, ...over });
const clip = (n: number) => ({ id: `m${n}`, assetId: `as${n}`, type: "video", mimeType: "video/mp4", width: 1080, height: 1920, durationSec: 20, altText: "", decorative: false, order: n });
const asset = (id: string, key: string, kind: "image" | "video" = "image"): PublishAsset => ({
  id,
  kind,
  status: "ready",
  mimeType: kind === "image" ? "image/jpeg" : "video/mp4",
  sizeBytes: 50_000,
  ...(kind === "video" ? { video: { videoCodec: "h264", audioCodec: "aac", fps: 30, container: "mp4", durationSec: 20 } } : {}),
  variants: [{ key, status: "ready", storageKey: `k/${id}-${key}`, mimeType: kind === "image" ? "image/jpeg" : "video/mp4", width: 1080, height: kind === "image" ? 1350 : 1920, error: null }],
});
/** Ready assets with exactly the platform copies this package needs. */
function assetsFor(p: unknown, platform: "facebook" | "instagram"): Record<string, PublishAsset> {
  const out: Record<string, PublishAsset> = {};
  for (const { assetId, variant } of requiredVariants(p, [platform])) {
    const video = variant.includes("video") || variant.includes("reel");
    const a = (out[assetId] ??= { ...asset(assetId, variant, video ? "video" : "image"), variants: [] });
    a.variants.push(asset(assetId, variant, video ? "video" : "image").variants[0]!);
  }
  return out;
}
const opts = (assets: Record<string, PublishAsset> = {}) => ({ language: "en", altPolicy: "block" as const, assets });

describe("Graph error classification", () => {
  const cls = (f: Parameters<typeof classifyGraphFailure>[0]) => {
    const e = classifyGraphFailure(f);
    return [e.errorClass, e.code, e.countsAsAttempt, !!e.accountProblem];
  };
  const base = { mutation: true, platform: "Facebook" as const };
  it.each([
    [{ status: 400, error: { code: 190, message: "Error validating access token" } }, ["permanent", "token_rejected", true, true]],
    [{ status: 400, error: { code: 9, error_subcode: 2207042, message: "limit" } }, ["retryable", "publish_limit", false, false]],
    [{ status: 400, error: { code: 4, message: "Application request limit reached" } }, ["retryable", "rate_limited", true, false]],
    [{ status: 400, error: { code: 32, message: "Page request limit" } }, ["retryable", "rate_limited", true, false]],
    [{ status: 400, error: { code: 9007, message: "Media ID is not available" } }, ["retryable", "not_ready", false, false]],
    [{ status: 403, error: { code: 200, message: "Permissions error" } }, ["permanent", "no_rights", true, true]],
    [{ status: 400, error: { code: 10, message: "Application does not have permission" } }, ["permanent", "no_rights", true, true]],
    [{ status: 400, error: { code: 368, message: "temporarily blocked" } }, ["permanent", "blocked", true, false]],
    [{ status: 400, error: { code: 506, message: "Duplicate status message" } }, ["permanent", "duplicate", true, false]],
    [{ status: 400, error: { code: 9004, error_subcode: 2207052, message: "Media download has failed" } }, ["retryable", "media_unreachable", true, false]],
    [{ status: 400, error: { code: 36003, error_subcode: 2207009, message: "aspect ratio" } }, ["permanent", "media_refused", true, false]],
    [{ status: 500, error: { code: 1, message: "An unknown error occurred", is_transient: true } }, ["retryable", "meta_error", true, false]],
    [{ status: 400, error: { code: 100, message: "Invalid parameter" } }, ["permanent", "content_refused", true, false]],
    [{ status: 502, error: null }, ["ambiguous", "unreadable_answer", true, false]],
    [{ network: "ECONNREFUSED" }, ["retryable", "network_unreachable", true, false]],
    [{ network: "TIMEOUT" }, ["ambiguous", "no_response", true, false]],
  ])("%j", (f, expected) => {
    expect(cls({ ...base, ...f })).toEqual(expected);
  });

  it("reads are retried after a timeout instead of going to a person", () => {
    expect(cls({ network: "TIMEOUT", mutation: false, platform: "Instagram" })).toEqual(["retryable", "no_response", true, false]);
    expect(cls({ status: 502, error: null, mutation: false, platform: "Instagram" })[0]).toBe("retryable");
  });

  it("waits as long as Meta's usage headers say", () => {
    const h = new Headers({ "x-business-use-case-usage": JSON.stringify({ "111": [{ type: "pages", call_count: 100, estimated_time_to_regain_access: 7 }] }) });
    expect(regainAccessMs(h)).toBe(7 * 60_000);
    expect(regainAccessMs(new Headers({ "x-app-usage": "not json" }))).toBeNull();
    const e = classifyGraphFailure({ status: 400, error: { code: 80001, message: "too many calls" }, headers: h, mutation: true, platform: "Facebook" });
    expect(e.retryAfterMs).toBe(7 * 60_000);
  });

  it("never puts a token in an error message", () => {
    const e = classifyGraphFailure({ status: 400, error: { code: 100, message: `Bad token access_token=${TOKEN}` }, mutation: true, platform: "Facebook" });
    expect(e.message).not.toContain(TOKEN);
  });
});

describe("graphCall", () => {
  it("sends the token with appsecret_proof, in the body for POST", async () => {
    const g = fakeGraph(() => ok({ id: "1" }));
    await graphCall({ cfg: CFG, method: "POST", path: "111/feed", token: TOKEN, params: { message: "hi" }, timeoutMs: 1000, fetch: g.ctx.fetch, platform: "Facebook" });
    const c = g.calls[0]!;
    expect(c.params).toMatchObject({ message: "hi", access_token: TOKEN, appsecret_proof: appSecretProof(TOKEN, CFG.appSecret!) });
    expect(c.host).toBe("graph.test");
  });

  it("an error body with status 200 is still an error", async () => {
    const g = fakeGraph(() => ({ status: 200, json: { error: { code: 190, message: "expired" } } }));
    await expect(graphCall({ cfg: CFG, method: "GET", path: "me", token: TOKEN, timeoutMs: 1000, fetch: g.ctx.fetch, platform: "Facebook" })).rejects.toMatchObject({ code: "token_rejected" });
  });
});

describe("Meta sign-in", () => {
  it("asks for every permission once, with state", () => {
    const u = new URL(metaAuthUrl(CFG, "http://localhost:3000/api/oauth/meta/callback", "st4te"));
    expect(u.origin + u.pathname).toBe("http://www.test/v25.0/dialog/oauth");
    expect(u.searchParams.get("scope")!.split(",")).toEqual([...META_SCOPES]);
    expect(u.searchParams.get("state")).toBe("st4te");
    expect(u.searchParams.get("client_id")).toBe(CFG.appId);
  });

  it("lists Pages, their Instagram accounts, and which can't be added", async () => {
    const g = fakeGraph((c) => {
      if (c.path !== "me/accounts") return undefined;
      if (!c.params.after)
        return ok({
          data: [
            { id: "111", name: "Kulhad Café", username: "kulhad", access_token: "PT1", tasks: ["CREATE_CONTENT", "ANALYZE"], instagram_business_account: { id: "1784", username: "kulhad.cafe" } },
            { id: "222", name: "Fan page", access_token: "PT2", tasks: ["ANALYZE"] },
          ],
          paging: { cursors: { after: "c1" }, next: "http://graph.test/next" },
        });
      return ok({ data: [{ id: "333", name: "Old page", tasks: ["MANAGE"] }] });
    });
    const r = await listMetaTargets(CFG, g.ctx.fetch, "USERTOKEN");
    expect(r.targets.map((t) => [t.platform, t.externalId, t.handle, t.pageId, !!t.problem])).toEqual([
      ["facebook", "111", "@kulhad", "111", false],
      ["instagram", "1784", "@kulhad.cafe", "111", false],
      ["facebook", "222", null, "222", true],
      ["facebook", "333", null, "333", true],
    ]);
    expect(r.pageTokens).toEqual({ "111": "PT1", "222": "PT2" });
    expect(r.targets[2]!.problem).toMatch(/can’t create posts/);
  });
});

describe("Facebook adapter", () => {
  const fb = account("facebook", "111");
  const run = async (p: FacebookPayload, g: ReturnType<typeof fakeGraph>, progress = memoryProgress()) => facebookAdapter.publish(p, fb, { pageAccessToken: TOKEN }, "key", g.ctx, progress);

  it("text, and a link post", async () => {
    const g = fakeGraph((c) => (c.path === "111/feed" ? ok({ id: "111_9" }) : undefined));
    const t = facebookAdapter.transform(pkg(), fb, opts());
    expect(t.kind).toBe("text");
    expect(await run(t, g)).toMatchObject({ externalId: "111_9", url: "https://www.facebook.com/111_9" });
    const l = facebookAdapter.transform(pkg([], { seo: { canonicalUrl: "https://kulhad.example/menu" } }), fb, opts());
    if (l.kind === "link") {
      await run(l, g);
      expect(g.calls[1]!.params.link).toBe("https://kulhad.example/menu");
    }
  });

  it("a photo goes up as the file, with its alt text", async () => {
    const g = fakeGraph((c) => (c.path === "111/photos" ? ok({ id: "p1", post_id: "111_10" }) : undefined));
    const t = facebookAdapter.transform(pkg([photo(1)]), fb, opts({ as1: asset("as1", "facebook.image") }));
    expect(t.kind).toBe("photo");
    const r = await run(t, g);
    expect(r).toMatchObject({ externalId: "111_10", extra: { photoId: "p1" } });
    const c = g.calls[0]!;
    expect(c.params).toMatchObject({ message: "Chai is back.", alt_text_custom: "Cup 1" });
    expect(c.files.source).toMatchObject({ name: "image-1.jpg" });
  });

  it("an album: unpublished photos, then one post; a retry reuses what was uploaded", async () => {
    let feedFails = true;
    const g = fakeGraph((c, n) => {
      if (c.path === "111/photos") return ok({ id: `up${n}` });
      if (c.path === "111/feed") return feedFails ? gErr(2, "Service temporarily unavailable", { is_transient: true }, 503) : ok({ id: "111_11" });
      return undefined;
    });
    const t = facebookAdapter.transform(pkg([photo(1), photo(2, { decorative: true, altText: "" })]), fb, opts({ as1: asset("as1", "facebook.image"), as2: asset("as2", "facebook.image") }));
    expect(t.kind).toBe("album");
    const progress = memoryProgress();
    await expect(run(t, g, progress)).rejects.toMatchObject({ errorClass: "retryable" });
    expect(g.posts("111/photos").map((c) => [c.params.published, c.params.alt_text_custom])).toEqual([
      ["false", "Cup 1"],
      ["false", undefined],
    ]);
    feedFails = false;
    const r = await run(t, g, progress);
    expect(g.posts("111/photos")).toHaveLength(2); // nothing uploaded twice
    expect(r).toMatchObject({ externalId: "111_11", extra: { photoIds: ["up1", "up2"] } });
    const feed = g.posts("111/feed").at(-1)!;
    expect(JSON.parse(feed.params["attached_media[0]"]!)).toEqual({ media_fbid: "up1" });
    expect(JSON.parse(feed.params["attached_media[1]"]!)).toEqual({ media_fbid: "up2" });
  });

  it("a video goes to the video host", async () => {
    const g = fakeGraph((c) => (c.path === "111/videos" ? ok({ id: "v1" }) : undefined));
    const t = facebookAdapter.transform(pkg([clip(1)]), fb, opts({ as1: asset("as1", "facebook.video", "video") }));
    expect(t.kind).toBe("video");
    const r = await run(t, g);
    expect(g.calls[0]!.host).toBe("video.test");
    expect(g.calls[0]!.params).toMatchObject({ description: "Chai is back." });
    expect(r.url).toBe("https://www.facebook.com/111/videos/v1");
  });

  it("a dead Page token is an account problem", async () => {
    const g = fakeGraph(() => gErr(190, "Error validating access token: The session has been invalidated"));
    const err = await run(facebookAdapter.transform(pkg(), fb, opts()), g).catch((e) => e as PublishError);
    expect(err).toMatchObject({ errorClass: "permanent", code: "token_rejected" });
    expect((err as PublishError).accountProblem).toMatch(/Reconnect/);
  });

  it("checks the token: valid, permissions, when access ends", async () => {
    const at = Math.floor(Date.UTC(2027, 1, 1) / 1000);
    const g = fakeGraph((c) => {
      if (c.path === "debug_token") return ok({ data: { is_valid: true, scopes: ["pages_manage_posts", "pages_read_engagement"], expires_at: 0, data_access_expires_at: at } });
      if (c.path === "111") return ok({ id: "111", name: "Kulhad Café" });
      return undefined;
    });
    const h = await facebookAdapter.verify!(fb, { pageAccessToken: TOKEN }, g.ctx);
    expect(h).toMatchObject({ ok: true, expiresAt: new Date(at * 1000) });
    expect(g.calls[0]!.params.access_token).toBe(`${CFG.appId}|${CFG.appSecret}`);
    const missing = fakeGraph((c) => (c.path === "debug_token" ? ok({ data: { is_valid: true, scopes: ["pages_show_list"] } }) : undefined));
    expect(await facebookAdapter.verify!(fb, { pageAccessToken: TOKEN }, missing.ctx)).toMatchObject({ ok: false, reason: expect.stringMatching(/pages_manage_posts/) });
  });

  it("without the app configured it fails clearly", async () => {
    const g = fakeGraph(() => undefined);
    await expect(facebookAdapter.publish(facebookAdapter.transform(pkg(), fb, opts()), fb, { pageAccessToken: TOKEN }, "k", { ...g.ctx, meta: undefined }, memoryProgress())).rejects.toMatchObject({
      code: "not_configured",
    });
  });
});

describe("Instagram adapter", () => {
  const ig = account("instagram", "1784");
  const tokens = { pageAccessToken: TOKEN, pageId: "111" };
  const run = (p: InstagramPayload, g: ReturnType<typeof fakeGraph>, progress = memoryProgress()) => instagramAdapter.publish(p, ig, tokens, "key", g.ctx, progress);

  /** A Graph API with containers that move IN_PROGRESS → FINISHED after `ready` status checks. */
  function igGraph(o: { ready?: number; publish?: (n: number) => Answer; quota?: number; comment?: Answer } = {}) {
    const containers = new Map<string, { status: string; checks: number; params: Record<string, string> }>();
    let next = 1;
    const g = fakeGraph((c, n) => {
      if (c.method === "GET" && c.path === "1784/content_publishing_limit") return ok({ data: [{ quota_usage: o.quota ?? 3, config: { quota_total: 100 } }] });
      if (c.method === "POST" && c.path === "1784/media") {
        const id = `c${next++}`;
        containers.set(id, { status: "IN_PROGRESS", checks: 0, params: c.params });
        return ok({ id });
      }
      if (c.method === "POST" && c.path === "1784/media_publish") {
        const a = o.publish?.(n) ?? ok({ id: "M1" });
        const k = containers.get(c.params.creation_id!);
        if (k && !(a instanceof Error) && (!a.status || a.status < 400 || a.status === 502)) k.status = "PUBLISHED";
        return a;
      }
      if (c.method === "GET" && containers.has(c.path)) {
        const k = containers.get(c.path)!;
        if (k.status === "IN_PROGRESS" && ++k.checks >= (o.ready ?? 1)) k.status = "FINISHED";
        return ok({ id: c.path, status_code: k.status });
      }
      if (c.method === "GET" && c.path === "M1") return ok({ id: "M1", permalink: "https://www.instagram.com/p/ABC/" });
      if (c.method === "GET" && c.path === "1784/media") return ok({ data: [{ id: "M1", caption: "Chai is back.", timestamp: new Date().toISOString() }] });
      if (c.method === "POST" && c.path === "M1/comments") return o.comment ?? ok({ id: "C1" });
      return undefined;
    });
    return { ...g, containers };
  }

  it("a feed photo: container with alt text and tags, wait, publish, link", async () => {
    const g = igGraph({ ready: 2 });
    const p = pkg([photo(1)], { platformOverrides: { instagram: { userTags: [{ username: "chai.lover", x: 0.5, y: 0.5 }], locationId: "777" } } });
    const t = instagramAdapter.transform(p, ig, opts(assetsFor(p, "instagram")));
    expect(t.kind).toBe("feed");
    const r = await run(t, g);
    expect(r).toMatchObject({ externalId: "M1", url: "https://www.instagram.com/p/ABC/" });
    expect(g.containers.get("c1")!.params).toMatchObject({
      image_url: "https://media.example/m/as1/instagram.image?sig=x",
      caption: "Chai is back.",
      alt_text: "Cup 1",
      location_id: "777",
      user_tags: JSON.stringify([{ username: "chai.lover", x: 0.5, y: 0.5 }]),
    });
    expect(g.posts("1784/media_publish").map((c) => c.params.creation_id)).toEqual(["c1"]);
  });

  it("a carousel: one container per item, then the carousel", async () => {
    const g = igGraph();
    const t = instagramAdapter.transform(pkg([photo(1), photo(2)]), ig, opts(assetsFor(pkg([photo(1), photo(2)]), "instagram")));
    expect(t.kind).toBe("carousel");
    await run(t, g);
    const made = g.posts("1784/media").map((c) => c.params);
    expect(made.slice(0, 2).map((p) => [p.is_carousel_item, p.alt_text])).toEqual([
      ["true", "Cup 1"],
      ["true", "Cup 2"],
    ]);
    expect(made[2]).toMatchObject({ media_type: "CAROUSEL", children: "c1,c2", caption: "Chai is back." });
  });

  it("a Reel has no alt text; a Story has no caption", async () => {
    const g = igGraph();
    const reel = instagramAdapter.transform(pkg([clip(1)], { platformOverrides: { instagram: { shareToFeed: true, thumbOffsetMs: 1500 } } }), ig, opts(assetsFor(pkg([clip(1)], { platformOverrides: { instagram: { shareToFeed: true, thumbOffsetMs: 1500 } } }), "instagram")));
    expect(reel.kind).toBe("reel");
    await run(reel, g);
    expect(g.containers.get("c1")!.params).toMatchObject({ media_type: "REELS", share_to_feed: "true", thumb_offset: "1500" });
    expect(g.containers.get("c1")!.params.alt_text).toBeUndefined();
    const story = instagramAdapter.transform(pkg([photo(1)], { platformOverrides: { instagram: { format: "story" } } }), ig, opts(assetsFor(pkg([photo(1)], { platformOverrides: { instagram: { format: "story" } } }), "instagram")));
    expect(story).toMatchObject({ kind: "story", caption: "", firstComment: null });
    const g2 = igGraph();
    await run(story, g2);
    expect(g2.containers.get("c1")!.params).toMatchObject({ media_type: "STORIES" });
    expect(g2.containers.get("c1")!.params.caption).toBeUndefined();
  });

  it("a video still processing hands the worker back, and the retry uses the same container", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const g = igGraph({ ready: 100 });
    g.ctx.sleep = async (ms) => void vi.setSystemTime(Date.now() + ms);
    const t = instagramAdapter.transform(pkg([clip(1)]), ig, opts(assetsFor(pkg([clip(1)]), "instagram")));
    const progress = memoryProgress();
    const err = (await run(t, g, progress).catch((e) => e)) as PublishError;
    expect([err.errorClass, err.code, err.countsAsAttempt]).toEqual(["retryable", "platform_processing", false]);
    expect(progress.state.containerId).toBe("c1");
    g.containers.get("c1")!.status = "FINISHED";
    await run(t, g, progress);
    expect(g.posts("1784/media")).toHaveLength(1);
    expect(g.posts("1784/media_publish")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("a lost media_publish answer: the container says it went out, so it isn't posted again", async () => {
    // The post goes out, then the connection drops before the answer arrives.
    const g: ReturnType<typeof igGraph> = igGraph({
      publish: () => {
        g.containers.get("c1")!.status = "PUBLISHED";
        return new Error("socket hang up");
      },
    });
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    const progress = memoryProgress();
    const r = await run(t, g, progress);
    expect(r).toMatchObject({ externalId: "M1", url: "https://www.instagram.com/p/ABC/" });
    expect(g.posts("1784/media_publish")).toHaveLength(1);
    expect(progress.state.mediaId).toBe("M1");
  });

  it("a lost media_publish answer when it didn't go out: retried, and the next attempt publishes once", async () => {
    let first = true;
    const g = igGraph({
      publish: () => {
        if (first) {
          first = false;
          return { status: 502, json: "<html>" }; // unreadable; container stays FINISHED
        }
        return ok({ id: "M1" });
      },
    });
    // Keep the container unpublished on the first (failed) call.
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    const progress = memoryProgress();
    const origFetch = g.ctx.fetch;
    g.ctx.fetch = (async (u: string | URL, init?: RequestInit) => {
      const res = await origFetch(u, init);
      if (String(u).includes("media_publish") && res.status === 502) g.containers.get("c1")!.status = "FINISHED";
      return res;
    }) as typeof fetch;
    const err = (await run(t, g, progress).catch((e) => e)) as PublishError;
    expect([err.errorClass, err.code]).toEqual(["retryable", "publish_unconfirmed"]);
    const r = await run(t, g, progress);
    expect(r.externalId).toBe("M1");
    expect(g.posts("1784/media")).toHaveLength(1);
    expect(g.posts("1784/media_publish")).toHaveLength(2);
  });

  it("a retry after it went out finishes without publishing again", async () => {
    const g = igGraph();
    g.containers.set("c9", { status: "PUBLISHED", checks: 0, params: {} });
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    const r = await run(t, g, memoryProgress({ containerId: "c9", containerAt: Date.now() - 60_000 }));
    expect(r).toMatchObject({ externalId: "M1" });
    expect(g.posts("1784/media_publish")).toHaveLength(0);
    expect(g.posts("1784/media")).toHaveLength(0);
  });

  it("an expired container is made again; a failed one is a media error", async () => {
    const g = igGraph();
    g.containers.set("c9", { status: "EXPIRED", checks: 0, params: {} });
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    await run(t, g, memoryProgress({ containerId: "c9" }));
    expect(g.posts("1784/media")).toHaveLength(1);
    g.containers.set("c8", { status: "ERROR", checks: 0, params: {} });
    await expect(run(t, g, memoryProgress({ containerId: "c8" }))).rejects.toMatchObject({ errorClass: "permanent", code: "media_refused" });
  });

  it("waits for the daily limit instead of failing", async () => {
    const g = igGraph({ quota: 100 });
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    await expect(run(t, g)).rejects.toMatchObject({ errorClass: "retryable", code: "publish_limit", countsAsAttempt: false });
    expect(g.posts("1784/media")).toHaveLength(0);
  });

  it("hashtags in the first comment; if that fails, the post still counts, with a note", async () => {
    const p = pkg([photo(1)], { taxonomy: { hashtags: ["chai", "monsoon"] }, platformOverrides: { instagram: { hashtagPlacement: "first_comment" } } });
    const t = instagramAdapter.transform(p, ig, opts(assetsFor(p, "instagram")));
    expect(t.caption).toBe("Chai is back.");
    expect(t.firstComment).toBe("#chai #monsoon");
    const g = igGraph();
    await run(t, g);
    expect(g.posts("M1/comments")[0]!.params.message).toBe("#chai #monsoon");
    const bad = igGraph({ comment: gErr(100, "Comments are turned off") });
    const r = await run(t, bad);
    expect(r.externalId).toBe("M1");
    expect(r.notes?.[0]).toMatch(/first comment/);
  });

  it("no public address: a clear permanent error, nothing sent", async () => {
    const g = igGraph();
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    await expect(instagramAdapter.publish(t, ig, tokens, "k", { ...g.ctx, publicMediaUrl: async () => null }, memoryProgress())).rejects.toMatchObject({ code: "no_public_url" });
    expect(g.posts("1784/media")).toHaveLength(0);
  });

  it("Instagram couldn't download the file: retried", async () => {
    const g = fakeGraph((c) => {
      if (c.path === "1784/content_publishing_limit") return ok({ data: [] });
      if (c.path === "1784/media") return gErr(9004, "Media download has failed.", { error_subcode: 2207052 });
      return undefined;
    });
    const t = instagramAdapter.transform(pkg([photo(1)]), ig, opts(assetsFor(pkg([photo(1)]), "instagram")));
    await expect(run(t, g)).rejects.toMatchObject({ errorClass: "retryable", code: "media_unreachable" });
  });
});
