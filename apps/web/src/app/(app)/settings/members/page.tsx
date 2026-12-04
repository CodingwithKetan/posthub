import type { Metadata } from "next";
import { can } from "@posthub/core";
import { listMembers } from "@posthub/db";
import { MembersManager } from "@/components/settings/members-manager";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Members" };

export default async function MembersPage() {
  const ctx = await requireContext();
  const members = await listMembers(ctx.workspace.id);
  return (
    <Page>
      <PageHeader title="Settings" description="People who can work in this workspace and what each of them can do." />
      <SettingsTabs role={ctx.role} />
      <MembersManager members={members} currentUserId={ctx.user.id} canManage={can(ctx.role, "member:manage")} />
    </Page>
  );
}
