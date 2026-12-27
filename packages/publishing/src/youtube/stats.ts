/**
 * YouTube numbers: videos.list (statistics) for up to 50 videos per call, and channels.list for
 * subscribers. Each costs 1 quota unit and goes through the quota meter. youtube.readonly, which
 * PostHub already asks for, covers both.
 */
import { YOUTUBE_COST } from "@posthub/core";
import { PublishError } from "../adapter";
import type { YouTubeTokens } from "./oauth";
import { ytCall } from "./api";
import { num, type StatRead, type StatsReader } from "../stats/types";

type VideoStats = { id: string; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } };

export const youtubeStats: StatsReader<YouTubeTokens> = {
  async posts(_account, tokens, targets, ctx) {
    const reads: StatRead[] = [];
    for (let i = 0; i < targets.length; i += 50) {
      const chunk = targets.slice(i, i + 50);
      const r = await ytCall<{ items?: VideoStats[] }>(ctx, tokens.accessToken, {
        method: "GET",
        path: "/youtube/v3/videos",
        query: { part: "statistics", id: chunk.map((t) => t.externalId).join(","), maxResults: 50 },
        cost: YOUTUBE_COST.read,
        timeoutMs: 20_000,
      }).catch((err) => {
        if (err instanceof PublishError && err.errorClass === "permanent" && err.code !== "token_rejected") return { error: err } as const;
        throw err;
      });
      if ("error" in r) {
        for (const t of chunk) reads.push({ id: t.id, metrics: {}, status: "error", note: r.error.message });
        continue;
      }
      const byId = new Map((r?.items ?? []).map((v) => [v.id, v]));
      for (const t of chunk) {
        const v = byId.get(t.externalId);
        // YouTube leaves out a video it can't find (deleted, or no longer this channel's).
        if (!v) {
          reads.push({ id: t.id, metrics: {}, status: "unavailable", note: "YouTube can’t find this video any more: it was deleted or made unavailable.", final: true });
          continue;
        }
        const s = v.statistics ?? {};
        reads.push({ id: t.id, metrics: { views: num(s.viewCount), likes: num(s.likeCount), comments: num(s.commentCount) }, status: "ok" });
      }
    }
    return { reads };
  },

  async followers(account, tokens, ctx) {
    const r = await ytCall<{ items?: Array<{ id: string; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }> }>(ctx, tokens.accessToken, {
      method: "GET",
      path: "/youtube/v3/channels",
      query: { part: "statistics", id: account.externalId },
      cost: YOUTUBE_COST.read,
      timeoutMs: 20_000,
    });
    const s = r?.items?.[0]?.statistics;
    // A channel that hides its count: YouTube won't say, even to its owner through the API.
    if (!s || s.hiddenSubscriberCount) return null;
    return num(s.subscriberCount);
  },
};
