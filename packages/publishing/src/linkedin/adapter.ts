/**
 * LinkedIn adapter (Posts API, versioned /rest endpoints), for a member's profile or a Company Page.
 *   text      POST /rest/posts   commentary
 *   link      the page's title, description and image (LinkedIn doesn't read them itself), the
 *             image uploaded as the card's thumbnail, then the post with content.article
 *   image(s)  POST /rest/images?action=initializeUpload, PUT the bytes, wait until AVAILABLE,
 *             then the post with content.media (one) or content.multiImage (2–20)
 *   video     POST /rest/videos?action=initializeUpload, PUT each part (LinkedIn says the byte
 *             ranges), finalizeUpload with the parts' ETags, wait until AVAILABLE, then the post
 * Every uploaded image or video part is saved on the job as it completes, so a retry carries on
 * instead of uploading again; long video uploads hand the worker back every few minutes. Uploads
 * create nothing anyone can see; only the last call does. LinkedIn takes no idempotency key, so
 * when that call may have gone through (no answer), a person checks.
 * Commentary is sent in LinkedIn's "little text" format (escapeLittleText).
 */
import { checkPost, escapeLittleText, getAt, linkedinPostUrl, renderPost, type Finding } from "@posthub/core";
import { PublishError, type AdapterAccount, type AdapterContext, type HealthResult, type LinkedInConfig, type PlatformAdapter, type ValidateOptions } from "../adapter";
import { renderOptions } from "../facebook/adapter";
import { defaultSleep, mediaBlob, readyMedia } from "../media-ready";
import { encUrn, liCall, liUpload, linkedinConfig } from "./api";
import { fetchLinkedInMember, linkedinPageRole, refreshLinkedInToken, type LinkedInTokens } from "./oauth";

export type LinkedInPayload = {
  author: string;
  kind: "text" | "link" | "image" | "multi_image" | "video";
  /** Already escaped for LinkedIn's little text format. */
  commentary: string;
  images: Array<{ storageKey: string; mimeType: string; altText: string }>;
  video: { storageKey: string; mimeType: string; title: string } | null;
  link: { url: string; fallbackTitle: string } | null;
};

type VideoState = {
  urn: string;
  uploadToken: string;
  parts: Array<{ url: string; first: number; last: number }>;
  etags: string[];
  size: number;
  finalized?: boolean;
  uploadedAt?: number;
};
type State = {
  images?: Record<string, string>;
  imagesReady?: boolean;
  video?: VideoState | null;
  card?: { title: string; description: string; thumbnail: string | null } | null;
  notes?: string[];
};

type AssetStatus = "PROCESSING" | "AVAILABLE" | "PROCESSING_FAILED" | "WAITING_UPLOAD";

const POST_TIMEOUT = 30_000;
const IMAGE_TIMEOUT = 120_000;
const PART_TIMEOUT = 120_000;
/** One attempt uploads video for at most this long, then hands the worker back and carries on. */
const UPLOAD_SLICE_MS = 8 * 60_000;
/** After this long still processing, the video is given up on. */
const PROCESSING_LIMIT_MS = 2 * 3600_000;
/** Renew access this long before it ends (approved apps only). */
const RENEW_BEFORE_MS = 7 * 24 * 3600_000;

export const linkedinAuthor = (account: Pick<AdapterAccount, "externalId" | "platformMeta">) =>
  account.platformMeta.kind === "organization" ? `urn:li:organization:${account.externalId}` : `urn:li:person:${account.externalId}`;

