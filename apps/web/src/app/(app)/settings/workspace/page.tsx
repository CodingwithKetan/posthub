import type { Metadata } from "next";
import { can } from "@posthub/core";
import { getWorkspace } from "@posthub/db";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { WorkspaceForm } from "@/components/settings/workspace-form";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Workspace settings" };

export default async function WorkspaceSettingsPage() {
  const ctx = await requireContext();
  const workspace = await getWorkspace(ctx.workspace.id);
  const canEdit = can(ctx.role, "workspace:manage");
  return (
    <Page>
      <PageHeader title="Settings" description="Rules that apply to every post published from this workspace." />
      <SettingsTabs role={ctx.role} />
      {!canEdit && <Notice className="mb-4">Only owners can change workspace settings.</Notice>}
      <WorkspaceForm workspace={workspace} disabled={!canEdit} />
    </Page>
  );
}
