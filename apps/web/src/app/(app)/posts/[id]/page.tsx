import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppError, can, getAt, type WhatsAppTemplateDef } from "@posthub/core";
import { getAccountsMeta, getPost, getWorkspace, listMediaAssets, postStatsFor } from "@posthub/db";
import { PostResults } from "@/components/analytics/post-results";
import { PostDetail } from "@/components/posts/post-detail";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Post" };

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Post" />
        <Notice>Your role can&apos;t see posts.</Notice>
      </Page>
    );
  }
  const ws = ctx.workspace.id;
  const { post, jobs, whatsapp } = await getPost(ws, id).catch((err) => {
    if (err instanceof AppError && (err.code === "not_found" || err.code === "invalid")) notFound();
    throw err;
  });
  const [workspace, stats] = await Promise.all([getWorkspace(ws), can(ctx.role, "analytics:read") ? postStatsFor(ws, id) : []]);
  const names = Object.fromEntries(jobs.filter((j) => j.account).map((j) => [j.accountId, { name: j.account!.displayName, platform: j.platform }]));
  const mediaIds = ((post.package.media ?? []) as Array<{ assetId?: string }>).map((m) => m.assetId).filter((x): x is string => !!x);
  const assets = mediaIds.length ? await listMediaAssets(ws, mediaIds) : [];
  // The WhatsApp preview needs the template's text, kept with the number it was synced from.
  let waTemplate: WhatsAppTemplateDef | null = null;
  const chosen = getAt(post.package, "/platformOverrides/whatsapp/template") as { name?: string; language?: string } | undefined;
  const waAccounts = [...new Set(jobs.filter((j) => j.platform === "whatsapp").map((j) => j.accountId))];
  if (chosen?.name && waAccounts.length) {
    const meta = await getAccountsMeta(ws, waAccounts);
    for (const m of Object.values(meta)) {
      waTemplate ??= ((m.templates ?? []) as WhatsAppTemplateDef[]).find((t) => t.name === chosen.name && t.language === chosen.language) ?? null;
    }
  }

  return (
    <Page>
      <PostDetail
        post={post}
        jobs={jobs}
        whatsapp={whatsapp}
        waTemplate={waTemplate}
        canSeeContacts={can(ctx.role, "contact:manage")}
        assets={assets}
        brand={ctx.workspace.name}
        canPublish={can(ctx.role, "post:publish")}
        canApprove={can(ctx.role, "post:approve")}
        utm={workspace.settings.utm}
        workspaceTz={workspace.settings.timezone}
        results={stats.length ? <PostResults postId={post.id} rows={stats} names={names} /> : undefined}
      />
    </Page>
  );
}
