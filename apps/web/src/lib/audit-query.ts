import { zonedTimeToUtc } from "@posthub/core";
import type { AuditQuery } from "@posthub/db";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Audit filters from a query string; dates are whole days in the workspace's time zone. */
export function auditQueryFrom(sp: URLSearchParams | Record<string, string | undefined>, tz: string): AuditQuery & { fromDate?: string; toDate?: string } {
  const get = (k: string) => (sp instanceof URLSearchParams ? sp.get(k) : sp[k]) ?? undefined;
  const from = get("from");
  const to = get("to");
  const q: AuditQuery & { fromDate?: string; toDate?: string } = {};
  const area = get("area");
  if (area) q.area = area.slice(0, 40);
  const actor = get("actor");
  if (actor) q.actorId = actor;
  const target = get("target");
  if (target) q.targetId = target.slice(0, 64);
  if (from && DATE.test(from)) {
    q.from = zonedTimeToUtc(from, "00:00", tz);
    q.fromDate = from;
  }
  if (to && DATE.test(to)) {
    const [y, m, d] = to.split("-").map(Number) as [number, number, number];
    const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    q.to = zonedTimeToUtc(next, "00:00", tz);
    q.toDate = to;
  }
  const before = get("before");
  if (before) q.before = before;
  return q;
}
