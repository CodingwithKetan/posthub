import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppError, MembersQuery, can, isTelegramGroup } from "@posthub/core";
import { getAccount, getAccountsMeta, listTelegramMembers } from "@posthub/db";
import { membersConfigured } from "@posthub/publishing";
import { GroupMembers } from "@/components/members/group-members";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Group members" };

type Search = { q?: string; role?: string; page?: string };

export default async function GroupMembersPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await requireContext();
  const account = await getAccount(ctx.workspace.id, id).catch((err) => {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  });
  const header = <PageHeader parent={{ href: `/accounts/${account.id}`, label: account.displayName }} title="Group members" description={`${account.displayName}${account.handle ? ` · ${account.handle}` : ""} · Telegram group`} />;
  if (!can(ctx.role, "audience:read")) {
    return (
      <Page>
        {header}
        <Notice>Only workspace owners can see a group’s members: it’s people’s names and usernames.</Notice>
      </Page>
    );
  }
  const meta = (await getAccountsMeta(ctx.workspace.id, [account.id]))[account.id] ?? {};
  if (account.platform !== "telegram" || !isTelegramGroup(meta.chatType)) notFound();
  const q = MembersQuery.safeParse(sp);
  const result = await listTelegramMembers(ctx.workspace.id, account.id, q.success ? q.data : MembersQuery.parse({}));
  return (
    <Page>
      {header}
      <GroupMembers
        accountId={account.id}
        botUsername={(meta.botUsername as string | null | undefined) ?? null}
        configured={membersConfigured()}
        isSample={account.isSample}
        q={q.success ? q.data.q : ""}
        role={q.success ? (q.data.role ?? null) : null}
        result={result}
      />
    </Page>
  );
}
