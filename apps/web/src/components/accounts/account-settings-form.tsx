"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { UTM_DEFAULTS, graphemeLength, slugifyParam, type PostingWindow, type UtmSettings } from "@posthub/core";
import type { AccountDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Notice } from "@/components/ui/misc";
import { TokenInput } from "@/components/ui/token-input";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const LANGUAGES = ["en", "hi", "mr", "gu", "ta", "te", "bn", "kn", "ml", "pa", "ur", "es", "fr", "de", "pt-BR", "ar"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function AccountSettingsForm({ account, disabled, utm: wsUtm }: { account: AccountDTO; disabled: boolean; utm?: UtmSettings }) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(account.displayName);
  const [labels, setLabels] = useState(account.labels);
  const [language, setLanguage] = useState(account.defaultLanguage ?? "");
  const [timezone, setTimezone] = useState(account.timezone ?? "");
  const [tags, setTags] = useState(account.defaultTags);
  const [hashtags, setHashtags] = useState(account.defaultHashtags);
  const [signature, setSignature] = useState(account.defaultSignature);
  const [dailyCap, setDailyCap] = useState(account.dailyCap?.toString() ?? "");
  const [windows, setWindows] = useState<PostingWindow[]>(account.postingWindows);
  const [utm, setUtm] = useState({ off: false, source: "", medium: "", content: "", ...(account.utm ?? {}) });

  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [pending, setPending] = useState(false);

  const zones = useMemo(() => {
    const list = Intl.supportedValuesOf("timeZone");
    return list.includes("Asia/Kolkata") ? list : ["Asia/Kolkata", ...list];
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setMessage(null);
    setFields({});
    const res = await api(`/api/accounts/${account.id}`, {
      method: "PATCH",
      body: {
        displayName,
        labels,
        defaultLanguage: language.trim() || null,
        timezone: timezone.trim() || null,
        defaultTags: tags,
        defaultHashtags: hashtags,
        defaultSignature: signature,
        dailyCap: dailyCap.trim() ? Number(dailyCap) : null,
        postingWindows: windows,
        utm,
      },
    });
    setPending(false);
    if (res.ok) {
      setMessage({ tone: "ok", text: "Saved." });
      router.refresh();
    } else {
      setFields(res.fields);
      setMessage({ tone: "err", text: Object.keys(res.fields).length ? "Some fields need attention." : res.message });
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-5" noValidate>
      <fieldset disabled={disabled} className="contents">
        <Field label="Display name" error={fields.displayName} hint="Only shown inside PostHub.">
          {(p) => <Input {...p} value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={120} />}
        </Field>

        <Field label="Labels" error={fields.labels} hint="For finding and filtering accounts, e.g. a client name or language.">
          {(p) => <TokenInput {...p} value={labels} onChange={setLabels} max={20} placeholder="Type a label and press Enter" disabled={disabled} />}
        </Field>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Language" error={fields.defaultLanguage} hint="Blank uses the post’s language.">
            {(p) => (
              <>
                <Input {...p} list="language-options" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="e.g. hi" />
                <datalist id="language-options">
                  {LANGUAGES.map((l) => (
                    <option key={l} value={l} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label="Time zone" error={fields.timezone} hint="Blank uses the workspace time zone.">
            {(p) => (
              <>
                <Input {...p} list="tz-options" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="e.g. Asia/Kolkata" />
                <datalist id="tz-options">
                  {zones.map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </div>

        <Field label="Default hashtags" error={fields.defaultHashtags} hint="Added to every post here unless you remove them on the post.">
          {(p) => <TokenInput {...p} value={hashtags} onChange={setHashtags} prefix="#" placeholder="MorningRoutine" disabled={disabled} />}
        </Field>

        <Field label="Default tags" error={fields.defaultTags} hint="Topic tags, used for YouTube tags and Medium tags.">
          {(p) => <TokenInput {...p} value={tags} onChange={setTags} placeholder="skincare" disabled={disabled} />}
        </Field>

        <Field label="Signature" error={fields.defaultSignature} hint="Appended to the end of the text, e.g. a footer with your website." counter={{ count: graphemeLength(signature), max: 500 }}>
          {(p) => <Textarea {...p} value={signature} onChange={(e) => setSignature(e.target.value)} rows={2} />}
        </Field>

        <Field label="Daily limit" error={fields.dailyCap} hint="Posts beyond this many per day are held until the next day. Blank means no limit.">
          {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={500} value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} className="w-32" />}
        </Field>

        <PostingWindows value={windows} onChange={setWindows} errors={fields} disabled={disabled} />

        <AccountUtm account={account} value={utm} onChange={setUtm} ws={wsUtm} errors={fields} />
      </fieldset>

      {!disabled && (
        <div className="flex items-center gap-3 border-t pt-4">
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : "Save changes"}
          </Button>
          {message && (
            <span role="status" className={cn("text-sm", message.tone === "ok" ? "text-ok" : "text-err")}>
              {message.text}
            </span>
          )}
        </div>
      )}
    </form>
  );
}

function PostingWindows({
  value,
  onChange,
  errors,
  disabled,
}: {
  value: PostingWindow[];
  onChange: (v: PostingWindow[]) => void;
  errors: Record<string, string>;
  disabled: boolean;
}) {
  const update = (i: number, patch: Partial<PostingWindow>) => onChange(value.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const toggleDay = (i: number, d: number) => {
    const days = value[i]!.days.includes(d) ? value[i]!.days.filter((x) => x !== d) : [...value[i]!.days, d].sort();
    update(i, { days });
  };
  const windowError = (i: number) =>
    Object.entries(errors).find(([k]) => k.startsWith(`postingWindows.${i}`))?.[1];

  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="text-sm font-medium">Posting hours</p>
        <p className="text-sm text-ink-2">Scheduled posts for this account are placed inside these hours. With none set, any time is allowed.</p>
      </div>
      {value.length > 0 && (
        <ul className="flex flex-col divide-y rounded border">
          {value.map((w, i) => (
            <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
              <div role="group" aria-label={`Days for window ${i + 1}`} className="flex gap-0.5">
                {DAYS.map((label, d) => {
                  const on = w.days.includes(d);
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleDay(i, d)}
                      className={cn(
                        "h-7 w-9 rounded-sm text-sm",
                        on ? "bg-accent-wash font-medium text-ink shadow-[inset_0_0_0_1px_var(--ph-accent)]" : "text-ink-2 hover:bg-sunken",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 text-sm">
                <Input type="time" aria-label="From" value={w.start} onChange={(e) => update(i, { start: e.target.value })} className="h-7 w-28" />
                <span className="text-ink-2">to</span>
                <Input type="time" aria-label="Until" value={w.end} onChange={(e) => update(i, { end: e.target.value })} className="h-7 w-28" />
              </div>
              <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} className="ml-auto">
                Remove
              </Button>
              {windowError(i) && <p className="w-full text-sm text-err">{windowError(i)}</p>}
            </li>
          ))}
        </ul>
      )}
      {!disabled && value.length < 14 && (
        <Button
          size="sm"
          className="self-start"
          onClick={() => onChange([...value, { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }])}
        >
          Add posting hours
        </Button>
      )}
    </div>
  );
}

/** This account's UTM tags: off, or other values than the workspace's rule for its platform. */
function AccountUtm({
  account,
  value,
  onChange,
  ws,
  errors,
}: {
  account: AccountDTO;
  value: { off: boolean; source: string; medium: string; content: string };
  onChange: (v: { off: boolean; source: string; medium: string; content: string }) => void;
  ws?: UtmSettings;
  errors: Record<string, string>;
}) {
  const rule = { ...UTM_DEFAULTS.platforms[account.platform], ...ws?.platforms?.[account.platform] };
  const auto = ws?.content === "none" ? "" : slugifyParam(account.handle || account.displayName);
  const active = ws?.enabled !== false && (ws?.domains.length ?? 0) > 0;
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">Link tracking (UTM)</legend>
      <p className="-mt-1 text-sm text-ink-2">
        {active
          ? `Links to ${ws!.domains.join(", ")} get UTM tags. Blank fields use the workspace’s values.`
          : "Link tracking is off for the workspace, or no domains are set. Owners set it up in Workspace settings."}
      </p>
      <label className="flex items-center gap-2.5 text-sm">
        <Checkbox checked={value.off} onCheckedChange={(on) => onChange({ ...value, off: on === true })} />
        Don’t add UTM tags to this account’s links
      </label>
      {!value.off && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="utm_source" error={errors["utm.source"]}>
            {(p) => <Input {...p} value={value.source} onChange={(e) => onChange({ ...value, source: e.target.value })} placeholder={rule.source} maxLength={100} />}
          </Field>
          <Field label="utm_medium" error={errors["utm.medium"]}>
            {(p) => <Input {...p} value={value.medium} onChange={(e) => onChange({ ...value, medium: e.target.value })} placeholder={rule.medium} maxLength={100} />}
          </Field>
          <Field label="utm_content" error={errors["utm.content"]}>
            {(p) => <Input {...p} value={value.content} onChange={(e) => onChange({ ...value, content: e.target.value })} placeholder={auto || "none"} maxLength={100} />}
          </Field>
        </div>
      )}
    </fieldset>
  );
}
