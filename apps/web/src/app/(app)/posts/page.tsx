import type { Metadata } from "next";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { can, type JobStatus } from "@posthub/core";
import { countPostsByTab, listPosts, POST_TABS, type PostSummaryDTO, type PostTab } from "@posthub/db";
import { NewDraftButton } from "@/components/compose/new-draft-button";
import { PostStatusBadge } from "@/components/posts/status";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { cn, formatDateTime, relativeTime } from "@/lib/utils";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Posts" };

const TABS: Array<{ id: PostTab; label: string; empty: [string, string] }> = [
  { id: "upcoming", label: "Upcoming", empty: ["Nothing scheduled", "Open a draft and choose Publish or schedule. Scheduled posts wait here until they go out."] },
  { id: "attention", label: "Needs attention", empty: ["All clear", "Posts that failed, went out to only some accounts, or need a check show up here."] },
  { id: "published", label: "Published", empty: ["Nothing published yet", "Posts that went out to every account they were meant for show up here."] },
  { id: "all", label: "All", empty: ["No posts yet", "Open a draft and choose Publish or schedule."] },
];

/** "2 of 3 sent", from the per-status job counts. */
function progress(counts: Partial<Record<JobStatus, number>>): string | null {
  const total = Object.entries(counts).reduce((n, [s, c]) => (s === "canceled" ? n : n + (c ?? 0)), 0);
  if (total <= 1) return null;
  return `${counts.published ?? 0} of ${total} sent`;
}

function when(p: PostSummaryDTO): string {
  if (p.status === "published" || p.status === "partially_published" || p.status === "failed" || p.status === "canceled") {
    return `${p.status === "canceled" ? "Canceled" : "Finished"} ${relativeTime(p.updatedAt)}`;
  }
  const at = p.nextRunAt ?? p.scheduledAt;
  if (!at) return `Created ${relativeTime(p.createdAt)}`;
  return new Date(at).getTime() <= Date.now() + 60_000 ? "Going out now" : formatDateTime(at, p.timezone);
}

export default async function PostsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Posts" />
        <Notice>Your role can&apos;t see posts.</Notice>
      </Page>
    );
  }
  const raw = (await searchParams).tab ?? "upcoming";
  const tab = (raw in POST_TABS ? raw : "upcoming") as PostTab;
  const [posts, counts] = await Promise.all([listPosts(ctx.workspace.id, tab), countPostsByTab(ctx.workspace.id)]);
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <Page>
      <PageHeader title="Posts" description="Everything scheduled, going out, or already sent, with how it went on each account." actions={<NewDraftButton />} />

      <nav aria-label="Post status" className="mb-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-sunken p-1">
        {TABS.map((t) => {
          const n = t.id === "all" ? null : counts[t.id];
          return (
            <Link
              key={t.id}
              href={`/posts?tab=${t.id}`}
              aria-current={t.id === tab ? "page" : undefined}
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-semibold whitespace-nowrap transition-colors",
                t.id === tab ? "bg-surface text-ink shadow-card" : "text-ink-2 hover:text-ink",
              )}
            >
              {t.label}
              {n !== null && n > 0 && (
                <span className={cn("num rounded-full px-1.5 text-xs", t.id === "attention" ? "bg-err text-white" : "text-ink-3")}>{n}</span>
              )}
            </Link>
          );
        })}
      </nav>

      {posts.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <CalendarClock className="size-5" aria-hidden />
          </span>
          <p className="mt-4 text-lg font-semibold">{current.empty[0]}</p>
          <p className="mt-1 max-w-md text-ink-2">{current.empty[1]}</p>
          {tab !== "attention" && (
            <Link href="/drafts" className="mt-6 text-sm font-semibold text-accent hover:underline">
              Go to drafts
            </Link>
          )}
        </Card>
      ) : (
        <Card>
          <ul className="divide-y">
            {posts.map((p) => {
              const prog = progress(p.counts);
              return (
                <li key={p.id} className="relative flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 hover:bg-sunken/40">
                  <div className="min-w-0 flex-1">
                    <Link href={`/posts/${p.id}`} className="block truncate font-semibold text-ink after:absolute after:inset-0 focus-visible:outline-none">
                      {p.title || "Untitled post"}
                    </Link>
                    <p className="mt-0.5 flex items-center gap-2 text-sm text-ink-2">
                      <PostStatusBadge status={p.status} />
                      {prog && <span className="num">{prog}</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5" aria-label={`${p.platforms.length} platforms`}>
                    {p.platforms.map((pl) => (
                      <PlatformIcon key={pl} platform={pl} title={pl} />
                    ))}
                  </div>
                  <span className="w-44 text-right text-sm whitespace-nowrap text-ink-2">{when(p)}</span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </Page>
  );
}
