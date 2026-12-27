/**
 * Instagram adapter (Instagram API with Facebook Login, via the linked Page's token).
 *
 * Publishing is a container flow, and every step is saved on the job so a retry resumes:
 *   1. create a container (carousel: one per item, then the carousel itself). Instagram
 *      downloads each file from PostHub's signed public link.
 *   2. wait until the container is FINISHED. Photos take seconds and are polled in place; a
 *      video still processing frees the worker and comes back (not counted as an attempt).
 *   3. POST media_publish. This is the only step that posts.
 *   4. optionally, the hashtags as the first comment.
 * Why this can't double-post: a container that has been published reports PUBLISHED. Before
 * publishing again, and whenever a media_publish answer is lost, we ask the container. PUBLISHED
 * means "it's out" (finish without posting again); FINISHED means "it wasn't" (safe to retry).
 */
import { checkPost, getAt, renderPost, type Finding } from "@posthub/core";
import { PublishError, type AdapterContext, type HealthResult, type JobProgress, type MetaConfig, type PlatformAdapter, type PublishResult } from "../adapter";
import { metaConfig, renderOptions, verifyPageAccess } from "../facebook/adapter";
import { defaultSleep, readyMedia } from "../media-ready";
import { graphCall } from "../meta/graph";

export type InstagramTokens = { pageAccessToken: string; pageId?: string };

type Tag = { username: string; x: number; y: number };
export type InstagramPayload = {
  igUserId: string;
  kind: "feed" | "carousel" | "reel" | "story";
  caption: string;
  firstComment: string | null;
  items: Array<{ type: "image" | "video"; assetId: string; variant: string; altText: string | null; userTags: Tag[] }>;
  locationId: string | null;
  collaborators: string[];
  shareToFeed: boolean | null;
  thumbOffsetMs: number | null;
};

type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "PUBLISHED" | "ERROR" | "EXPIRED";

const CALL_TIMEOUT = 60_000;
/** Polling a container in place before handing the worker back. */
const INLINE_WAIT_MS = { image: 30_000, video: 45_000 };
/** A video still processing after this long is given up on. */
const PROCESSING_LIMIT_MS = 30 * 60_000;
const REQUIRED_SCOPES = ["instagram_basic", "instagram_content_publish"];

