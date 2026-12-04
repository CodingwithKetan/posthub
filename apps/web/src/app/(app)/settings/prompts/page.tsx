import type { Metadata } from "next";
import { can } from "@posthub/core";
import { TEMPLATES, TEMPLATE_KEYS } from "@posthub/ai/browser";
import { latestTemplates } from "@posthub/db";
import { PromptEditor, type TemplateSummary } from "@/components/settings/prompt-editor";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Prompt templates" };

export default async function PromptsPage() {
  const ctx = await requireContext();
  const canEdit = can(ctx.role, "settings:ai");
  return (
    <Page>
      <PageHeader title="Settings" description="The instructions sent to the AI. Every save is a new version you can roll back to." />
      <SettingsTabs role={ctx.role} />
      {canEdit ? <PromptEditor templates={await summaries(ctx.workspace.id)} /> : <Notice>Only owners can view and edit prompt templates.</Notice>}
    </Page>
  );
}

async function summaries(workspaceId: string): Promise<TemplateSummary[]> {
  const stored = await latestTemplates(workspaceId);
  return TEMPLATE_KEYS.map((key) => {
    const def = TEMPLATES[key];
    const s = stored[key];
    return {
      key,
      name: def.name,
      description: def.description,
      variables: def.variables,
      defaultBody: def.body,
      body: s?.body ?? def.body,
      version: s?.version ?? 0,
      versions: s?.versions ?? 0,
      updatedAt: s?.createdAt ?? null,
      isDefault: !s || s.body === def.body,
    };
  });
}
