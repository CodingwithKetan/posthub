"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertCircle, AlertTriangle, CalendarClock, Clock, Info, Loader2, Plus, Send, ShieldCheck } from "lucide-react";
import { LIVE_PLATFORMS, PLATFORM_INFO, localParts, type PlatformId, type UtmSettings } from "@posthub/core";
import type { AccountDTO, AccountGroupDTO } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import { Notice } from "@/components/ui/misc";
import { Modal } from "@/components/ui/modal";
import { PlatformTile } from "@/components/ui/platform";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn, formatDateTime } from "@/lib/utils";
import { languageLabel } from "./model";

/** Platforms with a working integration in this build. */
const LIVE = LIVE_PLATFORMS;

type PlanItem = { accountId: string; platform: PlatformId; displayName: string; runAt: string; offsetMs: number; publishAt: string | null; language: string; notes: string[]; warnings: string[]; errors: string[] };
type Plan = { ok: boolean; blockers: string[]; scheduledAt: string | null; items: PlanItem[] };
type PlanResponse = { plan: Plan | null; post: { id: string } | null; needsApproval: boolean };

export type PublishSettings = {
  timezone: string;
  requireApproval: boolean;
  jitterMinutes: { min: number; max: number };
  /** AI-written fields must be marked as reviewed before publishing (workspace setting). */
  requireAiReview: boolean;
  /** Link tracking, so checks and previews show the links as they go out. */
  utm: UtmSettings;
};

function unavailable(a: AccountDTO): string | null {
  if (!LIVE.includes(a.platform)) return `Phase ${PLATFORM_INFO[a.platform].availableInPhase}`;
  if (a.isSample) return "Sample account";
  if (a.status === "expired" || a.status === "error") return "Reconnect first";
  return null;
}

const nextHour = (tz: string) => localParts(new Date(Math.ceil((Date.now() + 15 * 60_000) / 3_600_000) * 3_600_000), tz);

