import { invalid } from "@posthub/core";
import { calendarItems } from "@posthub/db";
import { route } from "@/server/route";

/** Posts going out (or gone out) between two instants, for the calendar. At most 6 weeks at a time. */
export const GET = route({ permission: "post:write" }, async ({ ctx, req }) => {
  const from = new Date(req.nextUrl.searchParams.get("from") ?? "");
  const to = new Date(req.nextUrl.searchParams.get("to") ?? "");
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw invalid("Give a from and to time");
  if (to.getTime() - from.getTime() > 43 * 86_400_000) throw invalid("Ask for at most 6 weeks at a time");
  return { items: await calendarItems(ctx.workspace.id, from, to) };
});
