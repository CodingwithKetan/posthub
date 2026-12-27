/**
 * Facebook Pages adapter (Graph API).
 *   text / link   POST /{page}/feed           message (+ link)
 *   photo         POST /{page}/photos         the file, message, alt_text_custom
 *   album         POST /{page}/photos ×N      unpublished (published=false), then
 *                 POST /{page}/feed           message + attached_media[i]={"media_fbid":…}
 *   video         POST video host /{page}/videos   the file, description
 * Uploads come from storage as multipart, so Facebook needs no public link. Photos already
 * uploaded for an album are kept on the job, so a retry only uploads what's missing.
 * Facebook takes no idempotency key; a send that may have gone through goes to a person.
 */
import { checkPost, renderPost, type Finding } from "@posthub/core";
import { PublishError, type AdapterAccount, type AdapterContext, type HealthResult, type MetaConfig, type PlatformAdapter, type PublishAsset, type ValidateOptions } from "../adapter";
import { readyMedia, mediaBlob, type ReadyItem } from "../media-ready";
import { graphCall } from "../meta/graph";
import { debugMetaToken } from "../meta/oauth";

export type FacebookTokens = { pageAccessToken: string };

export type FacebookPayload = {
  pageId: string;
  kind: "text" | "link" | "photo" | "album" | "video";
  message: string;
  link: string | null;
  photos: Array<Pick<ReadyItem, "storageKey" | "mimeType" | "fileName" | "altText" | "decorative">>;
  video: Pick<ReadyItem, "storageKey" | "mimeType" | "fileName"> | null;
  title: string;
};

const TEXT_TIMEOUT = 30_000;
const PHOTO_TIMEOUT = 120_000;
const VIDEO_TIMEOUT = 15 * 60_000;
/** Facebook's simple (non-resumable) video upload takes files up to 1 GB. */
const VIDEO_MAX_BYTES = 1024 ** 3;
/** Unpublished photos are deleted by Facebook after about a day; re-upload older ones. */
const UNPUBLISHED_TTL_MS = 20 * 3600_000;

const REQUIRED_SCOPES = ["pages_manage_posts", "pages_read_engagement"];

export function metaConfig(ctx: AdapterContext): MetaConfig {
  if (!ctx.meta) throw new PublishError("permanent", "not_configured", "Facebook isn’t set up on this server (META_APP_ID / META_APP_SECRET).");
  return ctx.meta;
}

export const facebookPostUrl = (postId: string) => `https://www.facebook.com/${postId}`;

export const renderOptions = (account: AdapterAccount, opts: ValidateOptions) => ({
  language: opts.language,
  altPolicy: opts.altPolicy,
  account: { signature: account.defaultSignature, hashtags: account.defaultHashtags },
  utm: account.utm ?? null,
  shortLink: account.shortLink ?? null,
  assets: Object.fromEntries(
    Object.entries(opts.assets).map(([id, a]: [string, PublishAsset | undefined]) => [id, a ? { sizeBytes: a.sizeBytes, ...(a.video ? { video: { ...a.video, durationSec: a.video.durationSec } } : {}) } : undefined]),
  ),
});

