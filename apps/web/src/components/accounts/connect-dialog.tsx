"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { ArrowLeft, ChevronRight, Loader2, X } from "lucide-react";
import { LIVE_PLATFORMS, PLATFORMS, PLATFORM_INFO, type PlatformId } from "@posthub/core";
import type { AccountDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/misc";
import { PlatformTile } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Platforms that can be connected now. */
const LIVE = LIVE_PLATFORMS;

/**
 * "Connect account": one box per network with what it needs. Telegram connects here; the
 * others say which phase brings them. `highlight` opens straight on a platform (Reconnect).
 */
export function ConnectDialog({ children, highlight, reconnectChat }: { children: React.ReactNode; highlight?: PlatformId; reconnectChat?: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PlatformId | null>(null);
  const start = highlight && LIVE.includes(highlight) ? highlight : null;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setView(start);
      }}
    >
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-surface p-6 shadow-pop focus:outline-none">
          {view === "telegram" ? (
            <TelegramForm
              reconnectChat={reconnectChat}
              onBack={start ? undefined : () => setView(null)}
              onDone={() => setOpen(false)}
            />
          ) : view === "facebook" || view === "instagram" ? (
            <MetaPanel platform={view} reconnect={!!start} onBack={start ? undefined : () => setView(null)} />
          ) : view === "youtube" ? (
            <YouTubePanel reconnect={!!start} onBack={start ? undefined : () => setView(null)} />
          ) : view === "linkedin" ? (
            <LinkedInPanel reconnect={!!start} onBack={start ? undefined : () => setView(null)} />
          ) : view === "whatsapp" ? (
            <WhatsAppForm reconnect={!!start} onBack={start ? undefined : () => setView(null)} onDone={() => setOpen(false)} />
          ) : view === "medium" ? (
            <MediumForm reconnect={!!start} onBack={start ? undefined : () => setView(null)} onDone={() => setOpen(false)} />
          ) : (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Dialog.Title className="text-xl font-bold tracking-[-0.02em]">{highlight ? `Reconnect ${PLATFORM_INFO[highlight].name}` : "Connect an account"}</Dialog.Title>
                  <Dialog.Description className="mt-1 text-ink-2">
                    {highlight
                      ? `Reconnecting signs in to ${PLATFORM_INFO[highlight].name} again to renew access. It opens up with the ${PLATFORM_INFO[highlight].name} integration.`
                      : "Choose a network. Each one says what it needs before you start."}
                  </Dialog.Description>
                </div>
                <Dialog.Close className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close">
                  <X className="size-4" />
                </Dialog.Close>
              </div>

              <ul className="mt-6 grid gap-3 sm:grid-cols-2">
                {PLATFORMS.map((p) => {
                  const info = PLATFORM_INFO[p];
                  const live = LIVE.includes(p);
                  const body = (
                    <>
                      <PlatformTile platform={p} size="lg" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-semibold">{info.name}</p>
                          {live ? (
                            <ChevronRight className="size-4 text-ink-3" aria-hidden />
                          ) : (
                            <span className="rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-ink-2">Phase {info.availableInPhase}</span>
                          )}
                        </div>
                        <p className="text-sm text-ink-2 first-letter:uppercase">{info.accountNoun[1]}</p>
                        <p className="mt-1.5 text-sm text-ink-2">{info.constraint}</p>
                      </div>
                    </>
                  );
                  return (
                    <li key={p}>
                      {live ? (
                        <button
                          type="button"
                          onClick={() => setView(p)}
                          className={cn(
                            "flex h-full w-full gap-3 rounded-xl border p-4 text-left transition-colors hover:border-accent hover:bg-accent-wash/40 focus-visible:ring-4 focus-visible:ring-accent/10 focus-visible:outline-none",
                            highlight === p && "border-accent ring-4 ring-accent/10",
                          )}
                        >
                          {body}
                        </button>
                      ) : (
                        <div className={cn("flex h-full gap-3 rounded-xl border p-4 opacity-80", highlight === p && "border-accent ring-4 ring-accent/10")}>{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TelegramForm({ reconnectChat, onBack, onDone }: { reconnectChat?: string; onBack?: () => void; onDone: () => void }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [chat, setChat] = useState(reconnectChat ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const res = await api<{ account: AccountDTO }>("/api/accounts/telegram", { body: { botToken: token, chat } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    setToken("");
    onDone();
    router.push(`/accounts/${res.data.account.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {onBack && (
            <button type="button" onClick={onBack} className="-ml-1 grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink" aria-label="Back to all networks">
              <ArrowLeft className="size-4" />
            </button>
          )}
          <div>
            <Dialog.Title className="flex items-center gap-2.5 text-xl font-bold tracking-[-0.02em]">
              <PlatformTile platform="telegram" size="sm" />
              {reconnectChat ? "Reconnect Telegram" : "Connect a Telegram channel"}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-ink-2">PostHub posts through your own bot. It takes about two minutes.</Dialog.Description>
          </div>
        </div>
        <Dialog.Close className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close">
          <X className="size-4" />
        </Dialog.Close>
      </div>

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ["Create a bot", <>In Telegram, message <b>@BotFather</b>, send <code className="rounded bg-sunken px-1">/newbot</code> and copy the token it gives you.</>],
          ["Make it an admin", <>In your channel, open <b>Administrators → Add admin</b>, pick the bot, and allow <b>Post messages</b>. In a group, adding the bot is enough.</>],
          ["Paste both here", <>We check the bot can post, then send a short test message to the channel.</>],
        ].map(([title, text], i) => (
          <li key={i} className="rounded-xl border bg-sunken/40 p-3.5">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">{i + 1}</span>
            <p className="mt-2 text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-sm text-ink-2">{text}</p>
          </li>
        ))}
      </ol>

      <div className="mt-6 flex flex-col gap-4">
        <Field label="Bot token" error={fields.botToken} hint="Stored encrypted. It’s never shown again or sent to your browser.">
          {(p) => (
            <Input {...p} type="password" autoComplete="off" spellCheck={false} placeholder="123456789:AAH…" value={token} onChange={(e) => setToken(e.target.value)} required />
          )}
        </Field>
        <Field label="Channel or group" error={fields.chat} hint="Its @username or t.me link. For a private channel, its ID (starts with -100).">
          {(p) => <Input {...p} autoComplete="off" spellCheck={false} placeholder="@yourchannel" value={chat} onChange={(e) => setChat(e.target.value)} required />}
        </Field>
        {error && <Notice tone="err">{error}</Notice>}
      </div>

      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button type="submit" variant="primary" disabled={busy || !token.trim() || !chat.trim()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Checking with Telegram…" : reconnectChat ? "Reconnect" : "Connect channel"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Facebook and Instagram share one sign-in: Facebook's dialog lists the person's Pages and the
 * Instagram accounts linked to them, and they pick which to add on the next screen.
 */
function MetaPanel({ platform, reconnect, onBack }: { platform: "facebook" | "instagram"; reconnect: boolean; onBack?: () => void }) {
  const [going, setGoing] = useState(false);
  const ig = platform === "instagram";
  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {onBack && (
            <button type="button" onClick={onBack} className="-ml-1 grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink" aria-label="Back to all networks">
              <ArrowLeft className="size-4" />
            </button>
          )}
          <div>
            <Dialog.Title className="flex items-center gap-2.5 text-xl font-bold tracking-[-0.02em]">
              <PlatformTile platform={platform} size="sm" />
              {reconnect ? `Reconnect ${ig ? "Instagram" : "Facebook"}` : ig ? "Connect Instagram" : "Connect Facebook Pages"}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-ink-2">
              {reconnect
                ? "Sign in with Facebook again to renew PostHub’s access. Pick the same account on the next screen."
                : "One Facebook sign-in finds your Pages and the Instagram accounts linked to them. You choose which to add."}
            </Dialog.Description>
          </div>
        </div>
        <Dialog.Close className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close">
          <X className="size-4" />
        </Dialog.Close>
      </div>

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ["Sign in with Facebook", <>Use the Facebook account that manages your Page. Allow everything PostHub asks for, or posting won’t work.</>],
          ["Pick accounts", <>Tick the Pages{ig ? " and Instagram accounts" : ""} to add. Nothing is connected until you confirm.</>],
          ["Post", <>PostHub posts as the Page. Access lasts about 90 days; it says when to sign in again.</>],
        ].map(([title, text], i) => (
          <li key={i} className="rounded-xl border bg-sunken/40 p-3.5">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">{i + 1}</span>
            <p className="mt-2 text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-sm text-ink-2">{text}</p>
          </li>
        ))}
      </ol>

      {ig && (
        <Notice className="mt-4" title="Instagram needs a professional account linked to a Facebook Page">
          Switch it to Business or Creator in the Instagram app, then link it in your Page’s settings (Linked accounts → Instagram). Personal Instagram accounts can’t be posted to through the API.
        </Notice>
      )}

      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button asChild variant="primary">
          <a href="/api/oauth/meta/start" onClick={() => setGoing(true)} aria-disabled={going}>
            {going ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Continue with Facebook
          </a>
        </Button>
      </div>
    </div>
  );
}

/** One Google sign-in connects one YouTube channel, straight away. */
function YouTubePanel({ reconnect, onBack }: { reconnect: boolean; onBack?: () => void }) {
  const [going, setGoing] = useState(false);
  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {onBack && (
            <button type="button" onClick={onBack} className="-ml-1 grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink" aria-label="Back to all networks">
              <ArrowLeft className="size-4" />
            </button>
          )}
          <div>
            <Dialog.Title className="flex items-center gap-2.5 text-xl font-bold tracking-[-0.02em]">
              <PlatformTile platform="youtube" size="sm" />
              {reconnect ? "Reconnect YouTube" : "Connect a YouTube channel"}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-ink-2">
              {reconnect ? "Sign in with Google again and pick the same channel to renew PostHub’s access." : "Sign in with the Google account that owns the channel. Each sign-in adds one channel."}
            </Dialog.Description>
          </div>
        </div>
        <Dialog.Close className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close">
          <X className="size-4" />
        </Dialog.Close>
      </div>

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ["Pick the channel", <>Google shows your accounts. For a Brand Account channel, pick the channel&apos;s name, not your own.</>],
          ["Allow access", <>Keep every box ticked. Without &ldquo;manage your YouTube account&rdquo;, caption files are skipped.</>],
          ["Post", <>Access lasts until you remove it in your Google account. PostHub renews it on its own.</>],
        ].map(([title, text], i) => (
          <li key={i} className="rounded-xl border bg-sunken/40 p-3.5">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">{i + 1}</span>
            <p className="mt-2 text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-sm text-ink-2">{text}</p>
          </li>
        ))}
      </ol>

      <Notice className="mt-4" title="Google may warn that the app isn’t verified">
        Until Google verifies this server&apos;s Google project, its sign-in screen says so. For your own channel, choose Advanced → Go to PostHub. While the project is in Testing mode, the sign-in lasts 7 days.
      </Notice>

      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button asChild variant="primary">
          <a href="/api/oauth/google/start" onClick={() => setGoing(true)} aria-disabled={going}>
            {going ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Continue with Google
          </a>
        </Button>
      </div>
    </div>
  );
}

function LinkedInPanel({ reconnect, onBack }: { reconnect: boolean; onBack?: () => void }) {
  const [going, setGoing] = useState(false);
  return (
    <div>
      <PanelHeader
        platform="linkedin"
        title={reconnect ? "Reconnect LinkedIn" : "Connect LinkedIn"}
        description={reconnect ? "Sign in to LinkedIn again to renew access. Every profile and Page from that sign-in is renewed." : "Sign in to LinkedIn, then choose your profile and the Company Pages you post to."}
        onBack={onBack}
      />

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ["Sign in", <>Use the LinkedIn account that should post: your own, or one that admins the Page.</>],
          ["Choose", <>Your profile, and each Company Page where you&apos;re a Super admin or Content admin.</>],
          ["Post", <>Access lasts 60 days. PostHub warns a week before; signing in again renews it.</>],
        ].map(([title, text], i) => (
          <li key={i} className="rounded-xl border bg-sunken/40 p-3.5">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">{i + 1}</span>
            <p className="mt-2 text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-sm text-ink-2">{text}</p>
          </li>
        ))}
      </ol>

      <Notice className="mt-4" title="Company Pages need LinkedIn’s approval">
        Pages appear after sign-in only if LinkedIn has approved this server&apos;s app for its Community Management API. Otherwise you can add your personal profile. See docs/platforms/linkedin.md.
      </Notice>

      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button asChild variant="primary">
          <a href="/api/oauth/linkedin/start" onClick={() => setGoing(true)} aria-disabled={going}>
            {going ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Continue with LinkedIn
          </a>
        </Button>
      </div>
    </div>
  );
}

function PanelHeader({ platform, title, description, onBack }: { platform: PlatformId; title: string; description: React.ReactNode; onBack?: () => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        {onBack && (
          <button type="button" onClick={onBack} className="-ml-1 grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink" aria-label="Back to all networks">
            <ArrowLeft className="size-4" />
          </button>
        )}
        <div>
          <Dialog.Title className="flex items-center gap-2.5 text-xl font-bold tracking-[-0.02em]">
            <PlatformTile platform={platform} size="sm" />
            {title}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-ink-2">{description}</Dialog.Description>
        </div>
      </div>
      <Dialog.Close className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Close">
        <X className="size-4" />
      </Dialog.Close>
    </div>
  );
}

function Steps({ steps }: { steps: Array<[string, React.ReactNode]> }) {
  return (
    <ol className={cn("mt-6 grid gap-3", steps.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
      {steps.map(([title, text], i) => (
        <li key={i} className="rounded-xl border bg-sunken/40 p-3.5">
          <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">{i + 1}</span>
          <p className="mt-2 text-sm font-semibold">{title}</p>
          <p className="mt-0.5 text-sm text-ink-2">{text}</p>
        </li>
      ))}
    </ol>
  );
}

/** WhatsApp Cloud API: a System User token and two ids from Meta's Business Settings. */
function WhatsAppForm({ reconnect, onBack, onDone }: { reconnect: boolean; onBack?: () => void; onDone: () => void }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const res = await api<{ account: AccountDTO }>("/api/accounts/whatsapp", { body: { accessToken: token, phoneNumberId, wabaId } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    setToken("");
    onDone();
    router.push(`/accounts/${res.data.account.id}?connected=1`);
    router.refresh();
  }

  return (
    <form onSubmit={submit}>
      <PanelHeader
        platform="whatsapp"
        title={reconnect ? "Reconnect WhatsApp" : "Connect a WhatsApp business number"}
        description="Sends approved message templates to contacts who opted in, through Meta’s WhatsApp Cloud API."
        onBack={onBack}
      />
      <Steps
        steps={[
          ["Set up the number", <>In Meta’s <b>WhatsApp Manager</b>, add and verify the business number, and add a payment method. Meta charges per delivered message.</>],
          ["Make a System User token", <>In <b>Business Settings → System users</b>, generate a token for your app with <code className="rounded bg-sunken px-1 text-xs [overflow-wrap:anywhere]">whatsapp_business_messaging</code> and <code className="rounded bg-sunken px-1 text-xs [overflow-wrap:anywhere]">whatsapp_business_management</code>.</>],
          ["Copy the two IDs", <>In <b>WhatsApp Manager → API setup</b>: the <b>Phone number ID</b> and the <b>WhatsApp Business Account ID</b>.</>],
        ]}
      />
      <Notice className="mt-4" title="Channels and Status can’t be posted to">
        WhatsApp has no official API for Channels or Status updates, and PostHub doesn’t use unofficial tools. It sends templates to your contacts only.
      </Notice>
      <div className="mt-6 flex flex-col gap-4">
        <Field label="System User access token" error={fields.accessToken} hint="Stored encrypted. It’s never shown again or sent to your browser. Pick “Never” as the expiry when you make it.">
          {(p) => <Input {...p} type="password" autoComplete="off" spellCheck={false} placeholder="EAAG…" value={token} onChange={(e) => setToken(e.target.value)} required />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone number ID" error={fields.phoneNumberId} hint="Not the phone number itself.">
            {(p) => <Input {...p} inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="109876543210001" value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value.trim())} required />}
          </Field>
          <Field label="WhatsApp Business Account ID" error={fields.wabaId}>
            {(p) => <Input {...p} inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="102345678901234" value={wabaId} onChange={(e) => setWabaId(e.target.value.trim())} required />}
          </Field>
        </div>
        {error && <Notice tone="err">{error}</Notice>}
      </div>
      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button type="submit" variant="primary" disabled={busy || !token.trim() || !phoneNumberId || !wabaId}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Checking with WhatsApp…" : reconnect ? "Reconnect" : "Connect number"}
        </Button>
      </div>
    </form>
  );
}

/** Medium: a profile, and its integration token if it still has one. */
function MediumForm({ reconnect, onBack, onDone }: { reconnect: boolean; onBack?: () => void; onDone: () => void }) {
  const router = useRouter();
  const [profile, setProfile] = useState("");
  const [token, setToken] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const res = await api<{ account: AccountDTO }>("/api/accounts/medium", { body: { profile, ...(hasToken && token.trim() ? { token } : {}) } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    setToken("");
    onDone();
    router.push(`/accounts/${res.data.account.id}?connected=1`);
    router.refresh();
  }

  return (
    <form onSubmit={submit}>
      <PanelHeader
        platform="medium"
        title={reconnect ? "Reconnect Medium" : "Connect a Medium profile"}
        description="Medium no longer gives out API tokens. Profiles without one get a copy-and-paste step instead."
        onBack={onBack}
      />
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setHasToken(false)}
          className={cn("rounded-xl border p-4 text-left transition-colors", !hasToken ? "border-accent bg-accent-wash/40 ring-4 ring-accent/10" : "hover:bg-sunken/60")}
          aria-pressed={!hasToken}
        >
          <p className="font-semibold">Copy and paste</p>
          <p className="mt-1 text-sm text-ink-2">At the scheduled time the post waits for you: copy the story, paste it into Medium, then paste the story’s link back.</p>
        </button>
        <button
          type="button"
          onClick={() => setHasToken(true)}
          className={cn("rounded-xl border p-4 text-left transition-colors", hasToken ? "border-accent bg-accent-wash/40 ring-4 ring-accent/10" : "hover:bg-sunken/60")}
          aria-pressed={hasToken}
        >
          <p className="font-semibold">I have an integration token</p>
          <p className="mt-1 text-sm text-ink-2">Only for accounts that made one before Medium stopped. PostHub posts it for you, with images, canonical link and license.</p>
        </button>
      </div>
      <div className="mt-6 flex flex-col gap-4">
        <Field label="Medium profile" error={fields.profile} hint="Your @username or profile link.">
          {(p) => <Input {...p} autoComplete="off" spellCheck={false} placeholder="@yourname" value={profile} onChange={(e) => setProfile(e.target.value)} required />}
        </Field>
        {hasToken && (
          <Field label="Integration token" error={fields.token} hint="Medium → Settings → Security and apps → Integration tokens. Stored encrypted; never shown again.">
            {(p) => <Input {...p} type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} required />}
          </Field>
        )}
        {hasToken && (
          <Notice title="Medium calls its API unsupported">
            Existing tokens still work, but Medium may switch the API off at any time. If it does, the profile shows “Reconnect”; connect it again without a token.
          </Notice>
        )}
        {error && <Notice tone="err">{error}</Notice>}
      </div>
      <div className="mt-6 flex items-center justify-end gap-2">
        <Dialog.Close asChild>
          <Button variant="ghost">Cancel</Button>
        </Dialog.Close>
        <Button type="submit" variant="primary" disabled={busy || !profile.trim() || (hasToken && !token.trim())}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Checking…" : reconnect ? "Reconnect" : "Connect profile"}
        </Button>
      </div>
    </form>
  );
}
