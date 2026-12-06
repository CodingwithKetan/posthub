import { MembersQuery, invalid } from "@posthub/core";
import { listTelegramMembers, startMembersRead } from "@posthub/db";
import { enqueueMembersRead, membersConfigured } from "@posthub/publishing";
import { route } from "@/server/route";

type Params = { id: string };

/**
 * The member list of one of the workspace's own Telegram groups (owners only: it's personal data).
 * GET: a page of the last finished read, with search. POST: read the list again now.
 */
export const GET = route<undefined, Params>({ permission: "audience:read" }, async ({ req, ctx, params }) => {
  const parsed = MembersQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) throw invalid("Check the search and page number.");
  return listTelegramMembers(ctx.workspace.id, params.id, parsed.data);
});

export const POST = route<undefined, Params>(
  { permission: "audience:read", rateLimit: { name: "members-read", limit: 6, windowSec: 600 } },
  async ({ ctx, params }) => {
    if (!membersConfigured()) throw invalid("Member lists aren’t set up on this server yet: set TELEGRAM_API_ID and TELEGRAM_API_HASH (see docs/platforms/telegram-members.md).");
    const runId = await startMembersRead(ctx.workspace.id, params.id, ctx.user.id);
    await enqueueMembersRead({ workspaceId: ctx.workspace.id, accountId: params.id, runId });
    return { started: true, runId };
  },
);
