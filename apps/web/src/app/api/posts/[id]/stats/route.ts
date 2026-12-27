import { postStatsFor, refreshPostStatsNow } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** A post's numbers, account by account. */
export const GET = route<undefined, Params>({ permission: "analytics:read" }, async ({ ctx, params }) => ({ stats: await postStatsFor(ctx.workspace.id, params.id) }));

/**
 * "Refresh": the worker reads this post's numbers at its next round (within a minute). Limited,
 * so a busy page can't spend the platforms' rate limits.
 */
export const POST = route<undefined, Params>({ permission: "analytics:read", rateLimit: { name: "stats-refresh", limit: 6, windowSec: 3600 } }, async ({ ctx, params }) => ({
  queued: await refreshPostStatsNow(ctx.workspace.id, params.id),
}));
