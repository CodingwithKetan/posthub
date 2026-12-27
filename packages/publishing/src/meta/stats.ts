/**
 * Facebook Page and Instagram numbers (Graph API).
 *
 * Facebook: reactions, comments and shares are fields of the post (pages_read_engagement, which
 * publishing already has). Views, reach and clicks are Post Insights (read_insights). Videos are
 * read from their video insights. Meta retired "impressions" in 2025–26: views
 * (post_media_view) and viewers (post_total_media_view_unique) replace them.
 *
 * Instagram: likes and comments are fields of the media (instagram_basic); views, reach, saves and
 * shares are media insights (instagram_manage_insights). A Story's insights last 24 hours, and
 * Instagram won't show them until 5 people have seen it.
 *
 * One call per post: Meta is retiring reads of several ids in one call (?ids=), and the number of
 * posts read at once is small.
 */
import type { Metrics } from "@posthub/core";
import type { DueStat } from "@posthub/db";
import { PublishError, type AdapterContext } from "../adapter";
import { metaConfig } from "../facebook/adapter";
import { graphCall } from "./graph";
import { META_INSIGHTS_SCOPE } from "./oauth";
import { RECONNECT_NOTE, num, type StatRead, type StatsAccount, type StatsReader } from "../stats/types";

type PageTokens = { pageAccessToken: string };
type Insight = { name: string; values?: Array<{ value?: unknown }>; total_value?: { value?: unknown } };

const READ_TIMEOUT = 20_000;

function get<T>(ctx: AdapterContext, token: string, platform: "Facebook" | "Instagram", path: string, params: Record<string, string>): Promise<T> {
  return graphCall<T>({ cfg: metaConfig(ctx), method: "GET", path, token, params, fetch: ctx.fetch, platform, timeoutMs: READ_TIMEOUT, mutation: false });
}

/** Insight name → number (lifetime value; reaction breakdowns are summed). */
function insightValues(data: Insight[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of data ?? []) {
    const raw = d.total_value?.value ?? d.values?.[0]?.value;
    if (raw && typeof raw === "object") {
      out[d.name] = Object.values(raw as Record<string, unknown>).reduce<number>((a, v) => a + (num(v) ?? 0), 0);
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) out[`${d.name}.${k}`] = num(v) ?? 0;
    } else {
      const n = num(raw);
      if (n !== null) out[d.name] = n;
    }
  }
  return out;
}

const hasScope = (a: StatsAccount, scope: string) => a.scopes.length === 0 || a.scopes.includes(scope);

/**
 * One post's read, from the error a call ended with. Throws what the runner handles itself
 * (a rejected token, a rate limit, Meta being down): those aren't about this post.
 */
function readFromError(err: unknown, t: DueStat, so_far: Partial<Metrics>, platform: string): StatRead {
  if (!(err instanceof PublishError)) throw err;
  if (err.errorClass === "retryable" || err.code === "token_rejected") throw err;
  if (err.code === "not_found") {
    if (t.kind === "story") return { id: t.id, metrics: so_far, status: "ok", note: "Stories disappear after 24 hours: these are the last numbers Instagram gave.", final: true };
    return { id: t.id, metrics: so_far, status: "unavailable", note: `${platform} can’t find this post any more: it was deleted or hidden.`, final: true };
  }
  if (err.code === "too_few_viewers") return { id: t.id, metrics: so_far, status: "partial", note: err.message };
  if (err.code === "no_rights") return { id: t.id, metrics: so_far, status: "partial", note: RECONNECT_NOTE };
  return { id: t.id, metrics: so_far, status: "error", note: err.message };
}

// ---------- Facebook ----------

const isVideo = (t: DueStat) => t.ref.extra?.kind === "video" || /\/videos\//.test(t.ref.url ?? "");

