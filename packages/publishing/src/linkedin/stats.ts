/**
 * LinkedIn numbers. Both need an app approved for the Community Management API (LINKEDIN_PAGES):
 * the self-serve "Share on LinkedIn" app gets no post numbers.
 *
 * Company Pages: organizationalEntityShareStatistics gives a post's lifetime impressions, unique
 * impressions, clicks, likes, comments and shares (rw_organization_admin, Page admins only). Posts
 * with no activity are left out of the answer: they count as 0. networkSizes gives followers.
 *
 * Profiles: memberCreatorPostAnalytics answers one number per call (r_member_postAnalytics), so
 * PostHub reads four: impressions, reactions, comments and reshares. memberFollowersCount gives
 * followers (r_member_profileAnalytics).
 *
 * A post's URN is urn:li:share:… or urn:li:ugcPost:…; each kind is asked for under its own name.
 */
import type { Metrics } from "@posthub/core";
import type { DueStat } from "@posthub/db";
import { PublishError, type AdapterContext, type LinkedInConfig } from "../adapter";
import { encUrn, liCall, linkedinConfig } from "./api";
import { linkedinAuthor } from "./adapter";
import type { LinkedInTokens } from "./oauth";
import { RECONNECT_NOTE, num, type StatRead, type StatsAccount, type StatsReader } from "../stats/types";

type ShareStats = { share?: string; ugcPost?: string; totalShareStatistics?: Record<string, unknown> };
type CreatorMetric = { count?: number; metricType?: string | Record<string, string> };

const NEEDS_CM = "LinkedIn shares post numbers only with apps approved for its Community Management API (LINKEDIN_PAGES).";
const PROFILE_METRICS: Array<[string, keyof Metrics]> = [
  ["IMPRESSION", "views"],
  ["REACTION", "likes"],
  ["COMMENT", "comments"],
  ["RESHARE", "shares"],
];

const kindOf = (urn: string) => (urn.startsWith("urn:li:ugcPost:") ? "ugcPosts" : "shares");

async function pageStats(cfg: LinkedInConfig, ctx: AdapterContext, a: StatsAccount, token: string, targets: DueStat[]): Promise<StatRead[]> {
  const org = linkedinAuthor(a);
  const out: StatRead[] = [];
  for (const kind of ["shares", "ugcPosts"] as const) {
    const group = targets.filter((t) => kindOf(t.externalId) === kind);
    for (let i = 0; i < group.length; i += 20) {
      const chunk = group.slice(i, i + 20);
      const path = `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encUrn(org)}&${kind}=List(${chunk.map((t) => encUrn(t.externalId)).join(",")})`;
      const r = await liCall<{ elements?: ShareStats[] }>(cfg, ctx.fetch, token, { method: "GET", path, timeoutMs: 20_000 });
      const byUrn = new Map((r.body?.elements ?? []).map((e) => [e.share ?? e.ugcPost ?? "", e.totalShareStatistics ?? {}]));
      for (const t of chunk) {
        const s = byUrn.get(t.externalId) ?? {};
        out.push({
          id: t.id,
          status: "ok",
          metrics: {
            views: num(s.impressionCount) ?? 0,
            reach: num(s.uniqueImpressionsCount) ?? 0,
            clicks: num(s.clickCount) ?? 0,
            // LinkedIn's like count can dip below zero (unlikes of older likes).
            likes: Math.max(0, num(s.likeCount) ?? 0),
            comments: num(s.commentCount) ?? 0,
            shares: num(s.shareCount) ?? 0,
          },
        });
      }
    }
  }
  return out;
}

const metricName = (m: CreatorMetric["metricType"]) => (typeof m === "string" ? m : m ? Object.values(m)[0] : undefined);

async function profileStats(cfg: LinkedInConfig, ctx: AdapterContext, token: string, targets: DueStat[]): Promise<StatRead[]> {
  const out: StatRead[] = [];
  for (const t of targets) {
    const entity = `(${t.externalId.startsWith("urn:li:ugcPost:") ? "ugc" : "share"}:${encUrn(t.externalId)})`;
    const m: Partial<Metrics> = {};
    for (const [queryType, key] of PROFILE_METRICS) {
      const r = await liCall<{ elements?: CreatorMetric[] }>(cfg, ctx.fetch, token, {
        method: "GET",
        path: `/rest/memberCreatorPostAnalytics?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`,
        timeoutMs: 20_000,
      });
      m[key] = (r.body?.elements ?? []).filter((e) => !e.metricType || metricName(e.metricType) === queryType).reduce((n, e) => n + (num(e.count) ?? 0), 0);
    }
    out.push({ id: t.id, metrics: m, status: "ok" });
  }
  return out;
}

const hasScope = (a: StatsAccount, s: string) => a.scopes.length === 0 || a.scopes.includes(s);

export const linkedinStats: StatsReader<LinkedInTokens> = {
  async posts(account, tokens, targets, ctx) {
    const cfg = linkedinConfig(ctx);
    const all = (status: StatRead["status"], note: string) => ({ reads: targets.map((t) => ({ id: t.id, metrics: {}, status, note })) });
    if (!cfg.pages) return all("unavailable", NEEDS_CM);
    const isPage = account.platformMeta.kind === "organization";
    if (!hasScope(account, isPage ? "rw_organization_admin" : "r_member_postAnalytics")) return all("partial", RECONNECT_NOTE);
    try {
      return { reads: isPage ? await pageStats(cfg, ctx, account, tokens.accessToken, targets) : await profileStats(cfg, ctx, tokens.accessToken, targets) };
    } catch (err) {
      if (err instanceof PublishError && err.code === "no_rights") {
        return all("partial", isPage ? "Only a Page admin’s sign-in can read this Page’s numbers. Reconnect as an admin." : RECONNECT_NOTE);
      }
      throw err;
    }
  },

  async followers(account, tokens, ctx) {
    const cfg = linkedinConfig(ctx);
    if (!cfg.pages) return null;
    if (account.platformMeta.kind === "organization") {
      const r = await liCall<{ firstDegreeSize?: number }>(cfg, ctx.fetch, tokens.accessToken, {
        method: "GET",
        path: `/rest/networkSizes/${encUrn(linkedinAuthor(account))}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`,
        timeoutMs: 20_000,
      });
      return num(r.body?.firstDegreeSize);
    }
    if (!hasScope(account, "r_member_profileAnalytics")) return null;
    const r = await liCall<{ elements?: Array<{ memberFollowersCount?: number }> }>(cfg, ctx.fetch, tokens.accessToken, { method: "GET", path: "/rest/memberFollowersCount?q=me", timeoutMs: 20_000 });
    return num(r.body?.elements?.[0]?.memberFollowersCount);
  },
};
