import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { FOLLOWER_LABEL, type PlatformId } from "@posthub/core";
import { cn, compact, full } from "@/lib/utils";

/**
 * An account's follower count with its last 30 days as a sparkline (counted once a day). The
 * numbers are in the text, so the line needs no hover.
 */
export function FollowersCard({ platform, series, reconnect, accountId, label = FOLLOWER_LABEL[platform] }: { platform: PlatformId; series: Array<{ day: string; followers: number }>; reconnect: boolean; accountId: string; label?: string }) {
  const last = series.at(-1) ?? null;
  const first = series[0] ?? null;
  const change = last && first && series.length > 1 ? last.followers - first.followers : null;
  const W = 240;
  const H = 44;
  const lo = Math.min(...series.map((s) => s.followers));
  const hi = Math.max(...series.map((s) => s.followers));
  const span = hi - lo || 1;
  const pts = series.map((s, i) => [series.length === 1 ? W : (i / (series.length - 1)) * W, H - 4 - ((s.followers - lo) / span) * (H - 8)] as const);

  return (
    <section aria-labelledby="followers-heading" className="rounded-xl border bg-surface p-5 shadow-card">
      <h2 id="followers-heading" className="text-lg font-semibold">
        {label}
      </h2>
      {last ? (
        <>
          <p className="mt-1 text-3xl font-bold tracking-[-0.02em]" title={full(last.followers)}>
            {compact(last.followers)}
          </p>
          <p className={cn("text-sm", change === null || change === 0 ? "text-ink-2" : change > 0 ? "text-ok" : "text-err")}>
            {change === null ? "First count today. Change shows from tomorrow." : `${change > 0 ? "+" : ""}${full(change)} in ${series.length - 1 === 1 ? "1 day" : `${series.length - 1} days`}`}
          </p>
          {series.length > 1 && (
            <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 h-11 w-full" preserveAspectRatio="none" aria-hidden>
              <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke="var(--ph-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          )}
        </>
      ) : (
        <p className="mt-1 text-sm text-ink-2">Counted once a day. The first count shows within the hour.</p>
      )}
      {reconnect && (
        <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-warn-wash px-3 py-2 text-sm text-warn">
          <RefreshCw className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>Reconnect this account (under Connection) to see its views and reach: it was connected before PostHub asked for them.</span>
        </p>
      )}
      <Link href={`/analytics?accountId=${accountId}`} className="mt-3 inline-block text-sm font-semibold text-accent hover:underline">
        See its posts’ numbers
      </Link>
    </section>
  );
}
