import { describe, expect, it } from "vitest";
import { requiredVariants } from "@posthub/core";
import { PublishError, memoryProgress, type AdapterAccount, type AdapterContext, type LinkedInConfig, type PublishAsset } from "./adapter";
import { linkedinAdapter, type LinkedInPayload } from "./linkedin/adapter";
import { classifyLinkedInFailure, trustedUploadHost } from "./linkedin/api";
import { LINKEDIN_MEMBER_SCOPES, LINKEDIN_PAGE_SCOPES, exchangeLinkedInCode, linkedinAuthUrl, listLinkedInTargets, type LinkedInTokens } from "./linkedin/oauth";

const KiB = 1024;
const CFG: LinkedInConfig = {
  authBase: "http://www.li.test",
  tokenBase: "http://www.li.test",
  apiBase: "http://api.li.test",
  version: "202611",
  clientId: "77abcdefghij12",
  clientSecret: "WPL_AP1.secret.0000",
  pages: true,
};
const TOKENS: LinkedInTokens = { accessToken: "AQV-access", accessTokenExpiresAt: new Date(Date.now() + 50 * 86400_000).toISOString(), scopes: [...LINKEDIN_PAGE_SCOPES], memberId: "abc123" };

type Answer = { status?: number; json?: unknown; headers?: Record<string, string> } | Error | "drop" | "timeout";
type Call = { method: string; url: URL; path: string; headers: Record<string, string>; body: unknown; bytes: number };

/** A stand-in for LinkedIn's REST API and upload hosts. Records every call. */
function fakeLinkedIn(opts: { route?: (c: Call, n: number) => Answer | undefined; uploadHost?: string; videoStatus?: string[]; imageStatus?: string[] } = {}) {
  const calls: Call[] = [];
  const uploadHost = opts.uploadHost ?? "https://www.linkedin.com";
  let nImg = 0;
  const videoStatus = [...(opts.videoStatus ?? ["AVAILABLE"])];
  const imageStatus = [...(opts.imageStatus ?? ["AVAILABLE"])];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const raw = init?.body;
    let body: unknown = raw;
    let bytes = 0;
    if (raw instanceof Blob) {
      bytes = raw.size;
      body = null;
    } else if (typeof raw === "string") body = raw.startsWith("{") ? JSON.parse(raw) : raw;
    else if (raw instanceof URLSearchParams) body = Object.fromEntries(raw.entries());
    const c: Call = { method: init?.method ?? "GET", url: u, path: u.pathname, headers, body, bytes };
    calls.push(c);
    const n = calls.filter((x) => x.method === c.method && x.path === c.path).length;
    const respond = (a: Answer | undefined): Response => {
      if (a === "drop") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
      if (a === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      if (a instanceof Error) throw a;
      const answer = a ?? { status: 404, json: { status: 404, message: `no route ${c.method} ${c.path}` } };
      return new Response(answer.json === undefined ? null : JSON.stringify(answer.json), { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } });
    };
    const custom = opts.route?.(c, n);
    if (custom) return respond(custom);
    const q = u.searchParams;
    if (c.method === "POST" && c.path === "/rest/images" && q.get("action") === "initializeUpload") {
      nImg++;
      return respond({ json: { value: { uploadUrl: `${uploadHost}/dms-uploads/img${nImg}`, uploadUrlExpiresAt: Date.now() + 3600_000, image: `urn:li:image:I${nImg}` } } });
    }
    if (c.method === "PUT" && c.path.startsWith("/dms-uploads/")) return respond({ status: 201, headers: { etag: `etag-${c.path.split("/").pop()}` } });
    if (c.method === "GET" && c.path.startsWith("/rest/images")) {
      const status = imageStatus.length > 1 ? imageStatus.shift()! : imageStatus[0]!;
      const ids = q.get("ids");
      if (ids) {
        const urns = /^List\((.*)\)$/.exec(ids)![1]!.split(",").map(decodeURIComponent);
        return respond({ json: { results: Object.fromEntries(urns.map((x) => [x, { id: x, status }])) } });
      }
      return respond({ json: { id: decodeURIComponent(c.path.split("/").pop()!), status } });
    }
    if (c.method === "POST" && c.path === "/rest/videos" && q.get("action") === "initializeUpload") {
      const size = (c.body as { initializeUploadRequest: { fileSizeBytes: number } }).initializeUploadRequest.fileSizeBytes;
      const part = 256 * KiB;
      const instr = [];
      for (let first = 0, i = 0; first < size; first += part, i++) instr.push({ uploadUrl: `${uploadHost}/dms-uploads/vid-part${i}`, firstByte: first, lastByte: Math.min(size, first + part) - 1 });
      return respond({ json: { value: { video: "urn:li:video:V1", uploadToken: "tok", uploadInstructions: instr, uploadUrlsExpireAt: Date.now() + 86400_000 } } });
    }
    if (c.method === "POST" && c.path === "/rest/videos" && q.get("action") === "finalizeUpload") return respond({ status: 200 });
    if (c.method === "GET" && c.path.startsWith("/rest/videos/")) {
      const status = videoStatus.length > 1 ? videoStatus.shift()! : videoStatus[0]!;
      return respond({ json: { id: "urn:li:video:V1", status } });
    }
    if (c.method === "POST" && c.path === "/rest/posts") return respond({ status: 201, headers: { "x-restli-id": "urn:li:share:7001" } });
    return respond(undefined);
  }) as typeof fetch;
  const ctx: AdapterContext = {
    fetch: fetchFn,
    readMedia: async (k) => Buffer.alloc(k.includes("video") ? 600 * KiB : 2 * KiB, 1),
    linkedin: CFG,
    sleep: async () => {},
  };
  const of = (method: string, path: string) => calls.filter((c) => c.method === method && c.path.startsWith(path));
  return { ctx, calls, of };
}