export const linkedinAdapter: PlatformAdapter<LinkedInPayload, LinkedInTokens> = {
  platform: "linkedin",

  getLimits: () => ({ minIntervalMs: 10_000, publishTimeoutMs: UPLOAD_SLICE_MS + 5 * 60_000 }),

  validate(pkg, account, opts): Finding[] {
    return checkPost(pkg, "linkedin", renderOptions(account, opts) as never).findings;
  },

  transform(pkg, account, opts): LinkedInPayload {
    const post = renderPost(pkg, "linkedin", renderOptions(account, opts) as never);
    // Images next to a video have no LinkedIn target: they're left out (the checks said so).
    const media = readyMedia({ ...post, media: post.media.filter((m) => m.target) }, opts.assets, "LinkedIn");
    const video = media.find((m) => m.type === "video") ?? null;
    const images = video ? [] : media.filter((m) => m.type === "image");
    if (images.length > 20) throw new PublishError("permanent", "media_too_many", `A LinkedIn post holds up to 20 images; this one has ${images.length}.`);
    const commentary = escapeLittleText(post.text.trim());
    const kind: LinkedInPayload["kind"] = video ? "video" : images.length > 1 ? "multi_image" : images.length === 1 ? "image" : post.link ? "link" : "text";
    if (kind === "text" && !commentary) throw new PublishError("permanent", "empty", "There’s nothing to post: no text and no media.");
    const title = String(getAt(pkg, `/localizations/${opts.language}/text/title`) || getAt(pkg, "/text/title") || "").trim();
    return {
      author: linkedinAuthor(account),
      kind,
      commentary,
      images: images.map((m) => ({ storageKey: m.storageKey, mimeType: m.mimeType, altText: m.decorative ? "" : m.altText.slice(0, 4086) })),
      video: video ? { storageKey: video.storageKey, mimeType: video.mimeType, title: title.slice(0, 200) } : null,
      link: kind === "link" && post.link ? { url: post.link, fallbackTitle: title || hostOf(post.link) } : null,
    };
  },

  async publish(payload, _account, tokens, _idempotencyKey, ctx, progress) {
    const cfg = linkedinConfig(ctx);
    const token = tokens.accessToken;
    const state = progress.state as State;
    const sleep = ctx.sleep ?? defaultSleep;
    const notes = [...(state.notes ?? [])];
    const note = async (n: string) => {
      if (notes.includes(n)) return;
      notes.push(n);
      await progress.save({ notes });
    };

    let content: Record<string, unknown> | undefined;

    if (payload.kind === "image" || payload.kind === "multi_image") {
      const urns = { ...(state.images ?? {}) };
      for (const [i, img] of payload.images.entries()) {
        if (urns[i]) continue;
        const blob = await mediaBlob(ctx, img.storageKey, img.mimeType);
        urns[i] = await uploadImage(cfg, ctx, token, payload.author, blob);
        await progress.save({ images: urns, imagesReady: false });
      }
      if (!state.imagesReady) {
        await waitForImages(cfg, ctx, token, payload.images.map((_, i) => urns[i]!), sleep, async (failed) => {
          // Forget the failed uploads, so the next attempt uploads them again.
          for (const i of failed) delete urns[i];
          await progress.save({ images: urns });
        });
        await progress.save({ imagesReady: true });
      }
      content =
        payload.kind === "image"
          ? { media: { id: urns[0], ...(payload.images[0]!.altText ? { altText: payload.images[0]!.altText } : {}) } }
          : { multiImage: { images: payload.images.map((img, i) => ({ id: urns[i], ...(img.altText ? { altText: img.altText } : {}) })) } };
    }

    if (payload.kind === "video") {
      const v = payload.video!;
      const urn = await uploadVideo(cfg, ctx, token, payload.author, v, state, progress, sleep);
      content = { media: { id: urn, ...(v.title ? { title: v.title } : {}) } };
    }

    if (payload.kind === "link") {
      const l = payload.link!;
      let card = state.card;
      if (!card) {
        card = await linkCard(cfg, ctx, token, payload.author, l, note);
        await progress.save({ card });
      }
      content = { article: { source: l.url, title: card.title, ...(card.description ? { description: card.description } : {}), ...(card.thumbnail ? { thumbnail: card.thumbnail } : {}) } };
    }

    // The only call anyone can see. No answer here means it may be up: a person checks.
    const r = await liCall<unknown>(cfg, ctx.fetch, token, {
      method: "POST",
      path: "/rest/posts",
      mutation: true,
      timeoutMs: POST_TIMEOUT,
      json: {
        author: payload.author,
        commentary: payload.commentary,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        ...(content ? { content } : {}),
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      },
    });
    const id = r.headers.get("x-restli-id") ?? r.headers.get("x-linkedin-id");
    if (!id) {
      throw new PublishError("ambiguous", "no_post_id", "LinkedIn accepted the post but didn’t say which one it is. Check the profile or Page, then tell us what happened.");
    }
    return { externalId: id, url: linkedinPostUrl(id), ...(notes.length ? { notes } : {}) };
  },

  async verify(account, tokens, ctx): Promise<HealthResult> {
    let cfg: LinkedInConfig;
    try {
      cfg = linkedinConfig(ctx);
    } catch (err) {
      return { ok: null, reason: (err as Error).message };
    }
    const expiresAt = accessEnds(tokens);
    try {
      if (account.platformMeta.kind === "organization") {
        const role = await linkedinPageRole(cfg, ctx.fetch, tokens.accessToken, account.externalId);
        if (!role) return { ok: false, reason: "You no longer have a role on this Page that can post (Super admin or Content admin). Ask a Page admin, then reconnect." };
      } else {
        const me = await fetchLinkedInMember(cfg, ctx.fetch, tokens.accessToken, tokens.scopes);
        if (me.id !== account.externalId) return { ok: false, reason: "This sign-in belongs to a different LinkedIn member. Reconnect with the right one." };
      }
      return { ok: true, scopes: tokens.scopes, expiresAt };
    } catch (err) {
      if (err instanceof PublishError) {
        if (err.accountProblem) return { ok: false, reason: err.accountProblem };
        return { ok: null, reason: err.message };
      }
      return { ok: null, reason: (err as Error).message };
    }
  },

  /** Approved apps renew the access token a week before its 60 days are up; others reconnect. */
  async refreshToken(_account, tokens, ctx) {
    if (!tokens.refreshToken) return null;
    if (new Date(tokens.accessTokenExpiresAt).getTime() - Date.now() > RENEW_BEFORE_MS) return null;
    if (tokens.refreshTokenExpiresAt && new Date(tokens.refreshTokenExpiresAt).getTime() <= Date.now()) return null;
    const fresh = await refreshLinkedInToken(linkedinConfig(ctx), ctx.fetch, tokens);
    return { tokens: fresh, expiresAt: accessEnds(fresh) };
  },
};