async function facebookPost(ctx: AdapterContext, a: StatsAccount, token: string, t: DueStat): Promise<StatRead> {
  const m: Partial<Metrics> = {};
  try {
    if (isVideo(t)) {
      if (!hasScope(a, META_INSIGHTS_SCOPE.facebook)) return { id: t.id, metrics: m, status: "partial", note: RECONNECT_NOTE };
      const r = await get<{ data?: Insight[] }>(ctx, token, "Facebook", `${t.externalId}/video_insights`, {
        metric: "total_video_views,total_video_reactions_by_type_total,total_video_stories_by_action_type",
        period: "lifetime",
      });
      const v = insightValues(r.data);
      m.views = v.total_video_views ?? null;
      m.reactions = v.total_video_reactions_by_type_total ?? null;
      m.comments = v["total_video_stories_by_action_type.comment"] ?? null;
      m.shares = v["total_video_stories_by_action_type.share"] ?? null;
      return { id: t.id, metrics: m, status: m.views === null ? "partial" : "ok", note: m.views === null ? "Facebook hasn’t shared this video’s views yet." : null };
    }
    const p = await get<{ shares?: { count?: number }; reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }>(ctx, token, "Facebook", t.externalId, {
      fields: "shares,reactions.summary(total_count).limit(0),comments.summary(true).filter(stream).limit(0)",
    });
    m.reactions = num(p.reactions?.summary?.total_count) ?? 0;
    m.comments = num(p.comments?.summary?.total_count) ?? 0;
    m.shares = num(p.shares?.count) ?? 0;
    if (!hasScope(a, META_INSIGHTS_SCOPE.facebook)) return { id: t.id, metrics: m, status: "partial", note: RECONNECT_NOTE };
    const r = await get<{ data?: Insight[] }>(ctx, token, "Facebook", `${t.externalId}/insights`, { metric: "post_media_view,post_total_media_view_unique,post_clicks" });
    const v = insightValues(r.data);
    m.views = v.post_media_view ?? null;
    m.reach = v.post_total_media_view_unique ?? null;
    m.clicks = v.post_clicks ?? null;
    // Meta keeps Page Insights for Pages with 100 or more likes.
    if (m.views === null) return { id: t.id, metrics: m, status: "partial", note: "Facebook didn’t share views for this post (it does once a Page has 100 likes)." };
    return { id: t.id, metrics: m, status: "ok" };
  } catch (err) {
    return readFromError(err, t, m, "Facebook");
  }
}

export const facebookStats: StatsReader<PageTokens> = {
  async posts(account, tokens, targets, ctx) {
    const reads: StatRead[] = [];
    for (const t of targets) reads.push(await facebookPost(ctx, account, tokens.pageAccessToken, t));
    return { reads };
  },
  async followers(account, tokens, ctx) {
    const r = await get<{ followers_count?: number; fan_count?: number }>(ctx, tokens.pageAccessToken, "Facebook", account.externalId, { fields: "followers_count,fan_count" });
    return num(r.followers_count) ?? num(r.fan_count);
  },
};

// ---------- Instagram ----------

/** Insights each kind of media has (Instagram refuses a metric a kind doesn't have). */
const IG_METRICS: Record<string, string> = {
  STORY: "views,reach,shares,replies",
  REELS: "views,reach,likes,comments,saved,shares",
  FEED: "views,reach,likes,comments,saved,shares",
};

async function instagramPost(ctx: AdapterContext, a: StatsAccount, token: string, t: DueStat): Promise<StatRead> {
  const m: Partial<Metrics> = {};
  try {
    const p = await get<{ like_count?: number; comments_count?: number; media_product_type?: string }>(ctx, token, "Instagram", t.externalId, {
      fields: "like_count,comments_count,media_product_type",
    });
    // An owner who hides like counts: Instagram leaves the field out.
    if (p.like_count !== undefined) m.likes = num(p.like_count);
    if (p.comments_count !== undefined) m.comments = num(p.comments_count);
    if (!hasScope(a, META_INSIGHTS_SCOPE.instagram)) return { id: t.id, metrics: m, status: "partial", note: RECONNECT_NOTE };
    const type = t.kind === "story" ? "STORY" : (p.media_product_type ?? "FEED");
    const r = await get<{ data?: Insight[] }>(ctx, token, "Instagram", `${t.externalId}/insights`, { metric: IG_METRICS[type] ?? IG_METRICS.FEED! });
    const v = insightValues(r.data);
    m.views = v.views ?? null;
    m.reach = v.reach ?? null;
    m.shares = v.shares ?? null;
    if (type === "STORY") m.comments = v.replies ?? null;
    else {
      m.saves = v.saved ?? null;
      m.likes = v.likes ?? m.likes ?? null;
      m.comments = v.comments ?? m.comments ?? null;
    }
    return { id: t.id, metrics: m, status: m.views === null && m.reach === null ? "partial" : "ok", note: m.views === null && m.reach === null ? "Instagram hasn’t shared this post’s views yet." : null };
  } catch (err) {
    return readFromError(err, t, m, "Instagram");
  }
}

export const instagramStats: StatsReader<PageTokens> = {
  async posts(account, tokens, targets, ctx) {
    const reads: StatRead[] = [];
    for (const t of targets) reads.push(await instagramPost(ctx, account, tokens.pageAccessToken, t));
    return { reads };
  },
  async followers(account, tokens, ctx) {
    const r = await get<{ followers_count?: number }>(ctx, tokens.pageAccessToken, "Instagram", account.externalId, { fields: "followers_count" });
    return num(r.followers_count);
  },
};