export const instagramAdapter: PlatformAdapter<InstagramPayload, InstagramTokens> = {
  platform: "instagram",

  // Instagram processes each post server-side; keep posts to one account a little apart.
  getLimits: () => ({ minIntervalMs: 10_000, publishTimeoutMs: 3 * 60_000 }),

  validate(pkg, account, opts): Finding[] {
    return checkPost(pkg, "instagram", renderOptions(account, opts) as never).findings;
  },

  transform(pkg, account, opts): InstagramPayload {
    const post = renderPost(pkg, "instagram", renderOptions(account, opts) as never);
    const media = readyMedia(post, opts.assets, "Instagram");
    if (!media.length) throw new PublishError("permanent", "media_required", "Instagram needs at least one photo or video.");
    const kind = post.format as InstagramPayload["kind"];
    const ov = (f: string) => getAt(pkg, `/platformOverrides/instagram/${f}`);
    const tags = (Array.isArray(ov("userTags")) ? ov("userTags") : []) as Array<Tag & { mediaId?: string }>;
    const collaborators = (Array.isArray(ov("collaborators")) ? ov("collaborators") : []) as string[];
    const items = (kind === "story" ? media.slice(0, 1) : media).map((m, i) => ({
      type: m.type,
      assetId: m.assetId,
      variant: m.variant,
      // Alt text: photos in the feed and in carousels; not Reels or Stories (renderPost decides).
      altText: m.type === "image" && m.alt === "field" && !m.decorative && m.altText ? m.altText : null,
      userTags: kind === "story" ? [] : tags.filter((t) => (t.mediaId ? t.mediaId === m.mediaId : i === 0)).map(({ username, x, y }) => ({ username, x, y })),
    }));
    return {
      igUserId: account.externalId,
      kind,
      caption: kind === "story" ? "" : post.text.trim(),
      firstComment: kind === "story" ? null : (post.firstComment?.trim() ?? null) || null,
      items,
      locationId: kind === "story" ? null : ((ov("locationId") as string | undefined) ?? null),
      collaborators: kind === "story" ? [] : collaborators,
      shareToFeed: kind === "reel" ? ((ov("shareToFeed") as boolean | undefined) ?? null) : null,
      thumbOffsetMs: kind === "reel" ? ((ov("thumbOffsetMs") as number | undefined) ?? null) : null,
    };
  },

  async publish(payload, _account, tokens, _idempotencyKey, ctx, progress) {
    const cfg = metaConfig(ctx);
    const api = instagramApi(cfg, ctx, tokens.pageAccessToken);
    const sleep = ctx.sleep ?? defaultSleep;
    const state = progress.state as { containerId?: string | null; containerAt?: number; children?: Record<string, string>; mediaId?: string; commentId?: string };

    // Already published on an earlier attempt (the answer arrived, then something else failed).
    if (state.mediaId) return finish(api, payload, progress, state.mediaId, []);

    // Over the account's daily limit for app posts? Wait for it instead of failing.
    const quota = await api.quota(payload.igUserId).catch(() => null);
    if (quota && quota.used >= quota.total) {
      throw new PublishError("retryable", "publish_limit", `This Instagram account has used its ${quota.total} posts a day through apps. It goes out when the limit frees up.`, {
        retryAfterMs: 60 * 60_000,
        countsAsAttempt: false,
      });
    }

    // 1. The container: reuse the saved one unless it failed or expired.
    let containerId = state.containerId ?? null;
    if (containerId) {
      const s = await api.status(containerId);
      if (s.code === "PUBLISHED") return finish(api, payload, progress, await api.findPublished(payload, state.containerAt ?? 0), [], true);
      if (s.code === "ERROR" || s.code === "EXPIRED") {
        await progress.save({ containerId: null, children: {} });
        if (s.code === "ERROR") throw refused(s.detail);
        containerId = null;
      }
    }
    if (!containerId) containerId = await createContainer(api, payload, progress, ctx);

    // 2. Wait until it's ready.
    await waitFinished(api, containerId, payload.items.some((i) => i.type === "video") ? "video" : "image", state.containerAt ?? Date.now(), sleep, progress);

    // 3. Publish. If the answer is lost, the container says whether it happened.
    let mediaId: string;
    try {
      mediaId = (await api.post<{ id: string }>(`${payload.igUserId}/media_publish`, { creation_id: containerId })).id;
    } catch (err) {
      if (!(err instanceof PublishError) || err.errorClass !== "ambiguous") throw err;
      const s = await api.status(containerId).catch(() => null);
      if (s?.code === "PUBLISHED") return finish(api, payload, progress, await api.findPublished(payload, state.containerAt ?? 0), [], true);
      if (s && (s.code === "FINISHED" || s.code === "IN_PROGRESS")) {
        throw new PublishError("retryable", "publish_unconfirmed", "Instagram didn’t answer, but the post hasn’t gone out (Instagram says so). Trying again.");
      }
      throw err;
    }
    await progress.save({ mediaId });
    return finish(api, payload, progress, mediaId, []);
  },

  async verify(account, tokens, ctx): Promise<HealthResult> {
    let cfg: MetaConfig;
    try {
      cfg = metaConfig(ctx);
    } catch (err) {
      return { ok: null, reason: (err as Error).message };
    }
    return verifyPageAccess(cfg, ctx, tokens.pageAccessToken, String(account.platformMeta.pageId ?? ""), "Instagram", REQUIRED_SCOPES, async () => {
      await instagramApi(cfg, ctx, tokens.pageAccessToken).get(account.externalId, { fields: "id,username" });
    });
  },

  refreshToken: async () => null,
};

function refused(detail: string | null): PublishError {
  return new PublishError("permanent", "media_refused", `Instagram couldn’t process the media${detail ? ` (${detail})` : ""}. Check the photo or video meets Instagram’s format rules, then retry.`);
}

