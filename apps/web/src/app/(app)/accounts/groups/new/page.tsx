import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { can } from "@posthub/core";
import { listAccounts } from "@posthub/db";
import { GroupForm } from "@/components/accounts/group-form";
import { Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "New group" };

export default async function NewGroupPage() {
  const ctx = await requireContext();
  if (!can(ctx.role, "group:manage")) redirect("/accounts/groups");
  const accounts = await listAccounts(ctx.workspace.id);
  return (
    <Page>
      <PageHeader
        parent={{ href: "/accounts/groups", label: "Groups" }}
        title="New group"
        description="Name the set, then pick its accounts. You can change both later."
      />
      <GroupForm accounts={accounts} disabled={false} />
    </Page>
  );
}