const person: AdapterAccount = { id: "a1", platform: "linkedin", externalId: "abc123", displayName: "Asha Rao", handle: null, defaultLanguage: null, defaultHashtags: [], defaultSignature: "", platformMeta: { kind: "person", memberId: "abc123" } };
const page: AdapterAccount = { ...person, id: "a2", externalId: "5515715", displayName: "Kulhad Café", platformMeta: { kind: "organization", memberId: "abc123" } };

const img = (n: number, alt = `Photo ${n}`) => ({ id: `${n}0000000-0000-4000-8000-000000000000`, assetId: `img${n}`, type: "image", mimeType: "image/jpeg", width: 1200, height: 800, altText: alt, decorative: false, order: n });
const vid = { id: "90000000-0000-4000-8000-000000000000", assetId: "vid", type: "video", mimeType: "video/mp4", width: 1920, height: 1080, durationSec: 40, order: 0 };
const pkg = (extra: { media?: unknown[]; text?: string; link?: string; body?: string } = {}) => ({
  core: { language: "en", ...(extra.link ? { canonicalUrl: extra.link } : {}) },
  text: { title: "Monsoon menu", body: extra.body ?? "Chai is back (finally)." },
  media: extra.media ?? [],
  platformOverrides: extra.text ? { linkedin: { text: extra.text } } : {},
  localizations: {},
});
function assetsFor(p: unknown): Record<string, PublishAsset> {
  const out: Record<string, PublishAsset> = {};
  for (const { assetId, variant } of requiredVariants(p, ["linkedin"])) {
    const isVideo = variant.includes("video");
    const a = (out[assetId] ??= { id: assetId, kind: isVideo ? "video" : "image", status: "ready", mimeType: isVideo ? "video/mp4" : "image/jpeg", sizeBytes: 1000, variants: [] });
    a.variants.push({ key: variant, status: "ready", storageKey: `k/${assetId}-${isVideo ? "video" : "img"}`, mimeType: isVideo ? "video/mp4" : "image/jpeg", width: 1200, height: 800, error: null });
  }
  return out;
}
const opts = (p: unknown) => ({ language: "en", altPolicy: "warn" as const, assets: assetsFor(p) });
const payloadOf = (p: unknown, a = person) => linkedinAdapter.transform(p, a, opts(p)) as LinkedInPayload;

