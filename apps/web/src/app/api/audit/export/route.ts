import { getWorkspace, listAudit } from "@posthub/db";
import { auditDetails, auditLabel } from "@/lib/audit";
import { auditQueryFrom } from "@/lib/audit-query";
import { route } from "@/server/route";

const cell = (v: string) => {
  // Quote every cell; a leading = + - @ is neutralised so spreadsheets don't run it as a formula.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** The audit log as CSV (owners), with the page's filters, newest first, up to 10,000 rows. */
export const GET = route({ permission: "audit:read", rateLimit: { name: "audit-export", limit: 10, windowSec: 60 } }, async ({ ctx, req }) => {
  const ws = await getWorkspace(ctx.workspace.id);
  const q = auditQueryFrom(req.nextUrl.searchParams, ws.settings.timezone);
  delete q.before;
  const rows: string[] = [["When (UTC)", "Who", "What", "Action", "Target type", "Target id", "Details", "Request id"].map(cell).join(",")];
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const { entries, next } = await listAudit(ctx.workspace.id, { ...q, before, limit: 1000 });
    for (const e of entries) {
      rows.push([e.at, e.actor?.name ?? "PostHub", auditLabel(e.action), e.action, e.targetType, e.targetId ?? "", auditDetails(e.meta), e.correlationId ?? ""].map(cell).join(","));
    }
    if (!next) break;
    before = next;
  }
  const day = new Date().toISOString().slice(0, 10);
  return new Response(rows.join("\r\n") + "\r\n", {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="posthub-audit-${day}.csv"`, "cache-control": "no-store" },
  });
});