export function PublishDialog({
  draftId,
  platforms,
  accounts,
  groups,
  settings,
  canApprove,
  preselect,
  ensureSaved,
  ready,
}: {
  draftId: string;
  platforms: PlatformId[];
  accounts: AccountDTO[];
  groups: AccountGroupDTO[];
  settings: PublishSettings;
  canApprove: boolean;
  /** "Retry with edits": the accounts that failed last time. */
  preselect: string[];
  ensureSaved: () => Promise<boolean>;
  /** The composer's own checklist is complete. */
  ready: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [saved, setSaved] = useState<"pending" | "ok" | "failed">("pending");
  const shown = useMemo(() => accounts.filter((a) => platforms.includes(a.platform)), [accounts, platforms]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<"now" | "at">("now");
  const [tz, setTz] = useState(settings.timezone);
  const [date, setDate] = useState(() => nextHour(settings.timezone).date);
  const [time, setTime] = useState(() => nextHour(settings.timezone).time);
  const [spread, setSpread] = useState(true);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [planning, setPlanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const seq = useRef(0);

  const zones = useMemo(() => {
    const browser = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
    return [...new Set([settings.timezone, browser, ...accounts.map((a) => a.timezone).filter((z): z is string => !!z), "UTC"])];
  }, [accounts, settings.timezone]);

  // Opening: save the latest edits (the server plans from the saved draft), pick accounts.
  async function onOpenChange(o: boolean) {
    setOpen(o);
    if (!o) return;
    setRequestId(crypto.randomUUID());
    setError(null);
    setPlan(null);
    const usable = shown.filter((a) => !unavailable(a)).map((a) => a.id);
    const pre = preselect.filter((id) => usable.includes(id));
    setSelected(new Set(pre.length ? pre : usable.length === 1 ? usable : []));
    setSaved("pending");
    setSaved((await ensureSaved()) ? "ok" : "failed");
  }

  const body = (dryRun: boolean) => ({
    draftId,
    accountIds: [...selected],
    when: kind === "now" ? { kind: "now" } : { kind: "at", date, time, timezone: tz },
    spread,
    requestId,
    dryRun,
  });

  // The plan comes from the server: the same checks that run when it's really published.
  useEffect(() => {
    if (!open || saved !== "ok" || selected.size === 0) {
      setPlan(null);
      return;
    }
    const n = ++seq.current;
    setPlanning(true);
    const t = setTimeout(async () => {
      const res = await api<PlanResponse>("/api/posts", { body: body(true) });
      if (n !== seq.current) return;
      setPlanning(false);
      if (res.ok) {
        setPlan(res.data);
        setError(null);
      } else {
        setPlan(null);
        setError(res.message);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [open, saved, [...selected].join(), kind, date, time, tz, spread]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit() {
    setSubmitting(true);
    setError(null);
    const res = await api<PlanResponse>("/api/posts", { body: body(false) });
    if (res.ok && res.data.post) {
      router.push(`/posts/${res.data.post.id}`);
      router.refresh();
      return;
    }
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
      const p = (res.fields as unknown as { plan?: Plan })?.plan;
      if (p) setPlan({ plan: p, post: null, needsApproval: plan?.needsApproval ?? false });
    }
  }

  const toggle = (ids: string[], on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });

  const needsApproval = settings.requireApproval && !canApprove;
  const p = plan?.plan;
  const itemFor = (id: string) => p?.items.find((i) => i.accountId === id);
  const canSubmit = saved === "ok" && selected.size > 0 && !!p?.ok && !planning && !submitting;
  const label = needsApproval ? "Submit for approval" : kind === "now" ? `Publish now${selected.size > 1 ? ` to ${selected.size}` : ""}` : "Schedule";
  const usableGroups = groups
    .map((g) => ({ ...g, ids: g.accountIds.filter((id) => shown.some((a) => a.id === id && !unavailable(a))) }))
    .filter((g) => g.ids.length > 0);

  const when = (it: PlanItem) => {
    const zone = accounts.find((a) => a.id === it.accountId)?.timezone ?? tz;
    // A scheduled YouTube video goes public at its time (it's uploaded ahead of it).
    if (it.publishAt) return formatDateTime(it.publishAt, zone);
    if (kind === "now" && it.offsetMs === 0) return "Right away";
    if (kind === "now" && it.offsetMs < 3_600_000) return `About ${Math.max(1, Math.round(it.offsetMs / 60_000))} min later`;
    return formatDateTime(it.runAt, zone);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => void onOpenChange(o)}
      size="lg"
      title={needsApproval ? "Submit for approval" : "Publish"}
      description={
        needsApproval
          ? "Choose the accounts and when. An approver reads it first; nothing goes out until they OK it."
          : "Choose the accounts and when. Each account gets its own copy and its own status."
      }
      trigger={
        <Button variant={ready ? "primary" : "secondary"} className="w-full">
          <Send aria-hidden />
          {needsApproval ? "Submit for approval…" : "Publish or schedule…"}
        </Button>
      }
    >
      {saved === "pending" && (
        <p className="flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Saving your latest changes…
        </p>
      )}
      {saved === "failed" && <Notice tone="err">Your latest changes couldn’t be saved, so this can’t be published yet. Close this, fix the save problem, then try again.</Notice>}

      {saved === "ok" && (
        <div className="flex flex-col gap-6">
          {/* ---------- accounts ---------- */}
          <section aria-labelledby="pub-accounts">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 id="pub-accounts" className="font-semibold">
                Accounts
              </h3>
              <span className="num text-sm text-ink-2">{selected.size} selected</span>
            </div>
            {usableGroups.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-sm text-ink-2">Add a group</span>
                {usableGroups.map((g) => (
                  <button key={g.id} type="button" onClick={() => toggle(g.ids, true)} className="inline-flex h-7 items-center gap-1 rounded-full border bg-surface pr-2.5 pl-2 text-xs font-medium text-ink-2 hover:border-accent hover:text-accent">
                    <Plus className="size-3" aria-hidden />
                    {g.name}
                  </button>
                ))}
              </div>
            )}
            {shown.length > 8 && (
              <Input
                type="search"
                aria-label="Find an account"
                placeholder="Find an account"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="mb-2 h-9"
              />
            )}
            {shown.length === 0 ? (
              <Notice action={<Button asChild size="sm"><Link href="/accounts">Connect an account</Link></Button>}>
                No accounts connected for {platforms.map((x) => PLATFORM_INFO[x].name).join(", ") || "the platforms on this post"} yet.
              </Notice>
            ) : (
              <ul className="max-h-[min(22rem,40dvh)] divide-y overflow-y-auto rounded-xl border">
                {platforms.map((pl) => {
                  const q = query.trim().toLowerCase();
                  // Selected accounts stay visible while searching, so you can see what you picked.
                  const rows = shown.filter((a) => a.platform === pl && (!q || selected.has(a.id) || `${a.displayName} ${a.handle ?? ""}`.toLowerCase().includes(q)));
                  if (!rows.length) return null;
                  return (
                    <li key={pl}>
                      <p className="sticky top-0 z-10 flex items-center gap-2 bg-sunken px-4 py-2 text-sm font-semibold">
                        <PlatformTile platform={pl} size="sm" /> {PLATFORM_INFO[pl].name}
                        {!LIVE.includes(pl) && <span className="ml-auto text-xs font-normal text-ink-2">Publishing arrives in phase {PLATFORM_INFO[pl].availableInPhase}</span>}
                      </p>
                      <ul className="divide-y">
                        {rows.map((a) => {
                          const why = unavailable(a);
                          const on = selected.has(a.id);
                          const it = on ? itemFor(a.id) : undefined;
                          return (
                            <li key={a.id} className={cn(on && "bg-accent-wash/40")}>
                              <label className={cn("flex items-center gap-3 px-4 py-2.5", why ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-sunken/50")}>
                                <Checkbox checked={on} disabled={!!why} onCheckedChange={(v) => toggle([a.id], v === true)} aria-label={a.displayName} />
                                <Avatar name={a.displayName} src={a.avatarUrl} size="sm" />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-medium">{a.displayName}</span>
                                  <span className="block truncate text-sm text-ink-2">{[a.handle, a.defaultLanguage ? languageLabel(a.defaultLanguage).split(" · ")[0] : null].filter(Boolean).join(" · ") || PLATFORM_INFO[a.platform].accountNoun[0]}</span>
                                </span>
                                {why ? (
                                  <span className="text-xs font-medium text-ink-2">{why}</span>
                                ) : it ? (
                                  <span className={cn("num inline-flex items-center gap-1 text-sm whitespace-nowrap", it.errors.length ? "text-err" : "text-ink-2")}>
                                    <Clock className="size-3.5" aria-hidden />
                                    {when(it)}
                                  </span>
                                ) : null}
                              </label>
                              {it && (it.errors.length > 0 || it.warnings.length > 0 || it.notes.length > 0 || it.language !== (p?.items[0]?.language ?? it.language)) && (
                                <ul className="flex flex-col gap-1 px-4 pb-2.5 pl-[3.25rem] text-sm">
                                  {it.errors.map((m) => (
                                    <li key={m} className="flex gap-1.5 text-err">
                                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {m}
                                    </li>
                                  ))}
                                  {it.warnings.map((m) => (
                                    <li key={m} className="flex gap-1.5 text-ink">
                                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden /> {m}
                                    </li>
                                  ))}
                                  {it.notes.map((m) => (
                                    <li key={m} className="flex gap-1.5 text-ink-2">
                                      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {m}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* ---------- when ---------- */}
          <section aria-labelledby="pub-when">
            <h3 id="pub-when" className="mb-2 font-semibold">
              When
            </h3>
            <div role="radiogroup" aria-label="When" className="inline-flex rounded-lg border bg-sunken p-0.5">
              {(
                [
                  ["now", "Now", Send],
                  ["at", "Schedule", CalendarClock],
                ] as const
              ).map(([v, l, Icon]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={kind === v}
                  onClick={() => setKind(v)}
                  className={cn("inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors", kind === v ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink")}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {l}
                </button>
              ))}
            </div>
            {kind === "at" && (
              <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_8rem_1fr]">
                <Input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
                <Input type="time" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} step={60} />
                <Select aria-label="Time zone" value={tz} onChange={(e) => setTz(e.target.value)}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z}
                      {z === settings.timezone ? " (workspace)" : ""}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            {selected.size > 1 && (
              <label className="mt-4 flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-3">
                <span>
                  <span className="block text-sm font-semibold">Spread across accounts</span>
                  <span className="block text-sm text-ink-2">
                    The first account goes on time; each other one {settings.jitterMinutes.min}–{settings.jitterMinutes.max} min later. Platforms flag the same text landing on many accounts at once.
                  </span>
                </span>
                <Switch checked={spread} onCheckedChange={setSpread} />
              </label>
            )}
          </section>

          {p && p.blockers.length > 0 && (
            <Notice tone="err" title="Fix these first">
              <ul className="list-disc pl-4">
                {p.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </Notice>
          )}
          {needsApproval && (
            <Notice tone="neutral" title="This needs approval">
              Your workspace asks an approver or owner to sign off before anything goes out. They&apos;ll find it under Posts → Upcoming.
            </Notice>
          )}
          {!needsApproval && settings.requireApproval && (
            <p className="flex items-center gap-1.5 text-sm text-ink-2">
              <ShieldCheck className="size-4 text-ok" aria-hidden /> You can approve posts, so publishing this counts as your approval.
            </p>
          )}
          {error && <Notice tone="err">{error}</Notice>}

          <div className="sticky bottom-0 -mx-6 -mb-6 flex items-center justify-end gap-2 border-t bg-surface px-6 py-4">
            {planning && (
              <span className="mr-auto inline-flex items-center gap-1.5 text-sm text-ink-2">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Checking…
              </span>
            )}
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!canSubmit} onClick={submit}>
              {submitting ? <Loader2 className="animate-spin" aria-hidden /> : kind === "now" ? <Send aria-hidden /> : <CalendarClock aria-hidden />}
              {label}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
