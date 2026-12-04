import type { Metadata } from "next";
import Link from "next/link";
import { AppError, can } from "@posthub/core";
import { getPendingConnection, getWorkspace, listAccounts } from "@posthub/db";
import type { LinkedInTarget } from "@posthub/publishing";
import { LinkedInPicker } from "@/components/accounts/linkedin-picker";
import { Button } from "@/components/ui/button";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";
import { formatTime } from "@/lib/utils";

export const metadata: Metadata = { title: "Choose LinkedIn accounts" };

export default async function LinkedInConnectPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const ctx = await requireContext();
  const { p } = await searchParams;
  const header = <PageHeader parent={{ href: "/accounts", label: "Accounts" }} title="Choose what to add" description="Your LinkedIn profile, and the Company Pages you can post to." />;
  if (!can(ctx.role, "account:manage")) {
    return (
      <Page className="max-w-3xl">
        {header}
        <Notice>Your role can’t connect accounts.</Notice>
      </Page>
    );
  }
  const pending = await getPendingConnection(ctx.workspace.id, ctx.user.id, p ?? "", "linkedin").catch((err) => {
    if (err instanceof AppError && err.code === "not_found") return null;
    throw err;
  });
  if (!pending) {
    return (
      <Page className="max-w-3xl">
        {header}
        <Notice tone="warn" title="This sign-in has expired" action={<Button asChild size="sm"><Link href="/accounts">Back to accounts</Link></Button>}>
          A LinkedIn sign-in is kept for 15 minutes. Start again from Connect account.
        </Notice>
      </Page>
    );
  }
  const [existing, workspace] = await Promise.all([listAccounts(ctx.workspace.id), getWorkspace(ctx.workspace.id)]);
  const keptUntil = formatTime(pending.expiresAt, workspace.settings.timezone);
  const choices = pending.choices as unknown as Array<LinkedInTarget | { kind: "note"; note: string }>;
  const targets = choices.filter((c): c is LinkedInTarget => c.kind !== "note");
  const note = choices.find((c): c is { kind: "note"; note: string } => c.kind === "note")?.note ?? null;
  const connected = existing.filter((a) => a.platform === "linkedin").map((a) => `${a.linkedinKind ?? "person"}:${a.externalId}`);
  return (
    <Page className="max-w-3xl">
      {header}
      <LinkedInPicker pendingId={pending.id} targets={targets} pagesNote={note} connected={connected} keptUntil={keptUntil} />
    </Page>
  );
}