describe("LinkedIn error classification", () => {
  const cls = (f: Parameters<typeof classifyLinkedInFailure>[0]) => {
    const e = classifyLinkedInFailure(f);
    return [e.errorClass, e.code, e.countsAsAttempt, !!e.accountProblem];
  };
  it.each([
    [{ status: 401, error: { message: "Invalid access token" }, mutation: true }, ["permanent", "token_rejected", true, true]],
    [{ status: 403, error: { code: "ACCESS_DENIED", message: "Not enough permissions" }, mutation: true }, ["permanent", "no_rights", true, true]],
    [{ status: 429, error: { message: "Too many requests" }, mutation: true }, ["retryable", "rate_limited", false, false]],
    [{ status: 422, error: { message: "Content is a duplicate of urn:li:share:7000" }, mutation: true }, ["permanent", "duplicate", true, false]],
    [{ status: 422, error: { message: "FIELD_LENGTH_TOO_LONG" }, mutation: true }, ["permanent", "content_refused", true, false]],
    [{ status: 409, error: { message: "Conflict" }, mutation: true }, ["retryable", "conflict", true, false]],
    [{ status: 500, error: null, mutation: true }, ["ambiguous", "http_500", true, false]],
    [{ status: 503, error: null, mutation: false }, ["retryable", "linkedin_error", true, false]],
    [{ network: "ECONNREFUSED", mutation: true }, ["retryable", "network_unreachable", true, false]],
    [{ network: "TIMEOUT", mutation: true }, ["ambiguous", "no_response", true, false]],
    [{ network: "TIMEOUT", mutation: false }, ["retryable", "no_response", true, false]],
  ])("%j → %j", (f, want) => expect(cls(f as never)).toEqual(want));

  it("names the post a duplicate is of, and honours Retry-After", () => {
    expect(classifyLinkedInFailure({ status: 422, error: { message: "Content is a duplicate of urn:li:share:7000" }, mutation: true }).message).toContain("https://www.linkedin.com/feed/update/urn:li:share:7000/");
    expect(classifyLinkedInFailure({ status: 429, mutation: false, retryAfterSec: 120 }).retryAfterMs).toBe(120_000);
  });

  it("sends the token only to LinkedIn's own upload hosts", () => {
    expect(trustedUploadHost(CFG, "https://www.linkedin.com/dms-uploads/x")).toBe(true);
    expect(trustedUploadHost(CFG, "https://api.linkedin.com/mediaUpload/x")).toBe(true);
    expect(trustedUploadHost(CFG, "http://api.li.test/dms-uploads/x")).toBe(true); // the configured API (test double)
    expect(trustedUploadHost(CFG, "https://linkedin.com.evil.test/x")).toBe(false);
    expect(trustedUploadHost(CFG, "http://www.linkedin.com/x")).toBe(false);
  });
});