/** When the account stops working without the person: the refresh token's end, else the access token's. */
export function accessEnds(t: LinkedInTokens): Date | null {
  if (t.refreshToken) return t.refreshTokenExpiresAt ? new Date(t.refreshTokenExpiresAt) : null;
  return t.accessTokenExpiresAt ? new Date(t.accessTokenExpiresAt) : null;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

async function uploadImage(cfg: LinkedInConfig, ctx: AdapterContext, token: string, owner: string, blob: Blob): Promise<string> {
  const init = await liCall<{ value?: { uploadUrl?: string; image?: string } }>(cfg, ctx.fetch, token, {
    method: "POST",
    path: "/rest/images?action=initializeUpload",
    json: { initializeUploadRequest: { owner } },
  });
  const { uploadUrl, image } = init.body?.value ?? {};
  if (!uploadUrl || !image) throw new PublishError("retryable", "unreadable_answer", "LinkedIn didn’t give an upload address for the image. Trying again.");
  await liUpload(cfg, ctx.fetch, token, uploadUrl, blob, IMAGE_TIMEOUT);
  return image;
}

/** Status of uploaded images or a video, in one call. */
async function assetStatuses(cfg: LinkedInConfig, ctx: AdapterContext, token: string, kind: "images" | "videos", urns: string[]): Promise<Record<string, { status?: AssetStatus; processingFailureReason?: string }>> {
  if (urns.length === 1) {
    const r = await liCall<{ id?: string; status?: AssetStatus; processingFailureReason?: string }>(cfg, ctx.fetch, token, { method: "GET", path: `/rest/${kind}/${encUrn(urns[0]!)}` });
    return { [urns[0]!]: r.body ?? {} };
  }
  const r = await liCall<{ results?: Record<string, { status?: AssetStatus; processingFailureReason?: string }> }>(cfg, ctx.fetch, token, {
    method: "GET",
    path: `/rest/${kind}?ids=List(${urns.map(encUrn).join(",")})`,
  });
  return r.body?.results ?? {};
}

/** Images are usually ready in seconds: check a few times, then hand the worker back. */
async function waitForImages(cfg: LinkedInConfig, ctx: AdapterContext, token: string, urns: string[], sleep: (ms: number) => Promise<void>, forget: (failed: number[]) => Promise<void>) {
  for (let i = 0; i < 4; i++) {
    const st = await assetStatuses(cfg, ctx, token, "images", urns);
    const failed = urns.map((u, n) => (st[u]?.status === "PROCESSING_FAILED" || st[u]?.status === "WAITING_UPLOAD" ? n : -1)).filter((n) => n >= 0);
    if (failed.length) {
      await forget(failed);
      const lost = urns.some((u) => st[u]?.status === "WAITING_UPLOAD");
      if (lost) throw new PublishError("retryable", "upload_lost", "LinkedIn didn’t receive an image. Uploading it again.", { retryAfterMs: 5_000 });
      throw new PublishError("permanent", "media_failed", `LinkedIn couldn’t process image ${failed.map((n) => n + 1).join(", ")}. Try a different file.`);
    }
    if (urns.every((u) => st[u]?.status === "AVAILABLE")) return;
    await sleep(2_000 * (i + 1));
  }
  throw new PublishError("retryable", "platform_processing", "LinkedIn is still processing the images. Checking again shortly.", { retryAfterMs: 30_000, countsAsAttempt: false });
}

async function uploadVideo(
  cfg: LinkedInConfig,
  ctx: AdapterContext,
  token: string,
  owner: string,
  v: NonNullable<LinkedInPayload["video"]>,
  state: State,
  progress: { save(patch: Record<string, unknown>): Promise<void> },
  sleep: (ms: number) => Promise<void>,
): Promise<string> {
  const blob = await mediaBlob(ctx, v.storageKey, v.mimeType);
  let vs = state.video ?? null;
  if (vs && vs.size !== blob.size) vs = null; // the file changed since: start again
  if (!vs) {
    const init = await liCall<{ value?: { video?: string; uploadToken?: string; uploadInstructions?: Array<{ uploadUrl?: string; firstByte?: number; lastByte?: number }> } }>(cfg, ctx.fetch, token, {
      method: "POST",
      path: "/rest/videos?action=initializeUpload",
      json: { initializeUploadRequest: { owner, fileSizeBytes: blob.size, uploadCaptions: false, uploadThumbnail: false } },
    });
    const val = init.body?.value;
    const parts = (val?.uploadInstructions ?? []).map((p) => ({ url: String(p.uploadUrl ?? ""), first: Number(p.firstByte), last: Number(p.lastByte) }));
    if (!val?.video || !parts.length || parts.some((p) => !p.url || !Number.isFinite(p.first) || !Number.isFinite(p.last) || p.last < p.first || p.last >= blob.size)) {
      throw new PublishError("retryable", "unreadable_answer", "LinkedIn didn’t give usable upload instructions for the video. Trying again.");
    }
    vs = { urn: val.video, uploadToken: val.uploadToken ?? "", parts, etags: [], size: blob.size };
    await progress.save({ video: vs });
  }

  // Parts, in order, each saved as it lands.
  const started = Date.now();
  const slice = cfg.uploadSliceMs ?? UPLOAD_SLICE_MS;
  const from = vs.etags.length;
  for (let i = from; i < vs.parts.length; i++) {
    // Each attempt sends at least one part, so the upload always moves forward.
    if (i > from && Date.now() - started > slice) {
      throw new PublishError("retryable", "upload_continuing", `Uploaded ${Math.round((i / vs.parts.length) * 100)}% of the video so far. Carrying on.`, { retryAfterMs: 1_000, countsAsAttempt: false });
    }
    const p = vs.parts[i]!;
    const etag = await liUpload(cfg, ctx.fetch, token, p.url, blob.slice(p.first, p.last + 1), PART_TIMEOUT);
    if (!etag) throw new PublishError("retryable", "no_etag", "LinkedIn didn’t confirm a part of the video. Sending it again.");
    vs.etags.push(etag);
    await progress.save({ video: vs });
  }

  if (!vs.finalized) {
    try {
      await liCall(cfg, ctx.fetch, token, {
        method: "POST",
        path: "/rest/videos?action=finalizeUpload",
        json: { finalizeUploadRequest: { video: vs.urn, uploadToken: vs.uploadToken, uploadedPartIds: vs.etags } },
      });
    } catch (err) {
      // LinkedIn refused the parts (an upload address expired, a part got lost): start the upload again.
      if (err instanceof PublishError && err.errorClass === "permanent" && !err.accountProblem) {
        await progress.save({ video: null });
        throw new PublishError("retryable", "upload_restart", `LinkedIn didn’t accept the uploaded video (${err.message}). Uploading it again.`, { retryAfterMs: 5_000 });
      }
      throw err;
    }
    vs.finalized = true;
    vs.uploadedAt = Date.now();
    await progress.save({ video: vs });
  }

  // Processing: a few quick checks, then hand the worker back without using an attempt.
  for (let i = 0; i < 3; i++) {
    const st = (await assetStatuses(cfg, ctx, token, "videos", [vs.urn]))[vs.urn] ?? {};
    if (st.status === "AVAILABLE") return vs.urn;
    if (st.status === "PROCESSING_FAILED") {
      await progress.save({ video: null });
      throw new PublishError("permanent", "processing_failed", `LinkedIn couldn’t process the video${st.processingFailureReason ? ` (${st.processingFailureReason})` : ""}. Check the file and try again.`);
    }
    if (Date.now() - (vs.uploadedAt ?? Date.now()) > PROCESSING_LIMIT_MS) {
      await progress.save({ video: null });
      throw new PublishError("permanent", "processing_timeout", "LinkedIn hadn’t finished processing the video after 2 hours. Try again later or with a smaller file.");
    }
    if (i < 2) await sleep(5_000 * (i + 1));
  }
  throw new PublishError("retryable", "platform_processing", "LinkedIn is processing the video. Checking again shortly.", { retryAfterMs: 60_000, countsAsAttempt: false });
}

/** The link card LinkedIn shows: the page's own title, description and image, read now. */
async function linkCard(cfg: LinkedInConfig, ctx: AdapterContext, token: string, owner: string, l: NonNullable<LinkedInPayload["link"]>, note: (n: string) => Promise<void>) {
  let title = l.fallbackTitle;
  let description = "";
  let thumbnail: string | null = null;
  let image: string | null = null;
  try {
    if (!ctx.linkPreview) throw new Error("no link reader");
    const p = await ctx.linkPreview(l.url);
    title = p.title || title;
    description = p.description;
    image = p.image;
  } catch {
    await note("LinkedIn’s link card uses the post’s title: the page’s own title couldn’t be read.");
  }
  if (image) {
    try {
      if (!ctx.fetchImage) throw new Error("no image reader");
      const img = await ctx.fetchImage(image);
      const urn = await uploadImage(cfg, ctx, token, owner, new Blob([new Uint8Array(img.bytes)], { type: img.mimeType }));
      await waitForImages(cfg, ctx, token, [urn], ctx.sleep ?? defaultSleep, async () => undefined);
      thumbnail = urn;
    } catch (err) {
      if (err instanceof PublishError && (err.accountProblem || err.errorClass === "ambiguous")) throw err;
      await note("LinkedIn’s link card has no picture: the page’s image couldn’t be used.");
    }
  }
  return { title: title.slice(0, 400), description: description.slice(0, 4000), thumbnail };
}
