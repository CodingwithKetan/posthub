import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { PLATFORM_INFO, type PlatformId } from "@posthub/core";
import type { AccountRow, AnalyticsTotals, TopPost } from "@posthub/db";
import { PlatformIcon } from "@/components/ui/platform";
import { cn, compact, full } from "@/lib/utils";

/** Change against the period before, as a signed percentage. Null when there's nothing to compare. */
function delta(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before === 0) return null;
  return Math.round(((now - before) / before) * 100);
}

function Tile({ label, value, hint, change, vs }: { label: string; value: string; hint?: string; change?: number | null; vs: string }) {
  return (
    // Tiles grow to fill each row, so an odd count never leaves an empty cell (5 across, 2 on a phone).
    <div className="grow basis-32 bg-surface px-5 py-4">
      <dt className="text-sm text-ink-2">{label}</dt>
      <dd className="mt-1 text-2xl font-bold tracking-[-0.02em]">{value}</dd>
      {change !== undefined && change !== null ? (
        <dd className={cn("mt-1 inline-flex items-center gap-0.5 text-xs font-semibold", change >= 0 ? "text-ok" : "text-err")} title={`Compared with ${vs}`}>
          {change >= 0 ? <ArrowUpRight className="size-3.5" aria-hidden /> : <ArrowDownRight className="size-3.5" aria-hidden />}
          {change >= 0 ? "+" : ""}
          {change}% <span className="font-normal text-ink-3">vs {vs}</span>
        </dd>
      ) : (
        hint && <dd className="mt-1 text-xs text-ink-3">{hint}</dd>
      )}
    </div>
  );
}

/** The headline numbers, each against the period before. */
export function Kpis({ now, before, vs }: { now: AnalyticsTotals; before: AnalyticsTotals; vs: string }) {
  const followerHint = now.followerChange === null ? "Counted daily" : `${now.followerChange >= 0 ? "+" : ""}${full(now.followerChange)} in this period`;
  return (
    <dl className="flex flex-wrap gap-px overflow-hidden rounded-xl border bg-rule shadow-card">
      <Tile label="Posts" value={full(now.posts)} change={delta(now.posts, before.posts)} vs={vs} hint="Published" />
      <Tile label="Views" value={compact(now.metrics.views)} change={delta(now.metrics.views, before.metrics.views)} vs={vs} hint="Where the platform shares them" />
      <Tile label="Engagements" value={compact(now.engagements)} change={delta(now.engagements, before.engagements)} vs={vs} hint="Likes, comments, shares, saves" />
      <Tile label="Link clicks" value={compact(now.linkClicks)} change={delta(now.linkClicks, before.linkClicks)} vs={vs} hint="On PostHub short links" />
      <Tile label="Followers" value={compact(now.followers)} hint={followerHint} vs={vs} />
    </dl>
  );
}

const Num = ({ v, className }: { v: number | null; className?: string }) => <td className={cn("num px-3 py-2.5 text-right whitespace-nowrap", v === null && "text-ink-3", className)}>{compact(v)}</td>;