describe("LinkedIn sign-in", () => {
  it("asks for profile scopes, or Page scopes when the app has Page access", () => {
    const member = new URL(linkedinAuthUrl({ ...CFG, pages: false }, "https://app.test/api/oauth/linkedin/callback", "st"));
    expect(member.pathname).toBe("/oauth/v2/authorization");
    expect(member.searchParams.get("scope")).toBe(LINKEDIN_MEMBER_SCOPES.join(" "));
    expect(member.searchParams.get("state")).toBe("st");
    expect(new URL(linkedinAuthUrl(CFG, "https://x/cb", "s")).searchParams.get("scope")).toContain("w_organization_social");
  });

  it("swaps the code for tokens, keeping a refresh token when LinkedIn gives one", async () => {
    const now = new Date("2026-12-04T10:00:00Z");
    const { ctx, of } = fakeLinkedIn({
      route: (c) => (c.path === "/oauth/v2/accessToken" ? { json: { access_token: "AQV", expires_in: 5184000, refresh_token: "AQX", refresh_token_expires_in: 31536000, scope: "w_member_social,r_basicprofile" } } : undefined),
    });
    const t = await exchangeLinkedInCode(CFG, ctx.fetch, "code1", "https://x/cb", now);
    expect(t).toMatchObject({ accessToken: "AQV", refreshToken: "AQX", scopes: ["w_member_social", "r_basicprofile"] });
    expect(t.accessTokenExpiresAt).toBe("2027-02-02T10:00:00.000Z");
    expect(of("POST", "/oauth/v2/accessToken")[0]!.body).toMatchObject({ grant_type: "authorization_code", code: "code1", client_secret: CFG.clientSecret });
  });

  it("refuses a sign-in that can't post", async () => {
    const { ctx } = fakeLinkedIn({ route: (c) => (c.path === "/oauth/v2/accessToken" ? { json: { access_token: "AQV", expires_in: 100, scope: "openid profile" } } : undefined) });
    await expect(exchangeLinkedInCode(CFG, ctx.fetch, "c", "https://x/cb")).rejects.toThrow(/permission to post/);
  });

  it("lists the person and the Pages they can post to, with names", async () => {
    const { ctx, of } = fakeLinkedIn({
      route: (c) => {
        if (c.path === "/v2/me") return { json: { id: "abc123", localizedFirstName: "Asha", localizedLastName: "Rao", vanityName: "asharao" } };
        if (c.path === "/rest/organizationAcls")
          return {
            json: {
              elements: [
                { organization: "urn:li:organization:5515715", role: "ADMINISTRATOR", state: "APPROVED" },
                { organizationTarget: "urn:li:organization:777", role: "CONTENT_ADMINISTRATOR", state: "APPROVED" },
                { organization: "urn:li:organization:888", role: "ANALYST", state: "APPROVED" },
              ],
            },
          };
        if (c.path === "/rest/organizationsLookup") return { json: { results: { "5515715": { localizedName: "Kulhad Café", vanityName: "kulhad" }, "777": { localizedName: "Kulhad Events" } } } };
        return undefined;
      },
    });
    const r = await listLinkedInTargets(CFG, ctx.fetch, "AQV", [...LINKEDIN_PAGE_SCOPES]);
    expect(r.member.name).toBe("Asha Rao");
    expect(r.targets.map((t) => [t.kind, t.externalId, t.name, t.problem === null])).toEqual([
      ["person", "abc123", "Asha Rao", true],
      ["organization", "5515715", "Kulhad Café", true],
      ["organization", "777", "Kulhad Events", true],
      ["organization", "888", "Company Page 888", false],
    ]);
    expect(r.targets[1]!.handle).toBe("linkedin.com/company/kulhad");
    expect(of("GET", "/rest/organizationAcls")[0]!.headers["linkedin-version"]).toBe("202611");
    expect(of("GET", "/rest/organizationsLookup")[0]!.url.search).toContain("ids=List(5515715,777,888)");
  });

  it("uses OpenID userinfo for a self-serve app, and says how Pages arrive", async () => {
    const { ctx } = fakeLinkedIn({ route: (c) => (c.path === "/v2/userinfo" ? { json: { sub: "Xy12", name: "Asha Rao", picture: "https://media.licdn.com/a.jpg" } } : undefined) });
    const r = await listLinkedInTargets({ ...CFG, pages: false }, ctx.fetch, "AQV", [...LINKEDIN_MEMBER_SCOPES]);
    expect(r.targets).toHaveLength(1);
    expect(r.targets[0]).toMatchObject({ kind: "person", externalId: "Xy12", avatarUrl: "https://media.licdn.com/a.jpg" });
    expect(r.pagesNote).toContain("Community Management API");
  });
});

