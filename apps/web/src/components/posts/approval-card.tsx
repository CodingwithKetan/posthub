"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Loader2, MessageSquare, ShieldCheck } from "lucide-react";
import type { UtmSettings, WhatsAppTemplateDef } from "@posthub/core";
import type { MediaAssetDTO, PostDTO, PublishJobDTO } from "@posthub/db";
import { Comments } from "./comments";
import { PreviewCard, SendBack } from "./post-detail";
import { Button } from "@/components/ui/button";
import { Card, Notice } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/utils";

/** One post in the approvals queue: what it says, where and when it goes, and approve / send back. */
export function ApprovalCard({
  post,
  jobs,
  assets,
  waTemplate,
  submittedBy,
  commentCount,
  brand,
  canApprove,
  utm,
  timezone,
}: {
  post: PostDTO;
  jobs: PublishJobDTO[];
  assets: MediaAssetDTO[];
  waTemplate: WhatsAppTemplateDef | null;
  submittedBy: string;
  commentCount: number;
  brand: string;
  canApprove: boolean;
  utm: UtmSettings;
  timezone: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [talk, setTalk] = useState(false);
  const waiting = jobs.filter((j) => j.status === "awaiting_approval");
  const first = waiting.reduce<string | null>((m, j) => (!m || j.runAt < m ? j.runAt : m), null);
  const late = first !== null && new Date(first).getTime() < Date.now();

  async function approve() {
    setBusy(true);
    setError(null);
    const r = await api(`/api/posts/${post.id}/approve`, { method: "POST" });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    router.refresh();
  }

  return (
    <Card className="grid grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4 p-5">
        <div>
          <Link href={`/posts/${post.id}`} className="group inline-flex items-center gap-1 text-lg font-bold tracking-[-0.01em] hover:text-accent">
            {post.title || "Untitled post"}
            <ArrowUpRight className="size-4 text-ink-3 group-hover:text-accent" aria-hidden />
          </Link>
          <p className="mt-0.5 text-sm text-ink-2">
            Submitted by {submittedBy} {relativeTime(post.createdAt)}
          </p>
        </div>

        <div>
          <p className="mb-1.5 text-xs font-bold tracking-wide text-ink-3 uppercase">Goes out</p>
          <ul className="flex flex-col divide-y rounded-lg border">
            {waiting.map((j) => (
              <li key={j.id} className="flex items-center gap-2.5 px-3 py-2 text-sm">
                <PlatformIcon platform={j.platform} />
                <span className="min-w-0 flex-1 truncate font-medium">{j.account?.displayName ?? "Removed account"}</span>
                <span className="num text-ink-2">{formatDateTime(j.publishAt ?? j.runAt, timezone)}</span>
              </li>
            ))}
          </ul>
          {late && <p className="mt-2 text-sm text-warn">Its time has passed. Approving sends it right away (accounts keep their spacing).</p>}
        </div>

        {error && <Notice tone="err">{error}</Notice>}

        <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-4">
          {canApprove ? (
            <>
              <Button variant="primary" disabled={busy} onClick={approve}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : <ShieldCheck aria-hidden />}
                Approve
              </Button>
              <SendBack postId={post.id} onDone={() => router.refresh()} />
            </>
          ) : (
            <p className="text-sm text-ink-2">Waiting for an approver.</p>
          )}
          <Button variant="ghost" className="ml-auto" aria-expanded={talk} onClick={() => setTalk((t) => !t)}>
            <MessageSquare aria-hidden />
            {talk ? "Hide comments" : "Comments"}
            {!talk && commentCount > 0 && <span className="num rounded-full bg-accent-wash px-1.5 text-xs text-accent">{commentCount}</span>}
          </Button>
        </div>
        {talk && <Comments postId={post.id} compact />}
      </div>
      <div className="border-t bg-sunken/40 p-5 lg:border-t-0 lg:border-l">
        <PreviewCard post={post} assets={assets} brand={brand} waTemplate={waTemplate} utm={utm} heading="Preview" footnote={false} />
      </div>
    </Card>
  );
}
