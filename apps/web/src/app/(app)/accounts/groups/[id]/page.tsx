import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppError, can } from "@posthub/core";
import { getGroup, listAccounts } from "@posthub/db";
import { GroupForm } from "@/components/accounts/group-form";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Group" };

export default async function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireContext();
  const group = await getGroup(ctx.workspace.id, id).catch((err) => {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  });
  const accounts = await listAccounts(ctx.workspace.id);
  const canEdit = can(ctx.role, "group:manage");
  return (
    <Page>
      <PageHeader parent={{ href: "/accounts/groups", label: "Groups" }} title={group.name} description={group.description || undefined} />
      {!canEdit && <Notice className="mb-6">You can view this group. Only owners and editors can change it.</Notice>}
      <GroupForm group={group} accounts={accounts} disabled={!canEdit} />
    </Page>
  );
}
