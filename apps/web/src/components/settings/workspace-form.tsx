"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Check, ShieldCheck, TriangleAlert } from "lucide-react";
import { PLATFORM_INFO, PLATFORMS, SHORT_LINK_DEFAULTS, UTM_DEFAULTS, type PlatformId, type ShortLinkSettings, type UtmSettings } from "@posthub/core";
import type { WorkspaceDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PlatformIcon } from "@/components/ui/platform";
import { TokenInput } from "@/components/ui/token-input";
import { Card, Notice } from "@/components/ui/misc";
import { Section } from "@/components/ui/section";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Policy = "block" | "warn";

export function WorkspaceForm({ workspace, disabled }: { workspace: WorkspaceDTO; disabled: boolean }) {
  const router = useRouter();
  const s = workspace.settings;
  const initial = useMemo(
    () => ({
      name: workspace.name,
      timezone: s.timezone,
      requireApproval: s.requireApproval,
      requireAiReview: s.requireAiReview,
      altTextPolicy: s.altTextPolicy as Policy,
      stripMediaMetadata: s.stripMediaMetadata,
      jitterMin: String(s.jitterMinutes.min),
      jitterMax: String(s.jitterMinutes.max),
    }),
    [workspace.name, s],
  );
  const [v, setV] = useState(initial);
  const set = <K extends keyof typeof v>(k: K, value: (typeof v)[K]) => {
    setSaved(false);
    setV((prev) => ({ ...prev, [k]: value }));
  };
  const initialUtm = useMemo<UtmSettings>(() => ({ ...UTM_DEFAULTS, ...s.utm, platforms: { ...UTM_DEFAULTS.platforms, ...s.utm?.platforms } }), [s.utm]);
  const [utm, setUtmState] = useState<UtmSettings>(initialUtm);
  const setUtm = (next: UtmSettings) => {
    setSaved(false);
    setUtmState(next);
  };
  const initialShort = useMemo<ShortLinkSettings>(() => ({ ...SHORT_LINK_DEFAULTS, ...s.shortLinks, platforms: { ...SHORT_LINK_DEFAULTS.platforms, ...s.shortLinks?.platforms } }), [s.shortLinks]);
  const [shortLinks, setShortState] = useState<ShortLinkSettings>(initialShort);
  const setShort = (next: ShortLinkSettings) => {
    setSaved(false);
    setShortState(next);
  };
  const dirty =
    (Object.keys(v) as Array<keyof typeof v>).some((k) => v[k] !== initial[k]) || JSON.stringify(utm) !== JSON.stringify(initialUtm) || JSON.stringify(shortLinks) !== JSON.stringify(initialShort);

  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  const zones = useMemo(() => {
    const list = Intl.supportedValuesOf("timeZone");
    return list.includes("Asia/Kolkata") ? list : ["Asia/Kolkata", ...list];
  }, []);
  const localTime = useLocalTime(v.timezone);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setFields({});
    setError(null);
    const res = await api("/api/workspace", {
      method: "PATCH",
      body: {
        name: v.name,
        timezone: v.timezone,
        requireApproval: v.requireApproval,
        requireAiReview: v.requireAiReview,
        utm,
        shortLinks,
        altTextPolicy: v.altTextPolicy,
        stripMediaMetadata: v.stripMediaMetadata,
        jitterMinutes: { min: Number(v.jitterMin), max: Number(v.jitterMax) },
      },
    });
    setPending(false);
    if (res.ok) {
      setSaved(true);
      router.refresh();
    } else {
      setFields(res.fields);
      setError(Object.keys(res.fields).length ? "Some fields need attention." : res.message);
    }
  }

  const jitterError = fields["jitterMinutes.min"] ?? fields["jitterMinutes.max"] ?? fields.jitterMinutes;

  return (
    <form onSubmit={save} noValidate>
      {error && <Notice tone="err" className="mb-4">{error}</Notice>}
      <Card>
        <fieldset disabled={disabled} className="divide-y">
          <Section title="General" description="How this workspace appears, and the clock schedules use.">
            <Field label="Workspace name" error={fields.name}>
              {(p) => <Input {...p} value={v.name} onChange={(e) => set("name", e.target.value)} maxLength={80} />}
            </Field>
            <Field
              label="Time zone"
              error={fields.timezone}
              hint={localTime ? `Schedules are entered in this zone. It’s ${localTime} there now.` : "Schedules are entered in this zone."}
            >
              {(p) => (
                <>
                  <Input {...p} list="ws-tz" value={v.timezone} onChange={(e) => set("timezone", e.target.value)} spellCheck={false} />
                  <datalist id="ws-tz">
                    {zones.map((z) => (
                      <option key={z} value={z} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
          </Section>

          <Section title="Approval" description="Someone with the approver or owner role signs off before anything goes out.">
            <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
              <span>
                <span className="block font-semibold">Posts need approval before they publish</span>
                <span className="mt-0.5 block text-sm text-ink-2">
                  Recommended while you use AI drafts. Turn off if one person writes and publishes everything.
                </span>
              </span>
              <Switch checked={v.requireApproval} onCheckedChange={(on) => set("requireApproval", on)} />
            </label>
          </Section>

          <Section title="AI review" description="AI output is a draft. With this on, each AI-written field must be read and marked as good (or edited) before the post can go out.">
            <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
              <span>
                <span className="block font-semibold">Every AI-written field must be reviewed</span>
                <span className="mt-0.5 block text-sm text-ink-2">
                  Recommended. If you turn it off, AI text can be published without anyone marking it as read. Links nobody gave and banned claims still block.
                </span>
              </span>
              <Switch checked={v.requireAiReview} onCheckedChange={(on) => set("requireAiReview", on)} />
            </label>
            {!v.requireAiReview && initial.requireAiReview && (
              <Notice tone="warn">After saving, posts can go out with AI text nobody has read. Approval, if on, is then the only human check.</Notice>
            )}
          </Section>

          <UtmSection utm={utm} onChange={setUtm} fields={fields} />

          <ShortLinkSection value={shortLinks} onChange={setShort} />

          <Section title="Images without alt text" description="Alt text describes an image for people using screen readers.">
            <div role="radiogroup" aria-label="Images without alt text" className="grid gap-3 sm:grid-cols-2">
              <PolicyCard
                value="block"
                current={v.altTextPolicy}
                onSelect={(p) => set("altTextPolicy", p)}
                icon={ShieldCheck}
                title="Block publishing"
                body="A post can’t be scheduled until every image has alt text or is marked decorative."
              />
              <PolicyCard
                value="warn"
                current={v.altTextPolicy}
                onSelect={(p) => set("altTextPolicy", p)}
                icon={TriangleAlert}
                title="Warn only"
                body="The composer shows a warning, but the post can still go out."
              />
            </div>
          </Section>

          <Section title="Photo and video privacy" description="Phones save where a photo was taken inside the file. Anyone who downloads it from a post can read that.">
            <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
              <span>
                <span className="block font-semibold">Remove location and camera details from uploads</span>
                <span className="mt-0.5 block text-sm text-ink-2">
                  GPS location, device, and capture date are stripped before a file is stored. Applies to new uploads. Recommended.
                </span>
              </span>
              <Switch checked={v.stripMediaMetadata} onCheckedChange={(on) => set("stripMediaMetadata", on)} />
            </label>
          </Section>

          <Section
            title="Spread across accounts"
            description="Identical posts landing on many accounts in the same second can get flagged as spam. Each account gets a random delay in this range."
          >
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <MinutesInput label="Shortest delay" value={v.jitterMin} onChange={(x) => set("jitterMin", x)} invalid={!!fields["jitterMinutes.min"]} />
                <span className="text-ink-2">to</span>
                <MinutesInput label="Longest delay" value={v.jitterMax} onChange={(x) => set("jitterMax", x)} invalid={!!fields["jitterMinutes.max"]} />
              </div>
              {jitterError ? (
                <p className="mt-2 text-sm text-err">{jitterError}</p>
              ) : (
                <p className="mt-2 text-sm text-ink-2">{jitterExample(v.jitterMin, v.jitterMax)}</p>
              )}
            </div>
          </Section>
        </fieldset>

        {!disabled && (
          <div className="flex items-center justify-end gap-3 rounded-b-xl border-t bg-sunken/50 px-6 py-4">
            {saved && !dirty ? (
              <span role="status" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ok">
                <Check className="size-4" aria-hidden />
                Saved
              </span>
            ) : dirty ? (
              <span className="text-sm text-ink-2">You have unsaved changes</span>
            ) : null}
            {dirty && (
              <Button
                variant="ghost"
                onClick={() => {
                  setV(initial);
                  setUtmState(initialUtm);
                  setShortState(initialShort);
                  setFields({});
                  setError(null);
                }}
              >
                Discard
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={pending || !dirty}>
              {pending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        )}
      </Card>
    </form>
  );
}

function PolicyCard({
  value,
  current,
  onSelect,
  icon: Icon,
  title,
  body,
}: {
  value: Policy;
  current: Policy;
  onSelect: (p: Policy) => void;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  body: string;
}) {
  const on = current === value;
  return (
    <label
      className={cn(
        "relative flex cursor-pointer flex-col rounded-lg border p-4 transition-colors has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10",
        on ? "border-accent bg-accent-wash/60 ring-1 ring-accent" : "hover:border-rule-strong",
      )}
    >
      <input type="radio" name="altTextPolicy" value={value} checked={on} onChange={() => onSelect(value)} className="sr-only" />
      <span className="flex items-center justify-between">
        <span className={cn("grid size-8 place-items-center rounded-lg", on ? "bg-accent text-white" : "bg-sunken text-ink-2")}>
          <Icon className="size-4" aria-hidden />
        </span>
        <span className={cn("grid size-4 place-items-center rounded-full border", on ? "border-accent bg-accent" : "border-rule-strong bg-surface")} aria-hidden>
          {on && <span className="size-1.5 rounded-full bg-white" />}
        </span>
      </span>
      <span className="mt-3 font-semibold">{title}</span>
      <span className="mt-0.5 text-sm text-ink-2">{body}</span>
    </label>
  );
}

function MinutesInput({ label, value, onChange, invalid }: { label: string; value: string; onChange: (v: string) => void; invalid: boolean }) {
  return (
    <label className="relative">
      <span className="sr-only">{label}, in minutes</span>
      <Input
        type="number"
        inputMode="numeric"
        min={0}
        max={120}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        className="num w-28 pr-12"
      />
      <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-ink-3">min</span>
    </label>
  );
}

function jitterExample(min: string, max: string) {
  const a = Number(min);
  const b = Number(max);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a) return "Use whole minutes from 0 to 120.";
  if (b === 0) return "Every account gets the post at exactly the scheduled time.";
  const at = (m: number) => `${10 + Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  return `A post scheduled for 10:00 reaches each account between ${at(a)} and ${at(b)}.`;
}

/** Current time in a zone, computed after mount so server and client markup match. */
function useLocalTime(timezone: string) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    try {
      setText(new Intl.DateTimeFormat("en-IN", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date()));
    } catch {
      setText(null);
    }
  }, [timezone]);
  return text;
}

/** PostHub short links: which platforms' links are swapped for counted ones. */
function ShortLinkSection({ value, onChange }: { value: ShortLinkSettings; onChange: (v: ShortLinkSettings) => void }) {
  return (
    <Section
      title="Short links"
      description="Links in posts become short PostHub links, so Analytics can count the clicks on each post and account."
      aside={
        <p className="mt-3 text-sm text-ink-3">
          Clicks from link previews and bots aren’t counted, and nothing about the reader is kept: only a count per link per day. Links keep their UTM tags; the short link sends readers on to them.
        </p>
      }
    >
      <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
        <span>
          <span className="block font-semibold">Shorten links and count clicks</span>
          <span className="mt-0.5 block text-sm text-ink-2">Applies to posts sent from now on. Links already posted keep working.</span>
        </span>
        <Switch checked={value.enabled} onCheckedChange={(on) => onChange({ ...value, enabled: on })} />
      </label>
      {value.enabled && (
        <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">On these platforms</legend>
          {PLATFORMS.map((p) => (
            <label key={p} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
              <span className="flex min-w-0 items-center gap-2">
                <PlatformIcon platform={p} />
                <span className="min-w-0">
                  <span className="block font-medium">{PLATFORM_INFO[p].name}</span>
                  {p === "instagram" && <span className="block text-xs text-ink-3">Caption links can’t be tapped there</span>}
                </span>
              </span>
              <Switch checked={value.platforms[p]} onCheckedChange={(on) => onChange({ ...value, platforms: { ...value.platforms, [p]: on } })} aria-label={`Short links on ${PLATFORM_INFO[p].name}`} />
            </label>
          ))}
        </fieldset>
      )}
    </Section>
  );
}

/** Link tracking: UTM tags on links to the workspace's own sites, per platform. */
function UtmSection({ utm, onChange, fields }: { utm: UtmSettings; onChange: (u: UtmSettings) => void; fields: Record<string, string> }) {
  const domainError = Object.entries(fields).find(([k]) => k.startsWith("utm.domains"))?.[1];
  const ruleError = (p: PlatformId, f: "source" | "medium") => fields[`utm.platforms.${p}.${f}`];
  const sample = utm.domains[0] ?? "yoursite.com";
  const rule = utm.platforms.instagram;
  const example = `https://${sample}/menu?utm_source=${encodeURIComponent(rule.source)}&utm_medium=${encodeURIComponent(rule.medium)}&utm_campaign=monsoon-menu${utm.content === "account" ? "&utm_content=kulhadcafe" : ""}`;
  const setRule = (p: PlatformId, f: "source" | "medium", value: string) => onChange({ ...utm, platforms: { ...utm.platforms, [p]: { ...utm.platforms[p], [f]: value } } });

  return (
    <Section
      title="Link tracking (UTM)"
      description="Tags links to your own site with where the visitor came from, so your analytics can tell platforms and accounts apart."
      aside={
        <p className="mt-3 text-sm text-ink-3">
          Links to other sites, links that already have UTM tags, and Medium’s original-link setting are never changed. The campaign is the post’s own, else its URL slug, else its title.
        </p>
      }
    >
      <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
        <span>
          <span className="block font-semibold">Add UTM tags to links to your site</span>
          <span className="mt-0.5 block text-sm text-ink-2">Previews show the links exactly as they go out.</span>
        </span>
        <Switch checked={utm.enabled} onCheckedChange={(on) => onChange({ ...utm, enabled: on })} />
      </label>

      {utm.enabled && (
        <>
          <Field label="Your domains" error={domainError} hint={utm.domains.length ? "Subdomains count too (shop.example.com)." : "Add at least one, or nothing is tagged. Subdomains count too."}>
            {(p) => <TokenInput {...p} value={utm.domains} onChange={(d) => onChange({ ...utm, domains: d })} placeholder="example.com" max={50} />}
          </Field>

          <div>
            <p className="text-sm font-semibold">Per platform</p>
            <div className="mt-1.5 overflow-hidden rounded-lg border">
              <div className="grid grid-cols-[minmax(0,1fr)_9rem_9rem] gap-3 border-b bg-sunken/50 px-3 py-2 text-xs font-semibold text-ink-3">
                <span>Platform</span>
                <span>utm_source</span>
                <span>utm_medium</span>
              </div>
              <ul className="divide-y">
                {PLATFORMS.map((p) => (
                  <li key={p} className="grid grid-cols-[minmax(0,1fr)_9rem_9rem] items-center gap-3 px-3 py-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                      <PlatformIcon platform={p} />
                      <span className="truncate">{PLATFORM_INFO[p].name}</span>
                    </span>
                    <Input
                      aria-label={`${PLATFORM_INFO[p].name} utm_source`}
                      value={utm.platforms[p].source}
                      onChange={(e) => setRule(p, "source", e.target.value)}
                      aria-invalid={!!ruleError(p, "source") || undefined}
                      title={ruleError(p, "source")}
                      className="h-9"
                      maxLength={100}
                    />
                    <Input
                      aria-label={`${PLATFORM_INFO[p].name} utm_medium`}
                      value={utm.platforms[p].medium}
                      onChange={(e) => setRule(p, "medium", e.target.value)}
                      aria-invalid={!!ruleError(p, "medium") || undefined}
                      title={ruleError(p, "medium")}
                      className="h-9"
                      maxLength={100}
                    />
                  </li>
                ))}
              </ul>
            </div>
            {Object.keys(fields).some((k) => k.startsWith("utm.platforms")) && <p className="mt-2 text-sm text-err">Each platform needs a source and a medium (letters, digits, spaces and . _ - + /).</p>}
          </div>

          <div role="radiogroup" aria-label="utm_content" className="flex flex-col gap-2">
            <p className="text-sm font-semibold">utm_content</p>
            {(
              [
                ["account", "The account’s handle", "Tells two Instagram accounts apart in analytics. Each account can set its own in its settings."],
                ["none", "Leave it out", "Only platform and campaign are tracked."],
              ] as const
            ).map(([val, title, body]) => (
              <label key={val} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10", utm.content === val && "border-accent bg-accent-wash/50")}>
                <input type="radio" name="utmContent" value={val} checked={utm.content === val} onChange={() => onChange({ ...utm, content: val })} className="mt-1 accent-[var(--ph-accent)]" />
                <span>
                  <span className="block text-sm font-semibold">{title}</span>
                  <span className="block text-sm text-ink-2">{body}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="rounded-lg bg-sunken px-3 py-2.5 text-sm">
            <p className="text-xs font-semibold text-ink-3">An Instagram post linking to /menu becomes</p>
            <p className="mt-1 font-mono text-xs break-all text-ink">{example}</p>
          </div>
        </>
      )}
    </Section>
  );
}