export const facebookAdapter: PlatformAdapter<FacebookPayload, FacebookTokens> = {
  platform: "facebook",

  getLimits: () => ({ minIntervalMs: 5_000, publishTimeoutMs: VIDEO_TIMEOUT }),

  validate(pkg, account, opts): Finding[] {
    return checkPost(pkg, "facebook", renderOptions(account, opts) as never).findings;
  },

  transform(pkg, account, opts): FacebookPayload {
    const post = renderPost(pkg, "facebook", renderOptions(account, opts) as never);
    const media = readyMedia(post, opts.assets, "Facebook");
    const message = post.text.trim();
    const video = media.find((m) => m.type === "video") ?? null;
    const photos = media.filter((m) => m.type === "image");
    let kind: FacebookPayload["kind"];
    if (video) kind = "video";
    else if (photos.length > 1) kind = "album";
    else if (photos.length === 1) kind = "photo";
    else if (post.link) kind = "link";
    else kind = "text";
    if (kind === "text" && !message) throw new PublishError("permanent", "empty", "There’s nothing to post: no text and no media.");
    return {
      pageId: account.externalId,
      kind,
      message,
      link: kind === "link" ? post.link : null,
      photos: kind === "video" ? [] : photos.map((p) => ({ storageKey: p.storageKey, mimeType: p.mimeType, fileName: p.fileName, altText: p.altText, decorative: p.decorative })),
      video: video ? { storageKey: video.storageKey, mimeType: video.mimeType, fileName: video.fileName } : null,
      title: post.title,
    };
  },

  async publish(payload, _account, tokens, _idempotencyKey, ctx, progress) {
    const cfg = metaConfig(ctx);
    const token = tokens.pageAccessToken;
    const g = <T>(path: string, o: { params?: Record<string, string | number | boolean | undefined>; form?: FormData; video?: boolean; timeoutMs: number; mutation?: boolean }) =>
      graphCall<T>({ cfg, method: "POST", path, token, fetch: ctx.fetch, platform: "Facebook", ...o });
    const altFor = (p: FacebookPayload["photos"][number]) => (p.decorative || !p.altText ? undefined : p.altText);

    if (payload.kind === "text" || payload.kind === "link") {
      const r = await g<{ id: string }>(`${payload.pageId}/feed`, { params: { message: payload.message, link: payload.link ?? undefined }, timeoutMs: TEXT_TIMEOUT });
      return { externalId: r.id, url: facebookPostUrl(r.id) };
    }

    if (payload.kind === "photo") {
      const p = payload.photos[0]!;
      const form = new FormData();
      form.set("source", await mediaBlob(ctx, p.storageKey, p.mimeType), p.fileName);
      if (payload.message) form.set("message", payload.message);
      const alt = altFor(p);
      if (alt) form.set("alt_text_custom", alt);
      const r = await g<{ id: string; post_id?: string }>(`${payload.pageId}/photos`, { form, timeoutMs: PHOTO_TIMEOUT });
      const id = r.post_id ?? r.id;
      return { externalId: id, url: facebookPostUrl(id), extra: { photoId: r.id } };
    }

    if (payload.kind === "album") {
      // Step 1: each photo, unpublished. Nothing is visible yet, so a timeout here just retries.
      const saved = (progress.state.albumPhotos ?? {}) as Record<string, { id: string; at: number }>;
      const ids: string[] = [];
      for (const [i, p] of payload.photos.entries()) {
        const have = saved[String(i)];
        if (have && Date.now() - have.at < UNPUBLISHED_TTL_MS) {
          ids.push(have.id);
          continue;
        }
        const form = new FormData();
        form.set("source", await mediaBlob(ctx, p.storageKey, p.mimeType), p.fileName);
        form.set("published", "false");
        const alt = altFor(p);
        if (alt) form.set("alt_text_custom", alt);
        const r = await g<{ id: string }>(`${payload.pageId}/photos`, { form, timeoutMs: PHOTO_TIMEOUT, mutation: false });
        saved[String(i)] = { id: r.id, at: Date.now() };
        await progress.save({ albumPhotos: saved });
        ids.push(r.id);
      }
      // Step 2: the post itself.
      const params: Record<string, string> = {};
      if (payload.message) params.message = payload.message;
      ids.forEach((id, i) => (params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
      const r = await g<{ id: string }>(`${payload.pageId}/feed`, { params, timeoutMs: TEXT_TIMEOUT });
      return { externalId: r.id, url: facebookPostUrl(r.id), extra: { photoIds: ids } };
    }

    // Video
    const v = payload.video!;
    const blob = await mediaBlob(ctx, v.storageKey, v.mimeType);
    if (blob.size > VIDEO_MAX_BYTES) {
      throw new PublishError("permanent", "video_too_large", "The Facebook copy of this video is over 1 GB. Uploads that large aren’t supported yet; trim the video or lower its quality.");
    }
    const form = new FormData();
    form.set("source", blob, v.fileName);
    if (payload.message) form.set("description", payload.message);
    if (payload.title) form.set("title", payload.title.slice(0, 255));
    const r = await g<{ id: string }>(`${payload.pageId}/videos`, { form, video: true, timeoutMs: VIDEO_TIMEOUT });
    // kind: Analytics reads a video's numbers from its video insights, not the post's.
    return { externalId: r.id, url: `https://www.facebook.com/${payload.pageId}/videos/${r.id}`, extra: { kind: "video" } };
  },

  async verify(account, tokens, ctx): Promise<HealthResult> {
    let cfg: MetaConfig;
    try {
      cfg = metaConfig(ctx);
    } catch (err) {
      return { ok: null, reason: (err as Error).message };
    }
    return verifyPageAccess(cfg, ctx, tokens.pageAccessToken, account.platformMeta.pageId ? String(account.platformMeta.pageId) : account.externalId, "Facebook", REQUIRED_SCOPES, async () => {
      await graphCall({ cfg, method: "GET", path: account.externalId, token: tokens.pageAccessToken, params: { fields: "id,name" }, timeoutMs: TEXT_TIMEOUT, fetch: ctx.fetch, platform: "Facebook", mutation: false });
    });
  },

  // Page tokens don't expire on their own; when Meta's data access ends, the person signs in again.
  refreshToken: async () => null,
};

/**
 * Shared by Facebook and Instagram: is the Page token valid, with the permissions we need, and
 * until when? Then `probe` reads the account itself. Meta unreachable → "couldn't check".
 */
export async function verifyPageAccess(
  cfg: MetaConfig,
  ctx: AdapterContext,
  token: string,
  _pageId: string,
  platform: "Facebook" | "Instagram",
  required: string[],
  probe: () => Promise<void>,
): Promise<HealthResult> {
  try {
    let expiresAt: Date | null | undefined;
    let scopes: string[] | undefined;
    if (cfg.appId && cfg.appSecret) {
      const info = await debugMetaToken(cfg, ctx.fetch, token);
      if (!info.is_valid) return { ok: false, reason: `${platform} no longer accepts PostHub’s access to this account. Reconnect it.` };
      scopes = info.scopes ?? [];
      const missing = required.filter((s) => !scopes!.includes(s));
      if (missing.length) return { ok: false, reason: `PostHub is missing ${missing.join(", ")} on ${platform}. Reconnect and allow everything it asks for.` };
      const ends = [info.expires_at, info.data_access_expires_at].filter((x): x is number => !!x && x > 0);
      expiresAt = ends.length ? new Date(Math.min(...ends) * 1000) : null;
    }
    await probe();
    return { ok: true, ...(scopes ? { scopes } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}) };
  } catch (err) {
    if (err instanceof PublishError) {
      if (err.accountProblem) return { ok: false, reason: err.accountProblem };
      return { ok: null, reason: err.message };
    }
    // Missing app settings while checking (debugMetaToken throws AppError): can't check.
    return { ok: null, reason: (err as Error).message };
  }
}
