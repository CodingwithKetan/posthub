/**
 * YouTube adapter (YouTube Data API v3).
 *
 *   1. Upload: a resumable upload session (videos.insert), sent in chunks. The session address is
 *      saved on the job, so a retry, or the next slice of a long upload, carries on from the last
 *      byte YouTube has. The video only exists once the last chunk arrives, and asking the session
 *      returns it if it did: this is what keeps a retry from uploading the video twice.
 *   2. Wait for YouTube to process it (polled; a long wait hands the worker back without using an
 *      attempt). A rejected or failed video fails the job with YouTube's reason.
 *   3. Then the custom thumbnail, caption files and playlists. The video is already up, so these
 *      only add notes when they fail.
 * Scheduled public videos are uploaded early as private with status.publishAt: YouTube makes them
 * public on time, already processed.
 */
import { checkPost, getAt, packageLanguages, renderPost, youtubeJobUnits, youtubeQuotaResetsAt, type Finding } from "@posthub/core";
import { PublishError, type AdapterAccount, type AdapterContext, type HealthResult, type PlatformAdapter, type PublishAsset, type ValidateOptions } from "../adapter";
import { renderOptions } from "../facebook/adapter";
import { defaultSleep, mediaBlob, readyMedia } from "../media-ready";
import { classifyYouTubeFailure, googleConfig, networkCode, readError, ytCall, YT_COST } from "./api";
import { SCOPE_MANAGE, fetchMyChannel, refreshGoogleToken, type YouTubeTokens } from "./oauth";

export type YouTubePayload = {
  channelId: string;
  video: { storageKey: string; mimeType: string; fileName: string };
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  defaultLanguage: string;
  defaultAudioLanguage: string | null;
  /** What the person chose. With publishAt, the upload is private until then. */
  privacyStatus: "public" | "unlisted" | "private";
  publishAt: string | null;
  madeForKids: boolean;
  syntheticMedia: boolean;
  notifySubscribers: boolean;
  embeddable: boolean;
  license: "youtube" | "creativeCommon";
  localizations: Record<string, { title: string; description: string }>;
  thumbnail: { storageKey: string; mimeType: string } | null;
  captions: Array<{ storageKey: string; format: "srt" | "vtt"; language: string; name: string }>;
  playlistIds: string[];
  short: boolean;
};

type State = {
  session?: { uri: string; total: number; at: number; finalSent?: boolean } | null;
  videoId?: string;
  uploadedAt?: number;
  returnedPrivacy?: string;
  processed?: boolean;
  thumbnailDone?: boolean;
  captionsDone?: Record<string, true>;
  playlistsDone?: Record<string, true>;
  notes?: string[];
};

const MiB = 1024 * 1024;
const CHUNK = 8 * MiB; // a multiple of 256 KiB, as resumable uploads require
/** One attempt uploads for at most this long, then hands the worker back and carries on. */
const UPLOAD_SLICE_MS = 10 * 60_000;
/** Polling processing in place before handing the worker back. */
const INLINE_WAIT_MS = 45_000;
/** After this long still processing, the job finishes with a note rather than waiting on. */
const PROCESSING_LIMIT_MS = 3 * 3600_000;
/** Renew the access token when it has less than this left (an attempt runs at most ~10 min). */
const REFRESH_MARGIN_MS = 15 * 60_000;
/** Sessions last about a week; start a new one well before. */
const SESSION_MAX_AGE_MS = 5 * 24 * 3600_000;