function instagramApi(cfg: MetaConfig, ctx: AdapterContext, token: string) {
  const base = { cfg, token, fetch: ctx.fetch, platform: "Instagram" as const, timeoutMs: CALL_TIMEOUT };
  const api = {
    get: <T>(path: string, params: Record<string, string | number | undefined> = {}) => graphCall<T>({ ...base, method: "GET", path, params, mutation: false }),
    /** Creating a container posts nothing, so a lost answer there just retries. */
    create: <T>(path: string, params: Record<string, string | number | boolean | undefined>) => graphCall<T>({ ...base, method: "POST", path, params, mutation: false }),
    post: <T>(path: string, params: Record<string, string | number | boolean | undefined>) => graphCall<T>({ ...base, method: "POST", path, params }),
    async status(id: string): Promise<{ code: ContainerStatus; detail: string | null }> {
      const r = await api.get<{ status_code?: ContainerStatus; status?: string }>(id, { fields: "status_code,status" });
      return { code: r.status_code ?? "IN_PROGRESS", detail: r.status ?? null };
    },
    async quota(igUserId: string): Promise<{ used: number; total: number } | null> {
      const r = await api.get<{ data?: Array<{ quota_usage?: number; config?: { quota_total?: number } }> }>(`${igUserId}/content_publishing_limit`, { fields: "quota_usage,config" });
      const row = r.data?.[0];
      return row?.config?.quota_total ? { used: row.quota_usage ?? 0, total: row.config.quota_total } : null;
    },
    /** The media a published container became, when its id was lost: recent posts with our caption. */
    async findPublished(p: InstagramPayload, since: number): Promise<string | null> {
      if (p.kind === "story") return null;
      const r = await api.get<{ data?: Array<{ id: string; caption?: string; timestamp?: string }> }>(`${p.igUserId}/media`, { fields: "id,caption,timestamp", limit: 10 }).catch(() => null);
      const hit = r?.data?.find((m) => (m.caption ?? "").trim() === p.caption && (!m.timestamp || Date.parse(m.timestamp) >= since - 120_000));
      return hit?.id ?? null;
    },
  };
  return api;
}
type Api = ReturnType<typeof instagramApi>;

async function createContainer(api: Api, p: InstagramPayload, progress: JobProgress, ctx: AdapterContext): Promise<string> {
  const url = async (it: InstagramPayload["items"][number]) => {
    const u = ctx.publicMediaUrl ? await ctx.publicMediaUrl(it.assetId, it.variant) : null;
    if (!u) {
      throw new PublishError(
        "permanent",
        "no_public_url",
        "Instagram downloads media from a public https address, and this server has none. Start the tunnel (docker compose --profile tunnel up) or set MEDIA_PUBLIC_BASE_URL, then retry.",
      );
    }
    return u;
  };
  const common = {
    caption: p.caption || undefined,
    location_id: p.locationId ?? undefined,
    collaborators: p.collaborators.length ? JSON.stringify(p.collaborators) : undefined,
  };
  const tags = (t: Tag[]) => (t.length ? JSON.stringify(t) : undefined);
  const media = `${p.igUserId}/media`;
  let id: string;

  if (p.kind === "carousel") {
    const children = { ...((progress.state.children ?? {}) as Record<string, string>) };
    for (const [i, it] of p.items.entries()) {
      if (children[String(i)]) continue;
      const params =
        it.type === "image"
          ? { image_url: await url(it), is_carousel_item: true, alt_text: it.altText ?? undefined, user_tags: tags(it.userTags) }
          : { media_type: "VIDEO", video_url: await url(it), is_carousel_item: true, user_tags: tags(it.userTags) };
      children[String(i)] = (await api.create<{ id: string }>(media, params)).id;
      await progress.save({ children });
    }
    // Video items must finish processing before the carousel is made from them.
    for (const [i, it] of p.items.entries()) {
      if (it.type !== "video") continue;
      const s = await api.status(children[String(i)]!);
      if (s.code === "ERROR" || s.code === "EXPIRED") {
        delete children[String(i)];
        await progress.save({ children });
        if (s.code === "ERROR") throw refused(s.detail);
        throw new PublishError("retryable", "container_expired", "An Instagram upload expired before the post went out. Uploading it again.", { countsAsAttempt: false, retryAfterMs: 5_000 });
      }
      if (s.code !== "FINISHED") throw processing();
    }
    id = (await api.create<{ id: string }>(media, { media_type: "CAROUSEL", children: p.items.map((_, i) => children[String(i)]).join(","), ...common })).id;
  } else {
    const it = p.items[0]!;
    let params: Record<string, string | number | boolean | undefined>;
    if (p.kind === "story") params = it.type === "image" ? { media_type: "STORIES", image_url: await url(it) } : { media_type: "STORIES", video_url: await url(it) };
    else if (p.kind === "reel")
      params = {
        media_type: "REELS",
        video_url: await url(it),
        share_to_feed: p.shareToFeed ?? undefined,
        thumb_offset: p.thumbOffsetMs ?? undefined,
        user_tags: tags(it.userTags),
        ...common,
      };
    else params = { image_url: await url(it), alt_text: it.altText ?? undefined, user_tags: tags(it.userTags), ...common };
    id = (await api.create<{ id: string }>(media, params)).id;
  }
  await progress.save({ containerId: id, containerAt: Date.now() });
  return id;
}

