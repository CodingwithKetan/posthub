import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { ACCOUNT_STATUSES, PLATFORMS, PLATFORM_INFO, can, type AccountStatus, type PlatformId } from "@posthub/core";
import { listAccountLabels, listAccounts, listGroups, type AccountDTO, type AccountFilter } from "@posthub/db";
import { AccountCard } from "@/components/accounts/account-card";
import { AccountToolbar } from "@/components/accounts/account-toolbar";
import { ConnectDialog } from "@/components/accounts/connect-dialog";
import { Button } from "@/components/ui/button";
import { Card, Notice, Page, PageHeader } from "@/components/ui/misc";
import { PlatformTile } from "@/components/ui/platform";
import { requireContext } from "@/server/session";
import { plural } from "@/lib/utils";

export const metadata: Metadata = { title: "Accounts" };

type Search = { q?: string; platform?: string; status?: string; label?: string; group?: string; connect_error?: string };

function toFilter(s: Search): AccountFilter {
  const f: AccountFilter = {};
  if (s.q?.trim()) f.q = s.q.trim().slice(0, 100);
  if (PLATFORMS.includes(s.platform as PlatformId)) f.platform = s.platform as PlatformId;
  if (s.status === "attention") f.statuses = ["expiring", "expired", "error"];
  else if (ACCOUNT_STATUSES.includes(s.status as AccountStatus)) f.status = s.status as AccountStatus;
  if (s.label) f.label = s.label.slice(0, 32);
  if (s.group) f.groupId = s.group;
  return f;
}

// Broken first, then expiring.
const URGENCY: Record<AccountStatus, number> = { error: 0, expired: 1, expiring: 2, active: 3 };

export default async function AccountsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const ctx = await requireContext();
  const search = await searchParams;
  const filter = toFilter(search);
  const connectError = search.connect_error?.slice(0, 400) ?? null;
  const [accounts, all, groups, labels] = await Promise.all([
    listAccounts(ctx.workspace.id, filter),
    listAccounts(ctx.workspace.id),
    listGroups(ctx.workspace.id),
    listAccountLabels(ctx.workspace.id),
  ]);
  const canManage = can(ctx.role, "account:manage");

  const platformCounts = PLATFORMS.map((p) => [p, all.filter((a) => a.platform === p).length] as [PlatformId, number]).filter(
    ([, n]) => n > 0,
  );
  const attention = accounts.filter((a) => a.status !== "active").sort((a, b) => URGENCY[a.status] - URGENCY[b.status]);
  const healthy = accounts.filter((a) => a.status === "active");
  const hasSamples = all.some((a) => a.isSample);

  const connectButton = canManage && (
    <ConnectDialog>
      <Button variant="primary">
        <Plus aria-hidden />
        Connect account
      </Button>
    </ConnectDialog>
  );

  return (
    <Page>
      <PageHeader
        title="Accounts"
        description={
          all.length === 0
            ? "The pages, channels and profiles you publish to."
            : `${plural(all.length, "account", "accounts")} on ${plural(platformCounts.length, "platform", "platforms")}`
        }
        actions={connectButton}
      />
      {connectError && (
        <Notice tone="err" title="Couldn’t connect" className="mb-6">
          {connectError}
        </Notice>
      )}

      {all.length === 0 ? (
        <EmptyState canManage={canManage} />
      ) : (
        <div className="flex flex-col gap-8">
          {hasSamples && (
            <Notice title="You’re looking at sample accounts">
              These come from the development seed. Their tokens are fake, so they can’t publish.
            </Notice>
          )}
          {attention.length > 0 && (
            <section aria-labelledby="attention-heading">
              <div className="mb-3 flex items-center gap-2">
                <h2 id="attention-heading" className="text-lg font-bold tracking-[-0.01em]">Needs attention</h2>
                <span className="num grid h-6 min-w-6 place-items-center rounded-full bg-err-wash px-2 text-xs font-semibold text-err">
                  {attention.length}
                </span>
              </div>
              <p className="-mt-2 mb-4 text-ink-2">Posts to these accounts will fail until they’re reconnected.</p>
              <CardGrid accounts={attention} canManage={canManage} />
            </section>
          )}

          <AccountToolbar
            platformCounts={platformCounts}
            total={all.length}
            labels={labels.filter((l) => l !== "sample")}
            groups={groups.map((g) => ({ id: g.id, name: g.name }))}
          />

          {accounts.length === 0 ? (
            <Card className="px-6 py-12 text-center">
              <p className="font-semibold">No accounts match these filters</p>
              <p className="mt-1 text-ink-2">Try a different search or clear the filters.</p>
            </Card>
          ) : (
            <>
              {filter.platform && (
                <Notice title={`About ${PLATFORM_INFO[filter.platform].name}`}>{PLATFORM_INFO[filter.platform].constraint}</Notice>
              )}
              {healthy.length === 0 ? (
                <p className="text-ink-2">Every account in this view needs attention. They’re listed above.</p>
              ) : (
                <CardGrid accounts={healthy} canManage={canManage} />
              )}
            </>
          )}
        </div>
      )}
    </Page>
  );
}

function CardGrid({ accounts, canManage }: { accounts: AccountDTO[]; canManage: boolean }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {accounts.map((a) => (
        <AccountCard key={a.id} account={a} canManage={canManage} />
      ))}
    </div>
  );
}

function EmptyState({ canManage }: { canManage: boolean }) {
  return (
    <Card className="flex flex-col items-center px-6 py-14 text-center">
      <div className="flex -space-x-1.5">
        {PLATFORMS.map((p) => (
          <span key={p} className="rounded-xl ring-4 ring-surface">
            <PlatformTile platform={p} size="lg" />
          </span>
        ))}
      </div>
      <h2 className="mt-6 text-xl font-bold tracking-[-0.02em]">Connect your first account</h2>
      <p className="mt-2 max-w-md text-ink-2">
        Add the pages, channels and profiles you publish to. You’ll pick from them every time you post.
      </p>
      {canManage && (
        <ConnectDialog>
          <Button variant="primary" size="lg" className="mt-6">
            <Plus aria-hidden />
            Connect account
          </Button>
        </ConnectDialog>
      )}
      {process.env.NODE_ENV !== "production" && (
        <p className="mt-6 text-sm text-ink-3">
          Developing locally? <code className="rounded bg-sunken px-1.5 py-0.5 text-ink-2">pnpm seed:dev</code> adds sample accounts.
        </p>
      )}
    </Card>
  );
}
