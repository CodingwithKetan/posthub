import { ACCOUNT_STATUSES, PLATFORMS } from "@posthub/core";
import { listAccounts } from "@posthub/db";
import { z } from "zod";
import { route } from "@/server/route";

const Filter = z.object({
  platform: z.enum(PLATFORMS).optional(),
  status: z.enum(ACCOUNT_STATUSES).optional(),
  label: z.string().max(32).optional(),
  groupId: z.string().max(24).optional(),
  q: z.string().max(100).optional(),
});

export const GET = route({ permission: "account:read" }, async ({ req, ctx }) => {
  const filter = Filter.parse(Object.fromEntries(req.nextUrl.searchParams));
  return { accounts: await listAccounts(ctx.workspace.id, filter) };
});
