import type { Metadata } from "next";
import Link from "next/link";
import { FileText } from "lucide-react";
import { can } from "@posthub/core";
import { listDrafts } from "@posthub/db";
import { NewDraftButton } from "@/components/compose/new-draft-button";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { relativeTime } from "@/lib/utils";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Drafts" };

export default async function DraftsPage() {
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Drafts" />
        <Notice>Your role can&apos;t write posts.</Notice>
      </Page>
    );
  }
  const drafts = await listDrafts(ctx.workspace.id);
  return (
    <Page>
      <PageHeader title="Drafts" description="Posts being written. Once scheduled, a post moves to Posts." actions={drafts.length > 0 && <NewDraftButton />} />
      {drafts.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <FileText className="size-5" aria-hidden />
          </span>
          <p className="mt-4 text-lg font-semibold">No drafts yet</p>
          <p className="mt-1 max-w-md text-ink-2">Write a short brief, and the AI drafts the post for every platform you pick. You review every word before anything goes out.</p>
          <div className="mt-6">
            <NewDraftButton />
          </div>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y">
            {drafts.map((d) => (
              <li key={d.id} className="relative flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 hover:bg-sunken/40">
                <div className="min-w-0 flex-1">
                  <Link href={`/compose/${d.id}`} className="block truncate font-semibold text-ink after:absolute after:inset-0 focus-visible:outline-none">
                    {d.title || d.topic || "Untitled draft"}
                  </Link>
                  {d.title && d.topic && d.topic !== d.title && <p className="truncate text-sm text-ink-2">{d.topic}</p>}
                  {(d.returnedNote || d.retryOf) && (
                    <p className="mt-1 flex items-center gap-2 text-sm">
                      {d.returnedNote && <span className="inline-flex h-6 items-center rounded-full bg-warn-wash px-2.5 text-xs font-medium text-warn">Sent back</span>}
                      {d.retryOf && <span className="inline-flex h-6 items-center rounded-full bg-err-wash px-2.5 text-xs font-medium text-err">Retry of a failed post</span>}
                      {d.returnedNote && <span className="truncate text-ink-2">{d.returnedNote.note}</span>}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1.5" aria-label={`${d.platforms.length} platforms`}>
                  {d.platforms.map((p) => (
                    <PlatformIcon key={p} platform={p} title={p} />
                  ))}
                  {d.platforms.length === 0 && <span className="text-sm text-ink-3">No platforms</span>}
                </div>
                <span className="w-36 text-right text-sm whitespace-nowrap text-ink-2">Edited {relativeTime(d.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