describe("LinkedIn transform", () => {
  it("posts as the person or the Page, with the text escaped for LinkedIn", () => {
    const p = payloadOf(pkg());
    expect(p).toMatchObject({ author: "urn:li:person:abc123", kind: "text", commentary: "Chai is back \\(finally\\)." });
    expect(payloadOf(pkg(), page).author).toBe("urn:li:organization:5515715");
  });
  it("picks link, image, multi-image or video, leaving images out next to a video", () => {
    expect(payloadOf(pkg({ link: "https://kulhad.in/menu" })).link).toEqual({ url: "https://kulhad.in/menu", fallbackTitle: "Monsoon menu" });
    expect(payloadOf(pkg({ media: [img(1)] })).kind).toBe("image");
    const multi = payloadOf(pkg({ media: [img(1), img(2, "")] }));
    expect(multi.kind).toBe("multi_image");
    expect(multi.images.map((i) => i.altText)).toEqual(["Photo 1", ""]);
    const v = payloadOf(pkg({ media: [img(1), vid] }));
    expect(v.kind).toBe("video");
    expect(v.images).toEqual([]);
    expect(v.video?.title).toBe("Monsoon menu");
  });
  it("refuses a post with nothing in it", () => {
    expect(() => payloadOf(pkg({ body: "" }))).toThrow(/nothing to post/);
  });
});

