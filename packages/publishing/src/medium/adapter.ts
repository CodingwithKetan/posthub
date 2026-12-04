/**
 * Medium. Medium stopped issuing integration tokens and calls its API unsupported, so there are
 * two kinds of Medium profile in PostHub:
 *   api       the profile still has an integration token: images are uploaded to Medium and the
 *             story is created through the API (draft, unlisted or public; canonical URL; license).
 *   handoff   no token: when the post is due, the job stops at "Your turn". The person copies the
 *             story (Markdown or rich text), pastes it into Medium's editor, and pastes the story's
 *             link back, which marks it published. Nothing is automated against Medium's website.
 */
import { HANDOFF_CODE, checkPost, renderPost, type Finding, type MediumConnectInput } from "@posthub/core";
import { scrubString } from "@posthub/log";
import { renderOptions } from "../facebook/adapter";
import { mediaBlob, readyMedia } from "../media-ready";
import { PublishError, type AdapterContext, type ConnectedAccount, type PlatformAdapter, type PublishResult } from "../adapter";

export const MEDIUM_DEFAULT_BASE = "https://api.medium.com/v1";
export const MEDIUM_NEW_STORY_URL = "https://medium.com/new-story";
export const MEDIUM_IMPORT_URL = "https://medium.com/p/import";
/** Medium's API only uses the first three tags it's given. */
export const MEDIUM_API_TAGS = 3;

export type MediumTokens = { token?: string };
export type MediumMode = "api" | "handoff";

export type MediumImage = { assetId: string; variant: string; storageKey: string; mimeType: string; fileName: string };
export type MediumPayload = {
  mode: MediumMode;
  authorId: string;
  title: string;
  /** Markdown with posthub-media://asset/variant placeholders for images. */
  markdown: string;
  tags: string[];
  canonicalUrl: string | null;
  publishStatus: "public" | "draft" | "unlisted";
  license: string | null;
  notifyFollowers: boolean;
  images: MediumImage[];
};

export const mediumMode = (account: { platformMeta: Record<string, unknown> }): MediumMode => (account.platformMeta.mode === "api" ? "api" : "handoff");

const base = (ctx: AdapterContext) => (ctx.medium?.apiBase ?? MEDIUM_DEFAULT_BASE).replace(/\/+$/, "");

type MediumResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; message: string; network?: string };

