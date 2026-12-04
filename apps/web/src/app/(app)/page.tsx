import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, ArrowRight, CalendarDays, CheckCircle2, Hand, Link2Off, ShieldCheck, XCircle } from "lucide-react";
import { PLATFORM_INFO, can, localParts, youtubeQuotaResetsAt, zonedTimeToUtc } from "@posthub/core";
import { aiSpendSince, calendarItems, getWorkspace, listAccounts, needsYou, publishResults, type CalendarItem, type ResultRow } from "@posthub/db";
import { YouTubeQuota } from "@/components/accounts/youtube-quota";
import { NewDraftButton } from "@/components/compose/new-draft-button";
import { PostStatusBadge, postStatusLabel } from "@/components/posts/status";
import { Card, Page, PageHeader } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { cn, formatTime, plural, relativeTime } from "@/lib/utils";
import { youtubeQuotaNow } from "@/server/publish";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Dashboard" };

const sent = (r: ResultRow) => r.published + r.failed + r.check;
const rate = (r: ResultRow) => (sent(r) ? Math.round((r.published / sent(r)) * 100) : null);

export default async function Dashboard() {
  const ctx = await requireContext();
  const ws = ctx.workspace.id;
  const seesPosts = can(ctx.role, "post:write");
  const workspace = await getWorkspace(ws);
  const tz = workspace.settings.timezone;
  const now = new Date();
  const today = localParts(now, tz).date;
  const monthStart = zonedTimeToUtc(`${today.slice(0, 7)}-01`, "00:00", tz);
  const accounts = await listAccounts(ws);
  const hasYouTube = accounts.some((a) => a.platform === "youtube" && !a.isSample);

  const [todo, upcoming, results, spend, quota] = await Promise.all([
    needsYou(ws),
    seesPosts ? calendarItems(ws, now, new Date(now.getTime() + 7 * 86_400_000)) : Promise.resolve([] as CalendarItem[]),
    seesPosts ? publishResults(ws, 30) : null,
    can(ctx.role, "settings:ai") ? aiSpendSince(ws, monthStart) : null,
    hasYouTube ? youtubeQuotaNow().catch(() => null) : null,
  ]);

  // Things to act on, most urgent first; at most 3 of each kind, so many failures can't hide an approval.
  type Todo = { key: string; tone: "err" | "warn" | "accent"; icon: typeof XCircle; text: React.ReactNode; meta?: string; href: string; action: string };
  const firstFew = <T,>(xs: T[], make: (x: T) => Todo, more: (n: number) => Todo): Todo[] => [...xs.slice(0, 3).map(make), ...(xs.length > 3 ? [more(xs.length - 3)] : [])];
  const broken = todo.reconnect.filter((a) => a.status !== "expiring");
  const expiring = todo.reconnect.filter((a) => a.status === "expiring");
  const items: Todo[] = [
    ...firstFew(
      todo.failed,
      (f) => ({ key: `f${f.postId}`, tone: "err", icon: XCircle, text: <><b className="font-semibold">{f.title}</b> failed on {plural(f.failed, "account", "accounts")}</>, meta: relativeTime(f.at) ?? undefined, href: `/posts/${f.postId}`, action: "Retry" }),
      (n) => ({ key: "f+", tone: "err", icon: XCircle, text: <>{plural(n, "more post", "more posts")} failed</>, href: "/posts?tab=attention", action: "See all" }),
    ),
    ...firstFew(
      broken,
      (a) => ({ key: `a${a.id}`, tone: "err", icon: Link2Off, text: <><b className="font-semibold">{a.displayName}</b> ({PLATFORM_INFO[a.platform].name}) needs reconnecting</>, meta: a.reason ?? undefined, href: `/accounts/${a.id}`, action: "Reconnect" }),
      (n) => ({ key: "a+", tone: "err", icon: Link2Off, text: <>{plural(n, "more account needs", "more accounts need")} reconnecting</>, href: "/accounts", action: "See all" }),
    ),
    ...(todo.approvals && can(ctx.role, "post:approve")
      ? [{ key: "appr", tone: "warn" as const, icon: ShieldCheck, text: <>{plural(todo.approvals, "post is", "posts are")} waiting for your approval</>, href: "/approvals", action: "Review" }]
      : []),
    ...firstFew(
      todo.checkNeeded,
      (c) => ({ key: `c${c.postId}`, tone: "warn", icon: AlertTriangle, text: <>Check whether <b className="font-semibold">{c.title}</b> went out on {plural(c.count, "account", "accounts")}</>, meta: relativeTime(c.at) ?? undefined, href: `/posts/${c.postId}`, action: "Check" }),
      (n) => ({ key: "c+", tone: "warn", icon: AlertTriangle, text: <>{plural(n, "more post needs", "more posts need")} a check</>, href: "/posts?tab=attention", action: "See all" }),
    ),
    ...firstFew(
      todo.yourTurn,
      (c) => ({ key: `y${c.postId}`, tone: "accent", icon: Hand, text: <>Your turn: post <b className="font-semibold">{c.title}</b> by hand</>, meta: relativeTime(c.at) ?? undefined, href: `/posts/${c.postId}`, action: "Post it" }),
      (n) => ({ key: "y+", tone: "accent", icon: Hand, text: <>{plural(n, "more post waits", "more posts wait")} for you to post by hand</>, href: "/posts?tab=attention", action: "See all" }),
    ),
    ...firstFew(
      expiring,
      (a) => ({ key: `e${a.id}`, tone: "warn", icon: Link2Off, text: <><b className="font-semibold">{a.displayName}</b> ({PLATFORM_INFO[a.platform].name}) expires soon</>, meta: a.reason ?? undefined, href: `/accounts/${a.id}`, action: "Reconnect" }),
      (n) => ({ key: "e+", tone: "warn", icon: Link2Off, text: <>{plural(n, "more account expires", "more accounts expire")} soon</>, href: "/accounts", action: "See all" }),
    ),
  ];
  const needCount = todo.failed.length + todo.reconnect.length + todo.checkNeeded.length + todo.yourTurn.length + (can(ctx.role, "post:approve") ? todo.approvals : 0);

  // The next 7 days, by day in the workspace's time zone.
  const days = new Map<string, CalendarItem[]>();
  for (const it of upcoming.filter((i) => i.status !== "published")) {
    const d = localParts(new Date(it.at), tz).date;
    days.set(d, [...(days.get(d) ?? []), it]);
  }
  const dayLabel = (d: string) => {
    const tomorrow = localParts(new Date(now.getTime() + 86_400_000), tz).date;
    if (d === today) return "Today";
    if (d === tomorrow) return "Tomorrow";
    return new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  };

  return (
    <Page>
      <PageHeader title="Dashboard" description="What needs you, what goes out next, and how publishing went." actions={seesPosts ? <NewDraftButton /> : undefined} />

      <section aria-labelledby="todo" className="mb-6">
        <Card>
          <h2 id="todo" className="flex items-center gap-2 border-b px-5 py-3.5 font-bold">
            Needs you {needCount > 0 && <span className="num rounded-full bg-err px-1.5 text-xs font-semibold text-white">{needCount}</span>}
          </h2>
          {items.length === 0 ? (
            <p className="flex items-center gap-3 px-5 py-5 text-ink-2">
              <CheckCircle2 className="size-5 text-ok" aria-hidden />
              All clear. Nothing failed, every account is connected, and nothing is waiting on you.
            </p>
          ) : (
            <ul className="divide-y">
              {items.map((t) => (
                <li key={t.key} className="relative flex items-center gap-3 px-5 py-3 hover:bg-sunken/40">
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", t.tone === "err" ? "bg-err-wash text-err" : t.tone === "warn" ? "bg-warn-wash text-warn" : "bg-accent-wash text-accent")}>
                    <t.icon className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{t.text}</span>
                    {t.meta && <span className="block truncate text-sm text-ink-3">{t.meta}</span>}
                  </span>
                  <Link href={t.href} className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-accent after:absolute after:inset-0 hover:underline">
                    {t.action}
                    <ArrowRight className="size-3.5" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        {seesPosts && (
          <section aria-labelledby="next" className="min-w-0">
            <Card>
              <div className="flex items-center justify-between border-b px-5 py-3.5">
                <h2 id="next" className="font-bold">
                  Next 7 days
                </h2>
                <Link href="/calendar?view=week" className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">
                  <CalendarDays className="size-4" aria-hidden />
                  Calendar
                </Link>
              </div>
              {days.size === 0 ? (
                <p className="px-5 py-8 text-center text-ink-2">Nothing planned this week. Schedule a post from a draft and it shows up here.</p>
              ) : (
                <div className="divide-y">
                  {[...days.entries()].map(([d, list]) => (
                    <div key={d} className="px-5 py-3">
                      <p className="mb-1.5 text-xs font-bold tracking-wide text-ink-3 uppercase">{dayLabel(d)}</p>
                      <ul className="flex flex-col">
                        {list.map((it) => (
                          <li key={it.postId} className="relative -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-sunken/60">
                            <span className="num w-16 shrink-0 text-sm text-ink-2">{formatTime(it.at, tz)}</span>
                            <span className="flex shrink-0 items-center gap-1">
                              {it.platforms.map((p) => (
                                <PlatformIcon key={p} platform={p} className="size-4" />
                              ))}
                            </span>
                            <Link href={`/posts/${it.postId}`} className="min-w-0 flex-1 truncate font-medium after:absolute after:inset-0">
                              {it.title}
                            </Link>
                            {it.status !== "scheduled" && (
                              <>
                                <PostStatusBadge status={it.status} className="hidden sm:inline-flex" />
                                <span className="size-2 shrink-0 rounded-full bg-warn sm:hidden" title={postStatusLabel(it.status)} aria-label={postStatusLabel(it.status)} />
                              </>
                            )}
                            <span className="hidden text-sm text-ink-3 sm:inline">{plural(it.accounts.length, "account", "accounts")}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </section>
        )}

        <div className="flex flex-col gap-6">
          {spend && (
            <section aria-labelledby="ai" className="rounded-xl border bg-surface p-5 shadow-card">
              <h2 id="ai" className="text-lg font-semibold">
                AI spend this month
              </h2>
              <p className="num mt-2 text-3xl font-bold tracking-[-0.02em]">
                ${spend.costUsd.toFixed(spend.costUsd < 10 ? 2 : 0)}
              </p>
              <p className="mt-1 text-sm text-ink-2">
                {plural(spend.calls, "AI call", "AI calls")} since the 1st.
                {spend.unpriced > 0 && ` ${plural(spend.unpriced, "call", "calls")} on models without a price (local ones) aren’t counted.`}
              </p>
              <Link href="/settings/ai" className="mt-3 inline-block text-sm font-semibold text-accent hover:underline">
                Usage by model
              </Link>
            </section>
          )}
          {quota && <YouTubeQuota {...quota} resetsAt={youtubeQuotaResetsAt(now).toISOString()} timezone={tz} />}
        </div>
      </div>

      {results && (
        <section aria-labelledby="results" className="mt-6">
          <Card>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-3.5">
              <h2 id="results" className="font-bold">
                Last 30 days
              </h2>
              <p className="text-sm text-ink-2">Whether posts went out. Likes and views stay on each platform.</p>
            </div>
            {sent(results.total) + results.total.canceled === 0 ? (
              <p className="px-5 py-8 text-center text-ink-2">Nothing went out in the last 30 days.</p>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-px border-b bg-rule sm:grid-cols-4">
                  {(
                    [
                      ["Sent", results.total.published, "text-ok"],
                      ["Failed", results.total.failed, results.total.failed ? "text-err" : ""],
                      ["Check needed", results.total.check, results.total.check ? "text-warn" : ""],
                      ["Success rate", rate(results.total) === null ? "–" : `${rate(results.total)}%`, ""],
                    ] as const
                  ).map(([k, v, c]) => (
                    <div key={k} className="bg-surface px-5 py-4">
                      <dt className="text-sm text-ink-2">{k}</dt>
                      <dd className={cn("num mt-1 text-2xl font-bold tracking-[-0.02em]", c)}>{typeof v === "number" ? v.toLocaleString("en-IN") : v}</dd>
                    </div>
                  ))}
                </dl>
                <div className="grid grid-cols-1 lg:grid-cols-2 lg:divide-x">
                  <ResultTable
                    caption="By platform"
                    rows={results.byPlatform.map((r) => ({ key: r.platform, label: <span className="flex items-center gap-2"><PlatformIcon platform={r.platform} />{PLATFORM_INFO[r.platform].name}</span>, r }))}
                  />
                  <ResultTable
                    caption="By account"
                    rows={results.byAccount.slice(0, 10).map((r) => ({
                      key: r.accountId,
                      label: (
                        <Link href={`/accounts/${r.accountId}`} className="flex min-w-0 items-center gap-2 hover:text-accent">
                          <PlatformIcon platform={r.platform} />
                          <span className="truncate">{r.displayName}</span>
                        </Link>
                      ),
                      r,
                    }))}
                  />
                </div>
              </>
            )}
          </Card>
        </section>
      )}
    </Page>
  );
}

function ResultTable({ caption, rows }: { caption: string; rows: Array<{ key: string; label: React.ReactNode; r: ResultRow }> }) {
  return (
    <div className="min-w-0 border-t px-5 py-4 lg:border-t-0">
      <table className="w-full text-sm">
        <caption className="pb-2 text-left text-xs font-bold tracking-wide text-ink-3 uppercase">{caption}</caption>
        <thead className="sr-only">
          <tr>
            <th>Name</th>
            <th>Sent</th>
            <th>Failed</th>
            <th className="max-sm:hidden">Success rate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, r }) => {
            const pct = rate(r);
            return (
              <tr key={key} className="border-t first:border-t-0">
                <td className="max-w-0 py-2 pr-3 font-medium">{label}</td>
                <td className="num w-16 py-2 text-right text-ink-2" title="Sent">
                  {r.published.toLocaleString("en-IN")}
                </td>
                <td className={cn("num w-16 py-2 text-right", r.failed ? "text-err" : "text-ink-3")} title="Failed">
                  {r.failed ? `${r.failed} failed` : "–"}
                </td>
                <td className="w-28 py-2 pl-3 max-sm:hidden">
                  <span className="flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken" aria-hidden>
                      <span className={cn("block h-full rounded-full", pct === null ? "" : pct >= 95 ? "bg-ok" : pct >= 80 ? "bg-warn" : "bg-err")} style={{ width: `${pct ?? 0}%` }} />
                    </span>
                    <span className="num w-9 text-right text-xs text-ink-2">{pct === null ? "–" : `${pct}%`}</span>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
