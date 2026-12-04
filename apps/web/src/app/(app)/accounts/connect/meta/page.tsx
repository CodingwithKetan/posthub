import type { Metadata } from "next";
import Link from "next/link";
import { AppError, can } from "@posthub/core";
import { getPendingConnection, getWorkspace, listAccounts } from "@posthub/db";
import type { MetaTarget } from "@posthub/publishing";
import { MetaPicker } from "@/components/accounts/meta-picker";
import { Button } from "@/components/ui/button";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";
import { formatTime } from "@/lib/utils";

export const metadata: Metadata = { title: "Choose accounts" };

export default async function MetaConnectPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const ctx = await requireContext();
  const { p } = await searchParams;
  const header = <PageHeader parent={{ href: "/accounts", label: "Accounts" }} title="Choose what to add" description="These are the Pages your Facebook login manages, with the Instagram accounts linked to them." />;
  if (!can(ctx.role, "account:manage")) {
    return (
      <Page className="max-w-3xl">
        {header}
        <Notice>Your role can’t connect accounts.</Notice>
      </Page>
    );
  }
  const pending = await getPendingConnection(ctx.workspace.id, ctx.user.id, p ?? "").catch((err) => {
    if (err instanceof AppError && err.code === "not_found") return null;
    throw err;
  });
  if (!pending) {
    return (
      <Page className="max-w-3xl">
        {header}
        <Notice tone="warn" title="This sign-in has expired" action={<Button asChild size="sm"><Link href="/accounts">Back to accounts</Link></Button>}>
          A Facebook sign-in is kept for 15 minutes. Start again from Connect account.
        </Notice>
      </Page>
    );
  }
  const [existing, workspace] = await Promise.all([listAccounts(ctx.workspace.id), getWorkspace(ctx.workspace.id)]);
  // Formatted here, in the workspace's zone, so the server and browser render the same text.
  const keptUntil = formatTime(pending.expiresAt, workspace.settings.timezone);
  const connected = existing.filter((a) => a.platform === "facebook" || a.platform === "instagram").map((a) => `${a.platform}:${a.externalId}`);
  return (
    <Page className="max-w-3xl">
      {header}
      <MetaPicker pendingId={pending.id} targets={pending.choices as unknown as MetaTarget[]} connected={connected} keptUntil={keptUntil} />
    </Page>
  );
}