async function mediumCall<T>(ctx: AdapterContext, token: string, method: "GET" | "POST", path: string, body?: { json?: unknown; form?: FormData }): Promise<MediumResult<T>> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json", "accept-charset": "utf-8" };
  let payload: RequestInit["body"];
  if (body?.json !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body.json);
  } else if (body?.form) payload = body.form;
  let res: Response;
  try {
    res = await ctx.fetch(`${base(ctx)}${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    const e = err as { name?: string; code?: string; cause?: { code?: string } };
    return { ok: false, status: 0, message: "", network: e?.name === "TimeoutError" || e?.name === "AbortError" ? "TIMEOUT" : (e?.cause?.code ?? e?.code ?? "UNKNOWN") };
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (res.ok && json && typeof json === "object" && "data" in json) return { ok: true, status: res.status, data: (json as { data: T }).data };
  const errs = (json as { errors?: Array<{ message?: string }> } | null)?.errors;
  return { ok: false, status: res.status, message: scrubString(errs?.[0]?.message ?? "").replace(/[.\s]+$/, "") };
}

const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

/** Classify a failed Medium call. `creates`: the call makes the story, so no answer means it may exist. */
export function classifyMediumFailure(r: { status: number; message: string; network?: string }, creates: boolean): PublishError {
  const said = r.message ? ` Medium said: “${r.message}”.` : "";
  if (r.network) {
    if (NOT_SENT.has(r.network)) return new PublishError("retryable", "network_unreachable", "Couldn’t connect to Medium. Nothing was sent; trying again.");
    if (!creates) return new PublishError("retryable", "no_response", "Medium didn’t answer in time. Trying again.");
    return new PublishError("ambiguous", "no_response", "Medium didn’t answer in time, so we can’t tell whether the story was created. Check your Medium drafts and stories, then tell us what happened.");
  }
  if (r.status === 401) {
    const reason = `Medium no longer accepts this integration token.${said} Medium doesn’t issue new ones: switch this profile to copy-and-paste by reconnecting it without a token.`;
    return new PublishError("permanent", "token_rejected", reason, { accountProblem: reason });
  }
  if (r.status === 403) return new PublishError("permanent", "no_rights", `Medium refused: the token can’t publish here.${said}`);
  if (r.status === 429) return new PublishError("retryable", "rate_limited", `Medium asked us to slow down.${said}`, { retryAfterMs: 15 * 60_000 });
  if (r.status >= 500 || r.status === 0) {
    if (creates) return new PublishError("ambiguous", "medium_error", `Medium had a problem while creating the story (${r.status}), so it may or may not exist.${said} Check your Medium stories.`);
    return new PublishError("retryable", "medium_error", `Medium had a temporary problem (${r.status}).${said} Trying again.`);
  }
  return new PublishError("permanent", `http_${r.status}`, `Medium refused the story.${said}`);
}

const IMG_RE = /posthub-media:\/\/([a-f0-9]{24})\/([\w.-]+)/g;

export const mediumAdapter: PlatformAdapter<MediumPayload, MediumTokens> = {
  platform: "medium",

  getLimits: () => ({ minIntervalMs: 10_000, publishTimeoutMs: 5 * 60_000 }),

  validate(pkg, account, opts) {
    const { post, findings } = checkPost(pkg, "medium", renderOptions(account, opts) as never);
    const out: Finding[] = [...findings];
    if (mediumMode(account) === "api") {
      if (post.tags.length > MEDIUM_API_TAGS && post.tags.length <= 5) {
        out.push({ platform: "medium", language: post.language, severity: "warning", code: "medium_api_tags", message: `Medium’s API uses only the first ${MEDIUM_API_TAGS} tags; “${post.tags.slice(MEDIUM_API_TAGS).join("”, “")}” won’t be set. Add them in Medium after it’s posted.`, pointer: post.pointers.tags });
      }
    } else {
      out.push({ platform: "medium", language: post.language, severity: "info", code: "medium_handoff", message: "This Medium profile has no API token: at the scheduled time the post waits for you to paste it into Medium." });
    }
    return out;
  },

  transform(pkg, account, opts) {
    const post = renderPost(pkg, "medium", renderOptions(account, opts) as never);
    const images = readyMedia({ ...post, media: post.media.filter((m) => m.type === "image" && m.target) }, opts.assets, "Medium").map((i) => ({
      assetId: i.assetId,
      variant: i.variant,
      storageKey: i.storageKey,
      mimeType: i.mimeType,
      fileName: i.fileName,
    }));
    const s = (f: string) => (pkg as { platformOverrides?: { medium?: Record<string, unknown> } })?.platformOverrides?.medium?.[f];
    return {
      mode: mediumMode(account),
      authorId: String(account.platformMeta.authorId ?? ""),
      title: post.title,
      markdown: post.markup ?? "",
      tags: post.tags.slice(0, 5),
      canonicalUrl: post.canonicalUrl,
      publishStatus: (s("publishStatus") as MediumPayload["publishStatus"] | undefined) ?? "draft",
      license: (s("license") as string | undefined) ?? null,
      notifyFollowers: s("notifyFollowers") === true,
      images,
    };
  },

  async publish(payload, _account, tokens, idempotencyKey, ctx, progress): Promise<PublishResult> {
    if (payload.mode === "handoff" || !tokens.token) {
      throw new PublishError("ambiguous", HANDOFF_CODE, "Your turn: copy the story into Medium, then paste the story’s link here to mark it published.");
    }
    if (!payload.authorId) throw new PublishError("permanent", "not_connected", "This Medium profile has no author id. Reconnect it.");

    // 1. Images: uploaded once each (kept across attempts), then put into the Markdown.
    const uploaded = { ...((progress.state.images as Record<string, string> | undefined) ?? {}) };
    for (const img of payload.images) {
      const k = `${img.assetId}/${img.variant}`;
      if (uploaded[k]) continue;
      const form = new FormData();
      form.set("image", await mediaBlob(ctx, img.storageKey, img.mimeType), img.fileName);
      const r = await mediumCall<{ url?: string }>(ctx, tokens.token, "POST", "/images", { form });
      if (!r.ok) throw classifyMediumFailure(r, false);
      if (!r.data.url) throw new PublishError("retryable", "image_upload", "Medium didn’t return the uploaded image’s address. Trying again.");
      uploaded[k] = r.data.url;
      await progress.save({ images: uploaded });
    }
    const content = payload.markdown.replace(IMG_RE, (m, assetId: string, variant: string) => uploaded[`${assetId}/${variant}`] ?? m);
    if (content.includes("posthub-media://")) throw new PublishError("permanent", "image_missing", "An image in the story wasn’t uploaded to Medium.");

    // 2. The story. Medium takes no idempotency key; a lost answer is "check needed", never a resend.
    if (progress.state.creating) {
      throw new PublishError("ambiguous", "no_response", "The last try to create this story got no answer, so it may already exist. Check your Medium drafts and stories, then tell us what happened.");
    }
    await progress.save({ creating: true });
    const r = await mediumCall<{ id?: string; url?: string; tags?: string[] }>(ctx, tokens.token, "POST", `/users/${encodeURIComponent(payload.authorId)}/posts`, {
      json: {
        title: payload.title,
        contentFormat: "markdown",
        content,
        tags: payload.tags,
        ...(payload.canonicalUrl ? { canonicalUrl: payload.canonicalUrl } : {}),
        publishStatus: payload.publishStatus,
        ...(payload.license ? { license: payload.license } : {}),
        notifyFollowers: payload.notifyFollowers,
      },
    });
    if (!r.ok) {
      const e = classifyMediumFailure(r, true);
      // Medium answered with a refusal: nothing was created, so a later attempt may send again.
      if (e.errorClass !== "ambiguous") await progress.save({ creating: false });
      throw e;
    }
    const notes: string[] = [];
    if (payload.tags.length > MEDIUM_API_TAGS) notes.push(`Medium’s API set only the first ${MEDIUM_API_TAGS} tags; add “${payload.tags.slice(MEDIUM_API_TAGS).join("”, “")}” in Medium.`);
    if (payload.publishStatus === "draft") notes.push("Saved as a draft on Medium; publish it from your Medium drafts.");
    void idempotencyKey;
    return { externalId: r.data.id ?? "", url: r.data.url ?? null, extra: { publishStatus: payload.publishStatus }, notes };
  },

  async verify(account, tokens, ctx) {
    if (mediumMode(account) === "handoff" || !tokens.token) return { ok: true, expiresAt: null };
    const r = await mediumCall<{ id?: string }>(ctx, tokens.token, "GET", "/me");
    if (r.ok) return { ok: true, expiresAt: null };
    const e = classifyMediumFailure(r, false);
    if (e.errorClass === "retryable") return { ok: null, reason: e.message };
    return { ok: false, reason: e.accountProblem ?? e.message };
  },

  refreshToken: async () => null,
};

/** Connect a Medium profile: with a token it's checked against /me; without one it's a hand-off profile. */
export async function connectMedium(input: MediumConnectInput, ctx: AdapterContext): Promise<ConnectedAccount> {
  if (!input.token) {
    return {
      externalId: input.profile.toLowerCase(),
      displayName: input.profile,
      handle: input.profile,
      tokens: {},
      tokenExpiresAt: null,
      scopes: [],
      platformMeta: { mode: "handoff", username: input.profile.slice(1), url: `https://medium.com/${input.profile}` },
    };
  }
  const r = await mediumCall<{ id?: string; username?: string; name?: string; url?: string; imageUrl?: string }>(ctx, input.token, "GET", "/me");
  if (!r.ok) {
    if (r.status === 401) throw new PublishError("permanent", "token_rejected", "Medium didn’t accept that integration token. Check it in Medium → Settings → Security and apps, or connect without a token.");
    throw classifyMediumFailure(r, false);
  }
  const me = r.data;
  if (!me.id || !me.username) throw new PublishError("permanent", "medium_answer", "Medium’s answer didn’t include the profile. Try again.");
  if (me.username.toLowerCase() !== input.profile.slice(1).toLowerCase()) {
    throw new PublishError("permanent", "profile_mismatch", `That token belongs to @${me.username}, not ${input.profile}.`);
  }
  return {
    // The same id as a profile connected without a token, so adding a token later upgrades it in place.
    externalId: `@${me.username}`.toLowerCase(),
    displayName: me.name || `@${me.username}`,
    handle: `@${me.username}`,
    tokens: { token: input.token },
    tokenExpiresAt: null,
    scopes: [],
    platformMeta: { mode: "api", authorId: me.id, username: me.username, url: me.url ?? `https://medium.com/@${me.username}`, imageUrl: me.imageUrl ?? null },
  };
}