const processing = () => new PublishError("retryable", "platform_processing", "Instagram is still processing the video. Checking again shortly.", { retryAfterMs: 30_000, countsAsAttempt: false });

async function waitFinished(api: Api, id: string, kind: "image" | "video", since: number, sleep: (ms: number) => Promise<void>, progress: JobProgress): Promise<void> {
  const until = Date.now() + INLINE_WAIT_MS[kind];
  for (let delay = 1_500; ; delay = Math.min(delay * 2, 10_000)) {
    const s = await api.status(id);
    if (s.code === "FINISHED") return;
    if (s.code === "PUBLISHED") return; // media_publish will say so; the caller handles it
    if (s.code === "ERROR") {
      await progress.save({ containerId: null, children: {} });
      throw refused(s.detail);
    }
    if (s.code === "EXPIRED") {
      await progress.save({ containerId: null, children: {} });
      throw new PublishError("retryable", "container_expired", "The Instagram upload expired before the post went out. Uploading it again.", { countsAsAttempt: false, retryAfterMs: 5_000 });
    }
    if (Date.now() - since > PROCESSING_LIMIT_MS) {
      await progress.save({ containerId: null, children: {} });
      throw new PublishError("permanent", "processing_timeout", "Instagram was still processing the video after 30 minutes. Retry, or try a shorter or smaller video.");
    }
    if (Date.now() + delay > until) throw processing();
    await sleep(delay);
  }
}

/** Link to the post, and the first comment. Neither can undo a published post, so they only add notes. */
async function finish(api: Api, p: InstagramPayload, progress: JobProgress, mediaId: string | null, notes: string[], confirmedLate = false): Promise<PublishResult> {
  if (!mediaId) {
    return {
      externalId: "",
      url: null,
      notes: [...notes, "Instagram confirmed the post went out, but its link couldn’t be found. See it on the account."],
      extra: { confirmedByContainer: true },
    };
  }
  if (confirmedLate && !progress.state.mediaId) await progress.save({ mediaId });
  let url: string | null = null;
  try {
    url = (await api.get<{ permalink?: string }>(mediaId, { fields: "permalink" })).permalink ?? null;
  } catch {
    notes.push("Posted; its link couldn’t be read yet.");
  }
  if (p.firstComment && !progress.state.commentId) {
    try {
      const c = await api.post<{ id: string }>(`${mediaId}/comments`, { message: p.firstComment });
      await progress.save({ commentId: c.id });
    } catch (err) {
      notes.push(`The hashtags couldn’t be added as the first comment${err instanceof PublishError ? `: ${err.message}` : "."} Add them by hand if you want them.`);
    }
  }
  // kind: Analytics reads a Story's numbers before they disappear (24 hours).
  return { externalId: mediaId, url, extra: { kind: p.kind }, notes: notes.length ? notes : undefined };
}