describe("LinkedIn publish", () => {
  it("posts text with LinkedIn's headers and returns the post's address", async () => {
    const { ctx, of } = fakeLinkedIn();
    const r = await linkedinAdapter.publish(payloadOf(pkg()), person, TOKENS, "idem", ctx, memoryProgress());
    expect(r).toEqual({ externalId: "urn:li:share:7001", url: "https://www.linkedin.com/feed/update/urn:li:share:7001/" });
    const post = of("POST", "/rest/posts")[0]!;
    expect(post.headers).toMatchObject({ authorization: "Bearer AQV-access", "linkedin-version": "202611", "x-restli-protocol-version": "2.0.0" });
    expect(post.body).toEqual({
      author: "urn:li:person:abc123",
      commentary: "Chai is back \\(finally\\).",
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    });
  });

  it("uploads several images, waits until LinkedIn has them, and posts them with alt text", async () => {
    const { ctx, of } = fakeLinkedIn({ imageStatus: ["PROCESSING", "AVAILABLE"] });
    const p = payloadOf(pkg({ media: [img(1), img(2)] }), page);
    await linkedinAdapter.publish(p, page, TOKENS, "idem", ctx, memoryProgress());
    expect(of("POST", "/rest/images").map((c) => c.body)).toEqual([
      { initializeUploadRequest: { owner: "urn:li:organization:5515715" } },
      { initializeUploadRequest: { owner: "urn:li:organization:5515715" } },
    ]);
    expect(of("PUT", "/dms-uploads/").map((c) => [c.bytes, c.headers.authorization])).toEqual([
      [2 * KiB, "Bearer AQV-access"],
      [2 * KiB, "Bearer AQV-access"],
    ]);
    expect(of("GET", "/rest/images")).toHaveLength(2); // one batch read per check
    expect((of("POST", "/rest/posts")[0]!.body as { content: unknown }).content).toEqual({
      multiImage: { images: [{ id: "urn:li:image:I1", altText: "Photo 1" }, { id: "urn:li:image:I2", altText: "Photo 2" }] },
    });
  });

  it("keeps uploaded images across a retry, and never sends the token to other hosts", async () => {
    let dropped = false;
    const { ctx, of } = fakeLinkedIn({
      uploadHost: "https://uploads.example.net",
      route: (c) => {
        if (c.method === "PUT" && c.path.endsWith("img2") && !dropped) {
          dropped = true;
          return "drop";
        }
        return undefined;
      },
    });
    const p = payloadOf(pkg({ media: [img(1), img(2)] }));
    const progress = memoryProgress();
    const err = await linkedinAdapter.publish(p, person, TOKENS, "idem", ctx, progress).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect((err as PublishError).errorClass).toBe("retryable");
    expect(progress.state.images).toEqual({ 0: "urn:li:image:I1" });
    await linkedinAdapter.publish(p, person, TOKENS, "idem", ctx, progress);
    expect(of("POST", "/rest/images")).toHaveLength(3); // image 2 again, image 1 not
    expect(of("PUT", "/dms-uploads/").every((c) => c.headers.authorization === undefined)).toBe(true);
  });

  it("stops when LinkedIn can't process an image", async () => {
    const { ctx } = fakeLinkedIn({ imageStatus: ["PROCESSING_FAILED"] });
    const err = (await linkedinAdapter.publish(payloadOf(pkg({ media: [img(1)] })), person, TOKENS, "k", ctx, memoryProgress()).catch((e: unknown) => e)) as PublishError;
    expect([err.errorClass, err.code]).toEqual(["permanent", "media_failed"]);
  });

  it("uploads a video in LinkedIn's parts, finalizes with their ETags in order, and waits for processing", async () => {
    const { ctx, of } = fakeLinkedIn({ videoStatus: ["PROCESSING", "AVAILABLE"] });
    const r = await linkedinAdapter.publish(payloadOf(pkg({ media: [vid] })), person, TOKENS, "k", ctx, memoryProgress());
    expect(r.externalId).toBe("urn:li:share:7001");
    expect((of("POST", "/rest/videos")[0]!.body as { initializeUploadRequest: unknown }).initializeUploadRequest).toEqual({ owner: "urn:li:person:abc123", fileSizeBytes: 600 * KiB, uploadCaptions: false, uploadThumbnail: false });
    expect(of("PUT", "/dms-uploads/").map((c) => c.bytes)).toEqual([256 * KiB, 256 * KiB, 88 * KiB]);
    expect(of("POST", "/rest/videos")[1]!.body).toEqual({ finalizeUploadRequest: { video: "urn:li:video:V1", uploadToken: "tok", uploadedPartIds: ["etag-vid-part0", "etag-vid-part1", "etag-vid-part2"] } });
    expect((of("POST", "/rest/posts")[0]!.body as { content: unknown }).content).toEqual({ media: { id: "urn:li:video:V1", title: "Monsoon menu" } });
  });

  it("hands the worker back during a long video upload and carries on from the next part", async () => {
    const { ctx, of } = fakeLinkedIn();
    ctx.linkedin = { ...CFG, uploadSliceMs: -1 };
    const p = payloadOf(pkg({ media: [vid] }));
    const progress = memoryProgress();
    const e1 = (await linkedinAdapter.publish(p, person, TOKENS, "k", ctx, progress).catch((e: unknown) => e)) as PublishError;
    expect([e1.code, e1.countsAsAttempt]).toEqual(["upload_continuing", false]);
    expect(of("PUT", "/dms-uploads/")).toHaveLength(1);
    ctx.linkedin = CFG;
    await linkedinAdapter.publish(p, person, TOKENS, "k", ctx, progress);
    expect(of("PUT", "/dms-uploads/").map((c) => c.path)).toEqual(["/dms-uploads/vid-part0", "/dms-uploads/vid-part1", "/dms-uploads/vid-part2"]);
    expect(of("POST", "/rest/videos").filter((c) => c.url.searchParams.get("action") === "initializeUpload")).toHaveLength(1);
  });

  it("waits on a slow video without using an attempt", async () => {
    const { ctx } = fakeLinkedIn({ videoStatus: ["PROCESSING"] });
    const e = (await linkedinAdapter.publish(payloadOf(pkg({ media: [vid] })), person, TOKENS, "k", ctx, memoryProgress()).catch((x: unknown) => x)) as PublishError;
    expect([e.errorClass, e.code, e.countsAsAttempt]).toEqual(["retryable", "platform_processing", false]);
  });

  it("builds the link card from the page, with its image uploaded as the thumbnail", async () => {
    const { ctx, of } = fakeLinkedIn();
    ctx.linkPreview = async () => ({ title: "Monsoon menu | Kulhad", description: "Ginger chai and pakoras.", image: "https://kulhad.in/og.jpg" });
    ctx.fetchImage = async () => ({ bytes: Buffer.alloc(3 * KiB, 2), mimeType: "image/jpeg" });
    const r = await linkedinAdapter.publish(payloadOf(pkg({ link: "https://kulhad.in/menu" })), person, TOKENS, "k", ctx, memoryProgress());
    expect(r.notes).toBeUndefined();
    expect((of("POST", "/rest/posts")[0]!.body as { content: unknown }).content).toEqual({
      article: { source: "https://kulhad.in/menu", title: "Monsoon menu | Kulhad", description: "Ginger chai and pakoras.", thumbnail: "urn:li:image:I1" },
    });
  });

  it("still posts the link when the page can't be read, and says so", async () => {
    const { ctx, of } = fakeLinkedIn();
    ctx.linkPreview = async () => {
      throw new Error("The page answered 500.");
    };
    const r = await linkedinAdapter.publish(payloadOf(pkg({ link: "https://kulhad.in/menu" })), person, TOKENS, "k", ctx, memoryProgress());
    expect(r.notes?.[0]).toContain("post’s title");
    expect((of("POST", "/rest/posts")[0]!.body as { content: unknown }).content).toEqual({ article: { source: "https://kulhad.in/menu", title: "Monsoon menu" } });
  });

  it("asks a person to check when the post call gets no answer, or no post id", async () => {
    const t = fakeLinkedIn({ route: (c) => (c.path === "/rest/posts" ? "timeout" : undefined) });
    const e1 = (await linkedinAdapter.publish(payloadOf(pkg()), person, TOKENS, "k", t.ctx, memoryProgress()).catch((x: unknown) => x)) as PublishError;
    expect(e1.errorClass).toBe("ambiguous");
    const n = fakeLinkedIn({ route: (c) => (c.path === "/rest/posts" ? { status: 201 } : undefined) });
    const e2 = (await linkedinAdapter.publish(payloadOf(pkg()), person, TOKENS, "k", n.ctx, memoryProgress()).catch((x: unknown) => x)) as PublishError;
    expect([e2.errorClass, e2.code]).toEqual(["ambiguous", "no_post_id"]);
  });
});

