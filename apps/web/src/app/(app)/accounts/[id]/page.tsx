import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { AppError, FOLLOWER_PLATFORMS, PLATFORM_INFO, can, isTelegramGroup, localParts, statsNeedReconnect, youtubeQuotaResetsAt, type MembersReadState, type WhatsAppTemplateDef } from "@posthub/core";
import { followerSeries, getAccount, getAccountsMeta, getWorkspace, listGroups } from "@posthub/db";
import { FollowersCard } from "@/components/analytics/followers-card";
import { getEnv } from "@posthub/env";
import { publicMediaTarget } from "@posthub/media";
import { WhatsAppTemplates } from "@/components/accounts/whatsapp-templates";
import { YouTubeQuota } from "@/components/accounts/youtube-quota";
import { youtubeQuotaNow } from "@/server/publish";
import { AccountSettingsForm } from "@/components/accounts/account-settings-form";
import { ConnectionActions } from "@/components/accounts/connection-actions";
import { DisconnectAccount } from "@/components/accounts/disconnect-account";
import { Facts, Notice, Page, PageHeader } from "@/components/ui/misc";
import { AccountStatusBadge } from "@/components/ui/status";
import { requireContext } from "@/server/session";
import { relativeTime } from "@/lib/utils";

export const metadata: Metadata = { title: "Account" };

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/";

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ connected?: string }> }) {
  const { id } = await params;
  const { connected } = await searchParams;
  const ctx = await requireContext();
  const account = await getAccount(ctx.workspace.id, id).catch((err) => {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  });
  const groups = (await listGroups(ctx.workspace.id)).filter((g) => g.accountIds.includes(account.id));
  const info = PLATFORM_INFO[account.platform];
  const canEdit = can(ctx.role, "account:manage");
  const expired = account.tokenExpiresAt && new Date(account.tokenExpiresAt) < new Date();
  const youtube = account.platform === "youtube";
  const [quota, workspace] = await Promise.all([youtube ? youtubeQuotaNow() : null, getWorkspace(ctx.workspace.id)]);
  const meta = account.platform === "whatsapp" || account.platform === "medium" || account.platform === "telegram" ? ((await getAccountsMeta(ctx.workspace.id, [account.id]))[account.id] ?? {}) : {};
  const whatsapp = account.platform === "whatsapp" && !account.isSample;
  const webhook = whatsapp ? await whatsappWebhookState() : null;
  const mediumApi = account.platform === "medium" && meta.mode === "api";
  const tgGroup = account.platform === "telegram" && isTelegramGroup(meta.chatType) && can(ctx.role, "audience:read");
  const members = (meta.members as MembersReadState | undefined) ?? null;
  const counts = FOLLOWER_PLATFORMS.includes(account.platform) && !account.isSample;
  const since = localParts(new Date(Date.now() - 30 * 86_400_000), workspace.settings.timezone).date;
  const followers = counts ? await followerSeries(ctx.workspace.id, account.id, since) : [];

  return (
    <Page>
      <PageHeader
        parent={{ href: "/accounts", label: "Accounts" }}
        title={account.displayName}
        description={`${info.name} ${account.linkedinKind ? (account.linkedinKind === "organization" ? "Company Page" : "profile") : info.accountNoun[0]}${account.handle ? `, ${account.handle}` : ""}`}
      />

      {connected && (
        <Notice tone="ok" className="mb-6" title={`${account.displayName} is connected`}>
          Set its defaults below, or go and write a post.
        </Notice>
      )}

      <div className="grid gap-x-8 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
        <div className="flex min-w-0 flex-col gap-8">
        {whatsapp && (
          <WhatsAppTemplates
            accountId={account.id}
            templates={(Array.isArray(meta.templates) ? meta.templates : []) as WhatsAppTemplateDef[]}
            syncedAt={(meta.templatesSyncedAt as string | undefined) ?? null}
            canRefresh={can(ctx.role, "post:write")}
          />
        )}
        <section aria-labelledby="defaults-heading" className="rounded-xl border bg-surface p-6 shadow-card">
          <h2 id="defaults-heading" className="text-lg font-semibold">Defaults for this account</h2>
          <p className="mt-1 mb-5 text-ink-2">Applied every time you publish here. You can still change them on a single post.</p>
          {!canEdit && (
            <Notice className="mb-5">Only workspace owners can change account settings. You can see them here.</Notice>
          )}
          <AccountSettingsForm account={account} disabled={!canEdit} utm={workspace.settings.utm} />
        </section>
        </div>

        <aside className="flex flex-col gap-6">
          {tgGroup && (
            <Link href={`/accounts/${account.id}/members`} className="group flex items-center gap-4 rounded-xl border bg-surface p-5 shadow-card hover:border-accent/40">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-wash text-accent" aria-hidden>
                <Users className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">Group members</span>
                <span className="block text-sm text-ink-2">
                  {members?.status === "reading"
                    ? "Reading now…"
                    : members?.currentRunId
                      ? `${new Intl.NumberFormat("en-IN").format(members.count)} members · read ${relativeTime(members.finishedAt) ?? ""}`
                      : "See who’s in this group"}
                </span>
              </span>
              <ChevronRight className="size-4 text-ink-3 group-hover:text-ink" aria-hidden />
            </Link>
          )}
          {counts && (
            <FollowersCard
              platform={account.platform}
              accountId={account.id}
              series={followers}
              reconnect={statsNeedReconnect(account.platform, account.scopes, account.linkedinKind)}
              label={account.platform === "telegram" && isTelegramGroup(meta.chatType) ? "Members" : undefined}
            />
          )}
          <section aria-labelledby="connection-heading" className="rounded-xl border bg-surface p-5 shadow-card">
            <h2 id="connection-heading" className="mb-2 text-lg font-semibold">Connection</h2>
            <Facts
              items={[
                ["Status", (
                  <>
                    <AccountStatusBadge status={account.status} />
                    {account.statusReason && <span className="mt-0.5 block text-ink-2">{account.statusReason}</span>}
                  </>
                )],
                ["Platform ID", <span key="x" className="select-all">{account.externalId}</span>],
                ["Last verified", relativeTime(account.lastVerifiedAt) ?? "Never"],
                ...(whatsapp && meta.qualityRating ? ([["Quality rating", `${String(meta.qualityRating).charAt(0)}${String(meta.qualityRating).slice(1).toLowerCase()} (from Meta)`]] as Array<[string, React.ReactNode]>) : []),
                ...(account.linkedinKind ? ([["Posts as", account.linkedinKind === "organization" ? "Company Page (you’re an admin)" : "Your LinkedIn profile"]] as Array<[string, React.ReactNode]>) : []),
                ...(account.platform === "medium" ? ([["Posting", mediumApi ? "Through Medium’s API (integration token)" : "Copy and paste: you post it on Medium"]] as Array<[string, React.ReactNode]>) : []),
                ["Token", account.platform === "medium" && !mediumApi ? "None" : youtube ? "Renewed automatically" : account.tokenExpiresAt ? `${expired ? "Expired" : "Expires"} ${relativeTime(account.tokenExpiresAt)}${account.platform === "linkedin" && !expired ? ". Sign in again to renew" : ""}` : "Doesn’t expire"],
                ["Permissions", account.scopes.length ? account.scopes.map((x) => x.replace(GOOGLE_SCOPE, "")).join(", ") : <span key="s" className="text-ink-3">None recorded</span>],
                ["Groups", groups.length ? (
                  <span key="g" className="flex flex-col">
                    {groups.map((g) => (
                      <Link key={g.id} href={`/accounts/groups/${g.id}`} className="underline-offset-2 hover:underline">{g.name}</Link>
                    ))}
                  </span>
                ) : <span key="n" className="text-ink-3">Not in a group</span>],
                ["Credentials", "Stored encrypted. They’re never shown or sent to your browser."],
              ]}
            />
            <p className="mt-3 text-sm text-ink-3">{info.constraint}</p>
            {account.isSample && (
              <Notice className="mt-3">Sample account from the development seed. Its token is fake and it can’t publish.</Notice>
            )}
            {canEdit && !account.isSample && (

              <ConnectionActions accountId={account.id} platform={account.platform} chat={account.handle ?? account.externalId} canCheck />
            )}
          </section>

          {webhook && (
            <section aria-labelledby="webhook-heading" className="rounded-xl border bg-surface p-5 shadow-card">
              <h2 id="webhook-heading" className="text-lg font-semibold">Replies and delivery</h2>
              <p className="mt-1 text-sm text-ink-2">
                A webhook tells PostHub when messages are delivered and read, and when someone replies STOP (they’re opted out right away).
              </p>
              {webhook.url ? (
                <dl className="mt-3 flex flex-col gap-2 text-sm">
                  <div>
                    <dt className="font-medium">Callback URL</dt>
                    <dd className="mt-0.5 font-mono break-all select-all text-ink-2">{webhook.url}</dd>
                  </div>
                  <div>
                    <dt className="font-medium">Verify token</dt>
                    <dd className="mt-0.5 text-ink-2">{webhook.verifyToken ? "The value of WHATSAPP_WEBHOOK_VERIFY_TOKEN" : <span className="text-warn">Set WHATSAPP_WEBHOOK_VERIFY_TOKEN first</span>}</dd>
                  </div>
                  <div>
                    <dt className="font-medium">Signature check</dt>
                    <dd className="mt-0.5 text-ink-2">{webhook.secret ? "On (app secret is set)" : <span className="text-warn">Set WHATSAPP_APP_SECRET; until then webhooks are refused</span>}</dd>
                  </div>
                  <p className="text-ink-3">In your Meta app: WhatsApp → Configuration → Webhook, paste both, then subscribe to <b>messages</b> and <b>user_preferences</b>.</p>
                </dl>
              ) : (
                <Notice className="mt-3" tone="warn">
                  This server has no public address, so WhatsApp can’t reach it. Start the tunnel (docker compose --profile tunnel up) or set MEDIA_PUBLIC_BASE_URL. Until then, mark STOP replies by hand in Contacts.
                </Notice>
              )}
            </section>
          )}

          {quota && workspace && <YouTubeQuota {...quota} resetsAt={youtubeQuotaResetsAt(new Date()).toISOString()} timezone={workspace.settings.timezone} />}

          {canEdit && <DisconnectAccount accountId={account.id} name={account.displayName} />}
        </aside>
      </div>
    </Page>
  );
}

/** Where Meta should send WhatsApp webhooks (the worker's public server, through the tunnel), and what's set up. */
async function whatsappWebhookState() {
  const env = getEnv();
  const pub = await publicMediaTarget();
  return {
    url: pub.reachable ? `${pub.base.replace(/\/+$/, "")}/webhooks/whatsapp` : null,
    verifyToken: !!env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    secret: !!(env.WHATSAPP_APP_SECRET ?? env.META_APP_SECRET),
  };
}