export function TopPosts({ posts, timezone, linkPosts = true }: { posts: TopPost[]; timezone: string; linkPosts?: boolean }) {
  if (!posts.length) return <p className="px-5 py-8 text-center text-ink-2">No posts went out in this period.</p>;
  const date = (iso: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: timezone }).format(new Date(iso));
  return (
    <table className="w-full table-fixed text-sm">
      <thead className="text-left text-xs font-semibold text-ink-2">
        <tr className="border-b">
          <th className="py-2 pr-3 pl-5">Post</th>
          <th className="w-20 px-3 py-2 text-right">Views</th>
          <th className="w-28 px-3 py-2 text-right max-sm:hidden">Engagements</th>
          <th className="w-20 py-2 pr-5 pl-3 text-right">Clicks</th>
        </tr>
      </thead>
      <tbody>
        {posts.map((p) => (
          <tr key={p.postId} className="relative border-t first:border-t-0 hover:bg-sunken/40">
            <td className="max-w-0 py-2.5 pr-3 pl-5">
              {linkPosts ? (
                <Link href={`/posts/${p.postId}`} className="block truncate font-medium after:absolute after:inset-0 hover:text-accent">
                  {p.title}
                </Link>
              ) : (
                <span className="block truncate font-medium">{p.title}</span>
              )}
              <span className="mt-0.5 flex items-center gap-1.5 text-xs whitespace-nowrap text-ink-3">
                {p.platforms.map((pl) => (
                  <PlatformIcon key={pl} platform={pl} className="size-3.5" />
                ))}
                {date(p.publishedAt)}
              </span>
            </td>
            <Num v={p.metrics.views} />
            <Num v={p.engagements} className="max-sm:hidden" />
            <Num v={p.linkClicks} className="pr-5" />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ByPlatform({ rows }: { rows: Array<{ platform: PlatformId; posts: number; metrics: { views: number | null }; engagements: number | null; linkClicks: number | null }> }) {
  if (!rows.length) return <p className="px-5 py-8 text-center text-ink-2">Nothing to compare yet.</p>;
  // Views: the one number every platform shares (WhatsApp's are its read receipts).
  const most = Math.max(1, ...rows.map((r) => r.metrics.views ?? 0));
  return (
    <ul className="divide-y">
      {rows.map((r) => (
        <li key={r.platform} className="px-5 py-3">
          <div className="flex items-center gap-2">
            <PlatformIcon platform={r.platform} />
            <span className="flex-1 font-medium">{PLATFORM_INFO[r.platform].name}</span>
            <span className="text-sm text-ink-2">{r.posts === 1 ? "1 post" : `${r.posts} posts`}</span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-accent-wash" aria-hidden>
              <span className="block h-full rounded-full bg-accent" style={{ width: `${((r.metrics.views ?? 0) / most) * 100}%` }} />
            </span>
            <span className="num w-40 text-right text-xs text-ink-2">
              {[r.metrics.views !== null && `${compact(r.metrics.views)} views`, r.engagements !== null && `${compact(r.engagements)} eng.`].filter(Boolean).join(" · ") || "No numbers"}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AccountsTable({ rows, linkAccounts = true }: { rows: AccountRow[]; linkAccounts?: boolean }) {
  if (!rows.length) return <p className="px-5 py-8 text-center text-ink-2">No accounts match these filters.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm">
        <thead className="text-left text-xs font-semibold text-ink-2">
          <tr className="border-b">
            <th className="py-2 pr-3 pl-5">Account</th>
            <th className="px-3 py-2 text-right">Posts</th>
            <th className="px-3 py-2 text-right">Views</th>
            <th className="px-3 py-2 text-right">Engagements</th>
            <th className="px-3 py-2 text-right">Clicks</th>
            <th className="py-2 pr-5 pl-3 text-right">Followers</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.accountId} className="border-t align-top first:border-t-0">
              <td className="py-2.5 pr-3 pl-5">
                <span className="flex items-center gap-2">
                  <PlatformIcon platform={a.platform} />
                  {linkAccounts ? (
                    <Link href={`/accounts/${a.accountId}`} className="truncate font-medium hover:text-accent">
                      {a.displayName}
                    </Link>
                  ) : (
                    <span className="truncate font-medium">{a.displayName}</span>
                  )}
                </span>
                {a.notes.length > 0 && (
                  <span className="mt-1 flex items-start gap-1 text-xs text-ink-2">
                    <Info className="mt-0.5 size-3 shrink-0 text-ink-3" aria-hidden />
                    {a.notes[0]}
                  </span>
                )}
              </td>
              <td className="num px-3 py-2.5 text-right">{a.posts}</td>
              <Num v={a.metrics.views} />
              <Num v={a.engagements} />
              <Num v={a.linkClicks} />
              <td className="num py-2.5 pr-5 pl-3 text-right whitespace-nowrap">
                {compact(a.followers)}
                {a.followerChange !== null && a.followerChange !== 0 && (
                  <span className={cn("ml-1.5 text-xs font-semibold", a.followerChange > 0 ? "text-ok" : "text-err")}>
                    {a.followerChange > 0 ? "+" : ""}
                    {compact(a.followerChange)}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
