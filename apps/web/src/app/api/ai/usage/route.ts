import { usageSummary } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "settings:ai" }, async ({ ctx, req }) => {
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get("days")) || 30));
  return usageSummary(ctx.workspace.id, days);
});