describe("LinkedIn health and renewal", () => {
  it("checks the person still signs in as themselves, and the Page role is still there", async () => {
    const ok = fakeLinkedIn({ route: (c) => (c.path === "/v2/me" ? { json: { id: "abc123" } } : c.path === "/rest/organizationAcls" ? { json: { elements: [{ organization: "urn:li:organization:5515715", role: "ADMINISTRATOR", state: "APPROVED" }] } } : undefined) });
    expect(await linkedinAdapter.verify(person, TOKENS, ok.ctx)).toMatchObject({ ok: true, expiresAt: new Date(TOKENS.accessTokenExpiresAt) });
    expect((await linkedinAdapter.verify(page, TOKENS, ok.ctx)).ok).toBe(true);
    const gone = fakeLinkedIn({ route: (c) => (c.path === "/rest/organizationAcls" ? { json: { elements: [{ organization: "urn:li:organization:5515715", role: "ANALYST", state: "APPROVED" }] } } : undefined) });
    expect(await linkedinAdapter.verify(page, TOKENS, gone.ctx)).toMatchObject({ ok: false });
    const dead = fakeLinkedIn({ route: () => ({ status: 401, json: { message: "Invalid access token" } }) });
    expect(await linkedinAdapter.verify(person, TOKENS, dead.ctx)).toMatchObject({ ok: false });
  });

  it("renews only approved apps' tokens, a week before they end", async () => {
    const { ctx, of } = fakeLinkedIn({ route: (c) => (c.path === "/oauth/v2/accessToken" ? { json: { access_token: "AQV-new", expires_in: 5184000, refresh_token: "AQX", refresh_token_expires_in: 100 * 86400 } } : undefined) });
    expect(await linkedinAdapter.refreshToken(person, TOKENS, ctx)).toBeNull(); // no refresh token
    const soon = { ...TOKENS, refreshToken: "AQX", refreshTokenExpiresAt: new Date(Date.now() + 200 * 86400_000).toISOString(), accessTokenExpiresAt: new Date(Date.now() + 3 * 86400_000).toISOString() };
    expect(await linkedinAdapter.refreshToken(person, { ...soon, accessTokenExpiresAt: TOKENS.accessTokenExpiresAt }, ctx)).toBeNull(); // not due
    const r = await linkedinAdapter.refreshToken(person, soon, ctx);
    expect(r?.tokens.accessToken).toBe("AQV-new");
    expect(of("POST", "/oauth/v2/accessToken")[0]!.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "AQX" });
  });
});