const watchUrl = (id: string, short: boolean) => (short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`);

const REJECTED: Record<string, string> = {
  duplicate: "it’s a duplicate of a video already on the channel",
  copyright: "of a copyright claim",
  inappropriate: "it was found inappropriate",
  termsOfUse: "it breaks YouTube’s terms of use",
  length: "it’s longer than this channel may upload (verify the channel to upload videos over 15 minutes)",
  trademark: "of a trademark complaint",
  legal: "of a legal complaint",
  claim: "of a rights claim",
  uploaderAccountSuspended: "the channel is suspended",
  uploaderAccountClosed: "the channel is closed",
};
const FAILED: Record<string, string> = {
  codec: "YouTube couldn’t read the video’s codec",
  conversion: "YouTube couldn’t convert the video",
  emptyFile: "the file was empty",
  invalidFile: "the file isn’t a video YouTube can read",
  tooSmall: "the file is too small",
  uploadAborted: "the upload was cut off",
};

/** The asset's stored file for a caption or thumbnail, or "wait" while a platform copy is made. */
function fileOf(assets: Record<string, PublishAsset | undefined>, assetId: string, variant: string | null, what: string): { storageKey: string; mimeType: string } {
  const a = assets[assetId];
  if (!a) throw new PublishError("permanent", "media_missing", `The ${what} was deleted from the media library.`);
  if (!variant) {
    if (!a.storageKey || a.status !== "ready") throw new PublishError("permanent", "media_failed", `The ${what} isn’t usable.`);
    return { storageKey: a.storageKey, mimeType: a.mimeType };
  }
  const v = a.variants.find((x) => x.key === variant);
  if (v?.status === "failed") throw new PublishError("permanent", "media_failed", `The YouTube copy of the ${what} couldn’t be made: ${v.error ?? "unknown error"}.`);
  if (!v || v.status !== "ready" || !v.storageKey) {
    throw new PublishError("retryable", "media_processing", `Waiting for the YouTube copy of the ${what} to be made.`, { retryAfterMs: 30_000, countsAsAttempt: false, needsVariants: [{ assetId, variant }] });
  }
  return { storageKey: v.storageKey, mimeType: v.mimeType ?? "image/jpeg" };
}

export const youtubeAdapter: PlatformAdapter<YouTubePayload, YouTubeTokens> = {
  platform: "youtube",

  getLimits: () => ({ minIntervalMs: 10_000, publishTimeoutMs: UPLOAD_SLICE_MS + 5 * 60_000 }),

  validate(pkg, account, opts): Finding[] {
    return checkPost(pkg, "youtube", renderOptions(account, opts) as never).findings;
  },

  transform(pkg, account, opts): YouTubePayload {
    const ro = renderOptions(account, opts) as never;
    const post = renderPost(pkg, "youtube", ro);
    const video = post.media.find((m) => m.type === "video");
    if (!video) throw new PublishError("permanent", "media_required", "YouTube needs a video.");
    const [ready] = readyMedia({ ...post, media: [video] }, opts.assets, "YouTube");
    const ov = (f: string) => getAt(pkg, `/platformOverrides/youtube/${f}`);
    const { primary, all } = packageLanguages(pkg);
    const defaultLanguage = (ov("defaultLanguage") as string | undefined) || post.language || primary;

    // Other languages the post was written in become YouTube's localized title and description.
    const localizations: YouTubePayload["localizations"] = {};
    for (const lang of all) {
      if (lang === defaultLanguage) continue;
      const p = renderPost(pkg, "youtube", { ...(ro as object), language: lang });
      if (p.title && (p.title !== post.title || p.text !== post.text)) localizations[lang] = { title: p.title, description: p.text };
    }

    const privacyStatus = ((ov("privacyStatus") as string | undefined) ?? "private") as YouTubePayload["privacyStatus"];
    // YouTube publishes it itself only when it's to be public, and only if that time is still ahead.
    const publishAt = privacyStatus === "public" && opts.publishAt && opts.publishAt.getTime() > Date.now() + 2 * 60_000 ? opts.publishAt.toISOString() : null;

    const thumb = post.thumbnail;
    const thumbnail = thumb && !thumb.missing && thumb.plan?.ok ? fileOf(opts.assets, thumb.assetId, thumb.variant, "thumbnail") : null;
    const captions = (post.captions ?? []).map((c) => ({ ...fileOf(opts.assets, c.assetId, null, `${c.language} caption file`), format: c.format, language: c.language, name: c.name }));

    return {
      channelId: account.externalId,
      video: { storageKey: ready!.storageKey, mimeType: ready!.mimeType, fileName: ready!.fileName },
      title: post.title,
      description: post.text,
      tags: post.tags,
      categoryId: (ov("categoryId") as string | undefined) ?? "22",
      defaultLanguage,
      defaultAudioLanguage: (ov("defaultAudioLanguage") as string | undefined) ?? null,
      privacyStatus,
      publishAt,
      madeForKids: getAt(pkg, "/disclosure/madeForKids") === true,
      syntheticMedia: getAt(pkg, "/disclosure/aiGenerated") === true,
      notifySubscribers: (ov("notifySubscribers") as boolean | undefined) ?? true,
      embeddable: (ov("embeddable") as boolean | undefined) ?? true,
      license: ((ov("license") as string | undefined) ?? "youtube") as YouTubePayload["license"],
      localizations,
      thumbnail: thumbnail ? { storageKey: thumbnail.storageKey, mimeType: thumbnail.mimeType } : null,
      captions,
      playlistIds: ((ov("playlistIds") as string[] | undefined) ?? []).filter(Boolean),
      short: post.settings.short === true,
    };
  },

  async publish(payload, _account, tokens, _idempotencyKey, ctx, progress) {
    const cfg = googleConfig(ctx);
    const sleep = ctx.sleep ?? defaultSleep;
    const state = progress.state as State;
    const token = tokens.accessToken;
    const notes: string[] = [...(state.notes ?? [])];
    const note = async (n: string) => {
      notes.push(n);
      await progress.save({ notes });
    };

    // ---- 1. Upload ----
    if (!state.videoId) {
      if (!state.session && ctx.quota) {
        // Enough of today's quota for the upload and what follows it? Otherwise wait for the reset.
        const used = await ctx.quota.today().catch(() => null);
        const need = youtubeJobUnits({ thumbnail: !!payload.thumbnail, captions: payload.captions.length, playlists: payload.playlistIds.length });
        if (used && (used.uploads >= cfg.dailyUploads || used.units + need > cfg.dailyUnits)) {
          const now = new Date();
          throw new PublishError("retryable", "quota_exceeded", `The Google project’s YouTube quota for today is used up (${used.uploads}/${cfg.dailyUploads} uploads, ${used.units.toLocaleString("en-US")}/${cfg.dailyUnits.toLocaleString("en-US")} units). It goes out when the quota resets (midnight Pacific Time).`, {
            retryAfterMs: youtubeQuotaResetsAt(now).getTime() - now.getTime() + 5 * 60_000,
            countsAsAttempt: false,
          });
        }
      }
      const video = await upload(ctx, token, payload, state, progress, cfg.chunkBytes ?? CHUNK);
      state.videoId = video.id;
      state.uploadedAt = Date.now();
      state.returnedPrivacy = video.status?.privacyStatus;
      await progress.save({ videoId: video.id, uploadedAt: state.uploadedAt, returnedPrivacy: state.returnedPrivacy ?? null, session: null });
      const wanted = payload.publishAt ? "private" : payload.privacyStatus;
      if (state.returnedPrivacy && state.returnedPrivacy !== wanted) {
        await note(`YouTube set this video to ${state.returnedPrivacy} instead of ${wanted}. Check it in YouTube Studio.`);
      }
    }
    const videoId = state.videoId!;

    // ---- 2. Processing ----
    if (!state.processed) {
      const done = await waitProcessed(ctx, token, videoId, state.uploadedAt ?? Date.now(), sleep);
      if (done === "late") await note("YouTube is still processing the video. It’s up, but may show in low quality for a while.");
      state.processed = true;
      await progress.save({ processed: true });
    }

    // ---- 3. Extras: each only adds a note when it fails ----
    if (payload.thumbnail && !state.thumbnailDone) {
      try {
        const blob = await mediaBlob(ctx, payload.thumbnail.storageKey, payload.thumbnail.mimeType);
        await ytCall(ctx, token, {
          method: "POST",
          path: "/upload/youtube/v3/thumbnails/set",
          query: { videoId },
          body: blob,
          headers: { "content-type": payload.thumbnail.mimeType },
          cost: YT_COST.thumbnail,
          mutation: false,
        });
      } catch (err) {
        const e = err as PublishError;
        await note(
          e.code === "forbidden"
            ? "The custom thumbnail wasn’t set: this channel can’t use custom thumbnails until it’s verified with a phone number in YouTube Studio. Set it there afterwards."
            : `The custom thumbnail wasn’t set${e.message ? `: ${e.message}` : "."} Set it in YouTube Studio.`,
        );
      }
      state.thumbnailDone = true;
      await progress.save({ thumbnailDone: true });
    }

    if (payload.captions.length) {
      const done = { ...(state.captionsDone ?? {}) };
      if (!tokens.scopes.includes(SCOPE_MANAGE)) {
        if (!Object.keys(done).length) await note("Caption files weren’t added: PostHub wasn’t allowed to manage captions on this channel. Reconnect and allow it, or add them in YouTube Studio.");
        payload.captions.forEach((_, i) => (done[String(i)] = true));
        await progress.save({ captionsDone: done });
      }
      for (const [i, c] of payload.captions.entries()) {
        if (done[String(i)]) continue;
        try {
          await uploadCaption(ctx, token, videoId, c);
        } catch (err) {
          const e = err as PublishError;
          if (e.code !== "youtube_captionExists") await note(`The ${c.language} captions weren’t added${e.message ? `: ${e.message}` : "."}`);
        }
        done[String(i)] = true;
        await progress.save({ captionsDone: done });
      }
    }

    if (payload.playlistIds.length) {
      const done = { ...(state.playlistsDone ?? {}) };
      for (const playlistId of payload.playlistIds) {
        if (done[playlistId]) continue;
        try {
          await ytCall(ctx, token, {
            method: "POST",
            path: "/youtube/v3/playlistItems",
            query: { part: "snippet" },
            json: { snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } },
            cost: YT_COST.playlistItem,
            mutation: false,
          });
        } catch (err) {
          await note(`It wasn’t added to playlist ${playlistId}: ${(err as Error).message}`);
        }
        done[playlistId] = true;
        await progress.save({ playlistsDone: done });
      }
    }

    return {
      externalId: videoId,
      url: watchUrl(videoId, payload.short),
      notes: notes.length ? notes : undefined,
      extra: { privacyStatus: state.returnedPrivacy ?? null, publishAt: payload.publishAt, short: payload.short },
    };
  },

  async verify(_account, tokens, ctx): Promise<HealthResult> {
    let cfg;
    try {
      cfg = googleConfig(ctx);
    } catch (err) {
      return { ok: null, reason: (err as Error).message };
    }
    try {
      const ch = await fetchMyChannel(cfg, ctx.fetch, tokens.accessToken);
      await ctx.quota?.spend(YT_COST.read).catch(() => undefined);
      if (!ch) return { ok: false, reason: "This Google account no longer has a YouTube channel. Reconnect with the account that owns it." };
      // The refresh token lasts until it's revoked: no expiry to show.
      return { ok: true, scopes: tokens.scopes, expiresAt: null };
    } catch (err) {
      if (err instanceof PublishError) return err.accountProblem ? { ok: false, reason: err.accountProblem } : { ok: null, reason: err.message };
      return { ok: null, reason: (err as Error).message };
    }
  },

  /** A fresh access token when the stored one is about to run out. Null when it's still good. */
  async refreshToken(_account, tokens, ctx) {
    const left = Date.parse(tokens.accessTokenExpiresAt) - Date.now();
    if (tokens.accessToken && left > REFRESH_MARGIN_MS) return null;
    const fresh = await refreshGoogleToken(googleConfig(ctx), ctx.fetch, tokens);
    return { tokens: fresh, expiresAt: null };
  },
};

type VideoResource = { id: string; status?: { privacyStatus?: string; uploadStatus?: string; failureReason?: string; rejectionReason?: string }; processingDetails?: { processingStatus?: string; processingFailureReason?: string } };

function metadata(p: YouTubePayload) {
  const hasLoc = Object.keys(p.localizations).length > 0;
  return {
    snippet: {
      title: p.title,
      description: p.description,
      tags: p.tags.length ? p.tags : undefined,
      categoryId: p.categoryId,
      defaultLanguage: p.defaultLanguage,
      defaultAudioLanguage: p.defaultAudioLanguage ?? undefined,
    },
    status: {
      privacyStatus: p.publishAt ? "private" : p.privacyStatus,
      publishAt: p.publishAt ?? undefined,
      selfDeclaredMadeForKids: p.madeForKids,
      containsSyntheticMedia: p.syntheticMedia,
      embeddable: p.embeddable,
      license: p.license,
    },
    ...(hasLoc ? { localizations: p.localizations } : {}),
  };
}

/**
 * Resumable upload. Resumes a saved session when there is one; otherwise starts one. Sends
 * chunks for at most one slice of time, saving nothing per chunk (YouTube remembers the offset).
 */
async function upload(ctx: AdapterContext, token: string, p: YouTubePayload, state: State, progress: { save(x: Record<string, unknown>): Promise<void> }, chunk: number): Promise<VideoResource> {
  const cfg = googleConfig(ctx);
  const blob = await mediaBlob(ctx, p.video.storageKey, p.video.mimeType);
  const total = blob.size;
  const auth = { authorization: `Bearer ${token}` };

  /** PUT to the session; network trouble comes back as null so the caller can ask where it got to. */
  const put = async (uri: string, headers: Record<string, string>, body?: Blob): Promise<Response | null> => {
    try {
      return await ctx.fetch(uri, { method: "PUT", headers: { ...auth, ...headers }, body, signal: AbortSignal.timeout(body ? 5 * 60_000 : 30_000), redirect: "error" });
    } catch (err) {
      const code = networkCode(err);
      if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN") return null;
      return null;
    }
  };
  const nextOffset = (res: Response) => {
    const range = res.headers.get("range");
    const m = range ? /bytes=0-(\d+)/.exec(range) : null;
    return m ? Number(m[1]) + 1 : 0;
  };
  const finished = async (res: Response) => (await res.json()) as VideoResource;

  let session = state.session && state.session.total === total && Date.now() - state.session.at < SESSION_MAX_AGE_MS ? state.session : null;
  let offset = 0;

  // Where did the last attempt get to?
  if (session) {
    const res = await put(session.uri, { "content-range": `bytes */${total}`, "content-length": "0" });
    if (!res) throw new PublishError("retryable", "no_response", "YouTube didn’t answer while resuming the upload. Trying again.");
    if (res.status === 200 || res.status === 201) return finished(res);
    if (res.status === 308) offset = nextOffset(res);
    else if (res.status === 404 || res.status === 410) {
      if (session.finalSent) {
        throw new PublishError("ambiguous", "upload_unconfirmed", "The upload session ended before YouTube confirmed the last part, so we can’t tell whether the video was created. Check the channel’s uploads.");
      }
      session = null; // expired: start over
    } else throw classifyYouTubeFailure({ status: res.status, error: await readError(res), mutation: false });
  }

  // A new session. Nothing exists on YouTube until the last byte arrives, so this can be retried.
  if (!session) {
    await ctx.quota?.spend(0, 1).catch(() => undefined);
    const url = new URL(`${cfg.apiBase.replace(/\/+$/, "")}/upload/youtube/v3/videos`);
    url.searchParams.set("uploadType", "resumable");
    url.searchParams.set("part", Object.keys(p.localizations).length ? "snippet,status,localizations" : "snippet,status");
    url.searchParams.set("notifySubscribers", String(p.notifySubscribers));
    let res: Response;
    try {
      res = await ctx.fetch(url, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json; charset=UTF-8", "x-upload-content-length": String(total), "x-upload-content-type": p.video.mimeType },
        body: JSON.stringify(metadata(p)),
        signal: AbortSignal.timeout(60_000),
        redirect: "error",
      });
    } catch (err) {
      throw classifyYouTubeFailure({ network: networkCode(err), mutation: false });
    }
    const uri = res.headers.get("location");
    if (!res.ok || !uri) throw classifyYouTubeFailure({ status: res.status, error: await readError(res), mutation: false });
    session = { uri, total, at: Date.now() };
    await progress.save({ session });
    offset = 0;
  }

  const deadline = Date.now() + UPLOAD_SLICE_MS;
  let failures = 0;
  while (true) {
    if (Date.now() > deadline) {
      throw new PublishError("retryable", "upload_continuing", `Uploaded ${Math.round((offset / total) * 100)}% so far. Carrying on.`, { retryAfterMs: 1_000, countsAsAttempt: false });
    }
    const end = Math.min(offset + chunk, total) - 1;
    const last = end === total - 1;
    if (last && !session.finalSent) {
      session = { ...session, finalSent: true };
      await progress.save({ session });
    }
    let res = await put(session.uri, { "content-range": `bytes ${offset}-${end}/${total}`, "content-type": p.video.mimeType }, blob.slice(offset, end + 1));
    if (!res || res.status >= 500) {
      // The connection dropped or YouTube hiccuped: ask how much it has, then carry on from there.
      if (++failures > 4) throw new PublishError("retryable", "upload_interrupted", "The upload kept getting cut off. It resumes from where it stopped on the next try.");
      await (ctx.sleep ?? defaultSleep)(Math.min(1_000 * 2 ** failures, 15_000));
      res = await put(session.uri, { "content-range": `bytes */${total}`, "content-length": "0" });
      if (!res) continue;
    }
    if (res.status === 200 || res.status === 201) return finished(res);
    if (res.status === 308) {
      offset = nextOffset(res);
      continue;
    }
    if (res.status === 404 || res.status === 410) {
      await progress.save({ session: null });
      throw new PublishError("retryable", "upload_restart", "YouTube ended the upload session. Starting the upload again.", { countsAsAttempt: false, retryAfterMs: 5_000 });
    }
    if (res.status >= 500) continue;
    throw classifyYouTubeFailure({ status: res.status, error: await readError(res), mutation: false });
  }
}

/** Poll until YouTube has processed the video. "late" = still going after the limit. */
async function waitProcessed(ctx: AdapterContext, token: string, videoId: string, uploadedAt: number, sleep: (ms: number) => Promise<void>): Promise<"done" | "late"> {
  const until = Date.now() + INLINE_WAIT_MS;
  for (let delay = 3_000; ; delay = Math.min(delay * 2, 15_000)) {
    const r = await ytCall<{ items?: VideoResource[] }>(ctx, token, { method: "GET", path: "/youtube/v3/videos", query: { part: "status,processingDetails", id: videoId }, cost: YT_COST.read });
    const v = r?.items?.[0];
    if (!v) {
      if (Date.now() - uploadedAt > 10 * 60_000) throw new PublishError("permanent", "video_missing", "The uploaded video is no longer on YouTube (it was deleted).");
    } else {
      const up = v.status?.uploadStatus;
      const proc = v.processingDetails?.processingStatus;
      if (up === "rejected") throw new PublishError("permanent", "rejected", `YouTube rejected the video because ${REJECTED[v.status?.rejectionReason ?? ""] ?? `of “${v.status?.rejectionReason ?? "an unknown reason"}”`}.`);
      if (up === "failed") throw new PublishError("permanent", "upload_failed", `YouTube couldn’t process the video: ${FAILED[v.status?.failureReason ?? ""] ?? v.status?.failureReason ?? "unknown reason"}.`);
      if (up === "deleted") throw new PublishError("permanent", "video_missing", "The uploaded video was deleted on YouTube.");
      if (proc === "failed" || proc === "terminated") throw new PublishError("permanent", "processing_failed", `YouTube couldn’t process the video (${v.processingDetails?.processingFailureReason ?? proc}). Check the file and try again.`);
      if (up === "processed" || proc === "succeeded") return "done";
    }
    if (Date.now() - uploadedAt > PROCESSING_LIMIT_MS) return "late";
    if (Date.now() + delay > until) {
      throw new PublishError("retryable", "platform_processing", "YouTube is processing the video. Checking again shortly.", { retryAfterMs: 60_000, countsAsAttempt: false });
    }
    await sleep(delay);
  }
}

/** One caption track: snippet and file together, as multipart/related. */
async function uploadCaption(ctx: AdapterContext, token: string, videoId: string, c: YouTubePayload["captions"][number]): Promise<void> {
  const file = await mediaBlob(ctx, c.storageKey, c.format === "vtt" ? "text/vtt" : "application/x-subrip");
  const boundary = `posthub${Math.random().toString(36).slice(2)}`;
  const meta = JSON.stringify({ snippet: { videoId, language: c.language, name: c.name, isDraft: false } });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    file,
    `\r\n--${boundary}--\r\n`,
  ]);
  await ytCall(ctx, token, {
    method: "POST",
    path: "/upload/youtube/v3/captions",
    query: { part: "snippet", uploadType: "multipart" },
    body,
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    cost: YT_COST.caption,
    mutation: false,
  });
}

export const youtubeVideoUrl = watchUrl;
export type { AdapterAccount, ValidateOptions };
