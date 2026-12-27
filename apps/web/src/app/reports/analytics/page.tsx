import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { can, forbidden } from "@posthub/core";
import { DailyChart } from "@/components/analytics/daily-chart";
import { AccountsTable, ByPlatform, Kpis, TopPosts } from "@/components/analytics/parts";
import { PrintButton } from "@/components/analytics/print-button";
import { LogoMark } from "@/components/ui/logo";
import { loadAnalytics } from "@/server/analytics";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Analytics report" };

/**
 * The analytics page as a document for a client: same numbers and filters, laid out for A4.
 * "Download PDF" is the browser's own print-to-PDF, so nothing is rendered on the server.
 */
export default async function AnalyticsReport({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireContext();
  if (!can(ctx.role, "analytics:read")) throw forbidden();
  const raw = await searchParams;
  const v = await loadAnalytics(ctx, raw);
  const qs = new URLSearchParams(Object.entries(raw).flatMap(([k, x]) => (typeof x === "string" && x ? [[k, x]] : []))).toString();
  const day = (d: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const made = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: v.timezone }).format(new Date());

  return (
    <div className="min-h-dvh bg-canvas print:bg-white">
      <style>{`@page { size: A4; margin: 12mm; } @media print { html, body { background: #fff !important; } .report-card { break-inside: avoid; box-shadow: none; } }`}</style>
      <div className="sticky top-0 z-10 border-b bg-surface/95 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-6 py-3">
          <Link href={`/analytics${qs ? `?${qs}` : ""}`} className="inline-flex items-center gap-0.5 text-sm font-semibold text-ink-2 hover:text-ink">
            <ChevronLeft className="size-4" aria-hidden />
            Analytics
          </Link>
          <div className="flex items-center gap-3">
            <p className="text-sm text-ink-3 max-sm:hidden">Choose “Save as PDF” in the print window.</p>
            <PrintButton />
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-4xl px-6 py-8 print:max-w-none print:p-0">
        <header className="mb-6 flex items-start justify-between gap-6 border-b pb-5">
          <div>
            <p className="text-sm font-semibold text-accent">{v.workspaceName}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-[-0.02em]">{v.scope ? `${v.scope}: performance report` : "Performance report"}</h1>
            <p className="mt-1 text-ink-2">
              {day(v.period.first)} – {day(v.period.last)} <span className="text-ink-3">({v.period.label})</span>
            </p>
          </div>
          <LogoMark className="size-8 shrink-0" />
        </header>

        <section className="report-card">
          <Kpis now={v.data.totals} before={v.previousTotals} vs={v.previous.label} />
        </section>

        <section className="report-card mt-6 rounded-xl border bg-surface p-5 shadow-card">
          <h2 className="font-bold">Views by day</h2>
          <p className="mb-3 text-xs text-ink-3">Counted on the day each post went out.</p>
          <DailyChart days={v.data.days} metrics={["views"]} interactive={false} />
        </section>

        <section className="report-card mt-6 rounded-xl border bg-surface p-5 shadow-card">
          <h2 className="font-bold">Link clicks by day</h2>
          <p className="mb-3 text-xs text-ink-3">Clicks on PostHub short links, on the day of the click. Link previews and bots aren’t counted.</p>
          <DailyChart days={v.data.days} metrics={["linkClicks"]} interactive={false} />
        </section>

        <section className="report-card mt-6 overflow-hidden rounded-xl border bg-surface shadow-card">
          <h2 className="border-b px-5 py-3.5 font-bold">Top posts</h2>
          <TopPosts posts={v.data.topPosts} timezone={v.timezone} linkPosts={false} />
        </section>

        <section className="report-card mt-6 overflow-hidden rounded-xl border bg-surface shadow-card">
          <h2 className="border-b px-5 py-3.5 font-bold">By platform</h2>
          <ByPlatform rows={v.data.byPlatform} />
        </section>

        <section className="report-card mt-6 overflow-hidden rounded-xl border bg-surface shadow-card">
          <h2 className="border-b px-5 py-3.5 font-bold">Accounts</h2>
          <AccountsTable rows={v.data.accounts} linkAccounts={false} />
        </section>

        <footer className="mt-6 text-xs text-ink-3">
          Made with PostHub on {made}. Numbers come from each platform and may change as they update them. Medium shares no numbers; WhatsApp’s come from its delivery and read receipts.
        </footer>
      </main>
    </div>
  );
}
