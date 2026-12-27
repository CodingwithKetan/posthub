import type { Metadata } from "next";
import Link from "next/link";
import { FileDown } from "lucide-react";
import { PLATFORMS, can, forbidden, localParts, previousMonth } from "@posthub/core";
import { AnalyticsFilters } from "@/components/analytics/filters";
import { DailyChart } from "@/components/analytics/daily-chart";
import { AccountsTable, ByPlatform, Kpis, TopPosts } from "@/components/analytics/parts";
import { Button } from "@/components/ui/button";
import { Card, Page, PageHeader } from "@/components/ui/misc";
import { loadAnalytics } from "@/server/analytics";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Analytics" };

/** The last 12 months, newest first, for the month picker. */
function monthOptions(tz: string) {
  const out: Array<{ value: string; label: string }> = [];
  let m = localParts(new Date(), tz).date.slice(0, 7);
  for (let i = 0; i < 12; i++) {
    out.push({ value: m, label: new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`)) });
    m = previousMonth(m);
  }
  return out;
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireContext();
  if (!can(ctx.role, "analytics:read")) throw forbidden();
  const raw = await searchParams;
  const v = await loadAnalytics(ctx, raw);
  const real = v.accounts.filter((a) => !a.isSample);
  const qs = new URLSearchParams(Object.entries(raw).flatMap(([k, x]) => (typeof x === "string" && x ? [[k, x]] : []))).toString();

  return (
    <Page>
      <PageHeader
        title="Analytics"
        description={
          <>
            How your posts did, read back from each platform. <span className="text-ink-3">{v.period.label}{v.scope ? ` · ${v.scope}` : ""}</span>
          </>
        }
        actions={
          <Button asChild variant="secondary">
            <Link href={`/reports/analytics${qs ? `?${qs}` : ""}`}>
              <FileDown className="size-4" aria-hidden />
              Report
            </Link>
          </Button>
        }
      />

      <AnalyticsFilters
        months={monthOptions(v.timezone)}
        groups={v.groups.map((g) => ({ value: g.id, label: g.name }))}
        platforms={PLATFORMS.filter((p) => real.some((a) => a.platform === p))}
        accounts={real.map((a) => ({ value: a.id, label: a.displayName, platform: a.platform, groupIds: v.groups.filter((g) => g.accountIds.includes(a.id)).map((g) => g.id) }))}
      />

      {real.length === 0 ? (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-lg font-semibold">Connect an account to see its numbers</h2>
          <p className="mx-auto mt-1 max-w-md text-ink-2">PostHub reads views, likes, comments and followers back from each platform after a post goes out, and counts clicks on its links.</p>
          <Button asChild className="mt-4">
            <Link href="/accounts/connect">Connect account</Link>
          </Button>
        </Card>
      ) : (
        <>
          <Kpis now={v.data.totals} before={v.previousTotals} vs={v.previous.label} />

          <Card className="mt-6 p-5">
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-bold">Day by day</h2>
              <p className="text-xs text-ink-3">Views and engagements count on the day a post went out; clicks on the day of the click.</p>
            </div>
            <div className="mt-3">
              <DailyChart days={v.data.days} />
            </div>
          </Card>

          <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
            <Card>
              <h2 className="border-b px-5 py-3.5 font-bold">Top posts</h2>
              <TopPosts posts={v.data.topPosts} timezone={v.timezone} />
            </Card>
            <Card>
              <h2 className="border-b px-5 py-3.5 font-bold">By platform</h2>
              <ByPlatform rows={v.data.byPlatform} />
            </Card>
          </div>

          <Card className="mt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-3.5">
              <h2 className="font-bold">Accounts</h2>
              <p className="text-xs text-ink-3">Followers are counted once a day.</p>
            </div>
            <AccountsTable rows={v.data.accounts} />
          </Card>

          <p className="mt-6 text-sm text-ink-3">
            Numbers are read from each platform 1 hour, 1 day, 3 days, 7 days and 30 days after a post goes out (Stories at 1 and 20 hours). Medium shares no numbers; WhatsApp’s come from its delivery and read receipts.
            Clicks from link previews and bots aren’t counted.
          </p>
        </>
      )}
    </Page>
  );
}
