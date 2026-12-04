import type { Metadata } from "next";
import Link from "next/link";
import { Layers, Plus } from "lucide-react";
import { can } from "@posthub/core";
import { listAccounts, listGroups } from "@posthub/db";
import { GroupCard } from "@/components/accounts/group-card";
import { Button } from "@/components/ui/button";
import { Card, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Account groups" };

export default async function GroupsPage() {
  const ctx = await requireContext();
  const [groups, accounts] = await Promise.all([listGroups(ctx.workspace.id), listAccounts(ctx.workspace.id)]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const canEdit = can(ctx.role, "group:manage");

  const newButton = canEdit && accounts.length > 0 && (
    <Button asChild variant="primary">
      <Link href="/accounts/groups/new">
        <Plus aria-hidden />
        New group
      </Link>
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title="Groups"
        description="Saved sets of accounts. Pick “Client A, all channels” in one click when you publish."
        actions={groups.length > 0 && newButton}
      />
      {groups.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-14 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <Layers className="size-6" aria-hidden />
          </span>
          <h2 className="mt-5 text-xl font-bold tracking-[-0.02em]">Group the accounts you post to together</h2>
          <p className="mt-2 max-w-md text-ink-2">
            {accounts.length === 0
              ? "Connect a few accounts first. Then bundle them by client or brand here."
              : "Bundle accounts by client or brand, then choose the whole set at once when you publish."}
          </p>
          {accounts.length === 0 ? (
            <Button asChild variant="secondary" size="lg" className="mt-6">
              <Link href="/accounts">Go to accounts</Link>
            </Button>
          ) : (
            newButton && <div className="mt-6">{newButton}</div>
          )}
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <GroupCard
              key={g.id}
              group={g}
              members={g.accountIds.map((id) => byId.get(id)).filter((a) => a !== undefined)}
              canEdit={canEdit}
            />
          ))}
        </div>
      )}
    </Page>
  );
}
