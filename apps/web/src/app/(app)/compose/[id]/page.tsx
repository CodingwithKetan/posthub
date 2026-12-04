import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppError, can } from "@posthub/core";
import { getAiSettings, getDraft, getWorkspace, latestGenerationForDraft, listAccounts, listAiConnections, listBrandVoices, listGroups, type GenerationDTO } from "@posthub/db";
import { Composer } from "@/components/compose/composer";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Compose" };

export default async function ComposePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Compose" />
        <Notice>Your role can&apos;t write posts.</Notice>
      </Page>
    );
  }
  const ws = ctx.workspace.id;
  const draft = await getDraft(ws, id).catch((err) => {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  });
  // A scheduled draft is locked; its post is where it lives now.
  if (draft.postId) redirect(`/posts/${draft.postId}`);
  const [voices, connections, aiSettings, workspace, last, accounts, groups] = await Promise.all([
    listBrandVoices(ws),
    listAiConnections(ws),
    getAiSettings(ws),
    getWorkspace(ws),
    latestGenerationForDraft(ws, id),
    listAccounts(ws),
    listGroups(ws),
  ]);

  // A generation the editor never received (the tab closed while it ran) is offered for review.
  const pending: GenerationDTO | null = last?.status === "succeeded" && last.output && last.id !== draft.seenGenerationId ? last : null;

  return (
    <Page className="max-w-7xl">
      <Composer
        draft={draft}
        voices={voices}
        connections={connections}
        aiSettings={aiSettings}
        altPolicy={workspace.settings.altTextPolicy}
        stripsMetadata={workspace.settings.stripMediaMetadata}
        brand={workspace.name}
        isOwner={can(ctx.role, "settings:ai")}
        pendingGeneration={pending}
        accounts={accounts}
        groups={groups}
        publishSettings={{
          timezone: workspace.settings.timezone,
          requireApproval: workspace.settings.requireApproval,
          jitterMinutes: workspace.settings.jitterMinutes,
          requireAiReview: workspace.settings.requireAiReview,
          utm: workspace.settings.utm,
        }}
        canPublish={can(ctx.role, "post:publish")}
        canApprove={can(ctx.role, "post:approve")}
      />
    </Page>
  );
}
