import "server-only";
import { AnalyticsQuery, PLATFORM_INFO, daysBetween, localParts, monthDays, previousMonth, zonedTimeToUtc } from "@posthub/core";
import { analyticsFor, getWorkspace, listAccounts, listGroups, type AccountDTO, type AccountGroupDTO, type Analytics, type AnalyticsTotals } from "@posthub/db";
import type { WorkspaceContext } from "./session";

const PERIOD_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export type Period = { first: string; last: string; label: string; from: Date; to: Date };

/** The period's local days (first..last, inclusive) and the same length just before it. */
export function resolvePeriod(q: AnalyticsQuery, tz: string, now = new Date()): { current: Period; previous: Period } {
  const today = localParts(now, tz).date;
  const make = (first: string, last: string, label: string): Period => ({ first, last, label, from: zonedTimeToUtc(first, "00:00", tz), to: zonedTimeToUtc(addDays(last, 1), "00:00", tz) });
  const monthLabel = (m: string) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
  if (q.period === "month") {
    const month = q.month && q.month <= today.slice(0, 7) ? q.month : today.slice(0, 7);
    const [first, end] = monthDays(month);
    const last = end > today ? today : end;
    const prev = previousMonth(month);
    const [pFirst, pLast] = monthDays(prev);
    return { current: make(first, last, monthLabel(month)), previous: make(pFirst, pLast, monthLabel(prev)) };
  }
  const n = PERIOD_DAYS[q.period];
  const first = addDays(today, -(n - 1));
  return { current: make(first, today, `Last ${n} days`), previous: make(addDays(first, -n), addDays(first, -1), `the ${n} days before`) };
}

export function parseAnalyticsQuery(raw: Record<string, string | string[] | undefined>): AnalyticsQuery {
  const flat = Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (typeof v === "string" && v ? [[k, v]] : [])));
  const r = AnalyticsQuery.safeParse(flat);
  return r.success ? r.data : AnalyticsQuery.parse({});
}

export type AnalyticsView = {
  query: AnalyticsQuery;
  period: Period;
  previous: Period;
  timezone: string;
  workspaceName: string;
  data: Analytics;
  previousTotals: AnalyticsTotals;
  accounts: AccountDTO[];
  groups: AccountGroupDTO[];
  /** What the filters narrowed to, in words ("Facebook · Kulhad Cafe"). Null: everything. */
  scope: string | null;
};

/** Everything the analytics page and the report show for these search params. */
export async function loadAnalytics(ctx: WorkspaceContext, raw: Record<string, string | string[] | undefined>): Promise<AnalyticsView> {
  const ws = ctx.workspace.id;
  const query = parseAnalyticsQuery(raw);
  const [workspace, accounts, groups] = await Promise.all([getWorkspace(ws), listAccounts(ws), listGroups(ws)]);
  const tz = workspace.settings.timezone;
  const { current, previous } = resolvePeriod(query, tz);

  // Filters narrow the accounts: a client (group), a platform, one account.
  let ids: string[] | undefined;
  const words: string[] = [];
  const group = query.groupId ? groups.find((g) => g.id === query.groupId) : undefined;
  if (group) {
    ids = group.accountIds;
    words.push(group.name);
  }
  if (query.platform) {
    const onPlatform = accounts.filter((a) => a.platform === query.platform).map((a) => a.id);
    ids = ids ? ids.filter((id) => onPlatform.includes(id)) : onPlatform;
    words.push(PLATFORM_INFO[query.platform].name);
  }
  const one = query.accountId ? accounts.find((a) => a.id === query.accountId) : undefined;
  if (one) {
    ids = ids ? ids.filter((id) => id === one.id) : [one.id];
    words.push(one.displayName);
  }

  const filter = (p: Period) => ({ from: p.from, to: p.to, firstDay: p.first, lastDay: p.last, timezone: tz, accountIds: ids });
  const [data, prev] = await Promise.all([analyticsFor(ws, filter(current), daysBetween(current.first, current.last)), analyticsFor(ws, filter(previous), [])]);
  return { query, period: current, previous, timezone: tz, workspaceName: workspace.name, data, previousTotals: prev.totals, accounts, groups, scope: words.length ? words.join(" · ") : null };
}
