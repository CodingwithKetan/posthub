import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { can, getAt, type WhatsAppTemplateDef } from "@posthub/core";
import { approvalQueue, commentCounts, getAccountsMeta, getPost, getWorkspace, listMediaAssets } from "@posthub/db";
import { ApprovalCard } from "@/components/posts/approval-card";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Approvals" };

export default async function ApprovalsPage() {
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Approvals" />
        <Notice>Your role can&apos;t see posts.</Notice>
      </Page>
    );
  }
  const ws = ctx.workspace.id;
  const [workspace, queue] = await Promise.all([getWorkspace(ws), approvalQueue(ws)]);
  const canApprove = can(ctx.role, "post:approve");
  const comments = await commentCounts(ws, queue.map((q) => q.postId));
  const posts = await Promise.all(
    queue.map(async (q) => {
      const { post, jobs } = await getPost(ws, q.postId);
      const ids = ((post.package.media ?? []) as Array<{ assetId?: string }>).map((m) => m.assetId).filter((x): x is string => !!x);
      const assets = ids.length ? await listMediaAssets(ws, ids) : [];
      let waTemplate: WhatsAppTemplateDef | null = null;
      const chosen = getAt(post.package, "/platformOverrides/whatsapp/template") as { name?: string; language?: string } | undefined;
      const wa = [...new Set(jobs.filter((j) => j.platform === "whatsapp").map((j) => j.accountId))];
      if (chosen?.name && wa.length) {
        for (const m of Object.values(await getAccountsMeta(ws, wa))) {
          waTemplate ??= ((m.templates ?? []) as WhatsAppTemplateDef[]).find((t) => t.name === chosen.name && t.language === chosen.language) ?? null;
        }
      }
      return { ...q, post, jobs, assets, waTemplate };
    }),
  );

  return (
    <Page>
      <PageHeader
        title="Approvals"
        description={
          workspace.settings.requireApproval
            ? canApprove
              ? "Posts waiting for your OK, soonest first. Read each preview, then approve or send it back with a note."
              : "Your posts waiting for an approver. They can approve them or send them back with a note."
            : "Approval is off in this workspace, so posts go out without waiting. Owners can turn it on in Workspace settings."
        }
      />
      {posts.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-ok-wash text-ok">
            <ShieldCheck className="size-5" aria-hidden />
          </span>
          <p className="mt-4 text-lg font-semibold">Nothing waiting</p>
          <p className="mt-1 max-w-md text-ink-2">Posts submitted for approval show up here until someone approves them or sends them back.</p>
          <Link href="/calendar" className="mt-6 text-sm font-semibold text-accent hover:underline">
            Open the calendar
          </Link>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {posts.map((p) => (
            <ApprovalCard
              key={p.postId}
              post={p.post}
              jobs={p.jobs}
              assets={p.assets}
              waTemplate={p.waTemplate}
              submittedBy={p.submittedBy}
              commentCount={comments[p.postId] ?? 0}
              brand={ctx.workspace.name}
              canApprove={canApprove}
              utm={workspace.settings.utm}
              timezone={workspace.settings.timezone}
            />
          ))}
        </div>
      )}
    </Page>
  );
}
