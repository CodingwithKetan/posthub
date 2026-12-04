"use client";

import Link from "next/link";
import { useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { WHATSAPP_FIELD_SOURCES, getAt, templateProblem, templateSlots, type WhatsAppTemplateDef } from "@posthub/core";
import type { ContactListDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import { Notice } from "@/components/ui/misc";
import { cn, plural } from "@/lib/utils";

export type WhatsAppNumber = { accountId: string; displayName: string; handle: string | null; templates: WhatsAppTemplateDef[]; syncedAt: string | null };
export type WhatsAppData = { numbers: WhatsAppNumber[]; lists: ContactListDTO[] };

type Source = { kind: "field"; pointer: string } | { kind: "literal"; value: string } | { kind: "contact"; field: "name"; fallback: string };
type Variable = { component: "header" | "body" | "button"; key: string; source: Source };
type Chosen = { name: string; language: string; variables: Variable[] };

const tkey = (t: { name: string; language: string }) => `${t.name}|${t.language}`;
const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

/** The template definition the post picked, from the first number that has it. Null: picked, but no number has it. */
export function chosenTemplate(pkg: unknown, data: WhatsAppData | null): WhatsAppTemplateDef | null | undefined {
  const t = getAt(pkg, "/platformOverrides/whatsapp/template") as { name?: string; language?: string } | undefined;
  if (!t?.name || !data) return undefined;
  for (const n of data.numbers) {
    const d = n.templates.find((x) => x.name === t.name && x.language === t.language);
    if (d) return d;
  }
  return null;
}

/**
 * WhatsApp settings: who receives it (contact lists), which approved template, and where each of
 * the template's variables comes from. Templates are written and approved in WhatsApp Manager.
 */
export function WhatsAppOptions({ pkg, data, loading, onSet, onRefresh }: { pkg: unknown; data: WhatsAppData | null; loading: boolean; onSet: (ptr: string, v: unknown) => void; onRefresh: () => Promise<string | null> }) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const listIds = ((getAt(pkg, "/platformOverrides/whatsapp/listIds") as string[] | undefined) ?? []).filter(Boolean);
  const chosen = getAt(pkg, "/platformOverrides/whatsapp/template") as Chosen | undefined;
  const vars = chosen?.variables ?? [];

  if (loading || !data) {
    return (
      <p className="flex items-center gap-2 text-sm text-ink-2">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Loading templates and lists…
      </p>
    );
  }

  // Templates by name+language across numbers; usable ones first.
  const all = new Map<string, { def: WhatsAppTemplateDef; numbers: string[] }>();
  for (const n of data.numbers) for (const t of n.templates) {
    const e = all.get(tkey(t));
    if (e) e.numbers.push(n.displayName);
    else all.set(tkey(t), { def: t, numbers: [n.displayName] });
  }
  const usable = [...all.values()].filter((t) => !templateProblem(t.def));
  const unusable = all.size - usable.length;
  const def = chosen ? all.get(tkey(chosen))?.def : undefined;
  const missingOn = chosen && def ? data.numbers.filter((n) => !n.templates.some((t) => tkey(t) === tkey(chosen))).map((n) => n.displayName) : [];

  const setTemplate = (key: string) => {
    if (!key) return onSet("/platformOverrides/whatsapp/template", undefined);
    const t = all.get(key)!.def;
    const slots = templateSlots(t);
    // Keep mappings for variables the new template also has.
    const kept = vars.filter((v) => slots.some((s) => s.component === v.component && s.key === v.key));
    onSet("/platformOverrides/whatsapp/template", { name: t.name, language: t.language, variables: kept });
  };
  const setVar = (component: Variable["component"], key: string, source: Source | null) => {
    if (!chosen) return;
    const rest = vars.filter((v) => !(v.component === component && v.key === key));
    onSet("/platformOverrides/whatsapp/template", { ...chosen, variables: source ? [...rest, { component, key, source }] : rest });
  };

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    const err = await onRefresh();
    setRefreshing(false);
    setRefreshError(err);
  }

  const fieldValue = (ptr: string) => {
    const v = getAt(pkg, ptr);
    return typeof v === "string" ? v.trim() : "";
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Who */}
      <fieldset>
        <legend className="text-sm font-semibold">Send to</legend>
        {data.lists.length === 0 ? (
          <Notice className="mt-2">
            No contact lists yet. <Link href="/contacts" className="font-semibold underline underline-offset-2">Add contacts</Link> who opted in, then pick their list here.
          </Notice>
        ) : (
          <>
            <div className="mt-2 grid gap-2">
              {data.lists.map((l) => {
                const on = listIds.includes(l.id);
                return (
                  <label key={l.id} className={cn("flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5", on ? "border-accent bg-accent-wash/40" : "hover:bg-sunken/60")}>
                    <Checkbox checked={on} onCheckedChange={(c) => onSet("/platformOverrides/whatsapp/listIds", c ? [...listIds, l.id] : listIds.filter((x) => x !== l.id))} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{l.name}</span>
                      <span className="num block text-xs text-ink-3">
                        {plural(l.reachable, "person", "people")}
                        {l.optedOut ? ` · ${l.optedOut} opted out` : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-sm text-ink-2">Only people who opted in and haven’t opted out get it. Someone on two lists gets it once.</p>
          </>
        )}
      </fieldset>

      {/* Template */}
      <div>
        <div className="flex items-end justify-between gap-3">
          <label htmlFor="wa-template" className="text-sm font-semibold">
            Template
          </label>
          {data.numbers.length > 0 && (
            <button type="button" onClick={refresh} disabled={refreshing} className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-2 hover:text-ink disabled:opacity-60">
              {refreshing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
              Refresh from WhatsApp
            </button>
          )}
        </div>
        {data.numbers.length === 0 ? (
          <Notice className="mt-2">
            Connect a WhatsApp business number on the <Link href="/accounts" className="font-semibold underline underline-offset-2">Accounts</Link> page first. Its approved templates appear here.
          </Notice>
        ) : (
          <>
            <Select id="wa-template" className="mt-1.5 w-full" value={chosen ? tkey(chosen) : ""} onChange={(e) => setTemplate(e.target.value)}>
              <option value="">Choose an approved template…</option>
              {usable.map(({ def: t }) => (
                <option key={tkey(t)} value={tkey(t)}>
                  {t.name} · {t.language} · {cap(t.category)}
                </option>
              ))}
              {chosen && !usable.some((t) => tkey(t.def) === tkey(chosen)) && <option value={tkey(chosen)}>{chosen.name} · {chosen.language} (can’t be used)</option>}
            </Select>
            <p className="mt-1.5 text-sm text-ink-2">
              Write and submit templates in WhatsApp Manager; Meta approves them, usually within a day.
              {unusable > 0 && ` ${plural(unusable, "other template isn’t", "other templates aren’t")} approved or usable yet.`}
            </p>
            {missingOn.length > 0 && <p className="mt-1 text-sm text-warn">Not on {missingOn.join(", ")}: posts to {missingOn.length === 1 ? "that number" : "those numbers"} will be blocked.</p>}
            {refreshError && <Notice tone="err" className="mt-2">{refreshError}</Notice>}
          </>
        )}
      </div>

      {/* Variables */}
      {def && templateSlots(def).length > 0 && (
        <fieldset>
          <legend className="text-sm font-semibold">Fill in the template</legend>
          <p className="text-sm text-ink-2">Each variable takes a field of this post, a fixed text, or the person’s name.</p>
          <div className="mt-3 flex flex-col gap-3">
            {templateSlots(def).map((slot) => {
              const v = vars.find((x) => x.component === slot.component && x.key === slot.key);
              const src = v?.source;
              const mode = !src ? "" : src.kind === "field" ? `field:${src.pointer}` : src.kind;
              return (
                <div key={`${slot.component}:${slot.key}`} className="grid items-start gap-2 rounded-lg border p-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
                  <div className="pt-1.5">
                    <p className="font-mono text-sm font-semibold">{slot.component === "button" ? "Link" : `{{${slot.key}}}`}</p>
                    <p className="text-xs text-ink-3">{slot.component === "header" ? "Header" : slot.component === "button" ? slot.label.replace(/^Link of /, "") : "Body"}</p>
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <Select
                      aria-label={`Value for ${slot.label}`}
                      value={mode}
                      onChange={(e) => {
                        const m = e.target.value;
                        if (!m) setVar(slot.component, slot.key, null);
                        else if (m === "contact") setVar(slot.component, slot.key, { kind: "contact", field: "name", fallback: "there" });
                        else if (m === "literal") setVar(slot.component, slot.key, { kind: "literal", value: "" });
                        else setVar(slot.component, slot.key, { kind: "field", pointer: m.slice(6) });
                      }}
                      className={cn(!src && "text-ink-3")}
                    >
                      <option value="">Choose…</option>
                      {slot.component !== "button" && <option value="contact">The person’s name</option>}
                      <optgroup label="From this post">
                        {WHATSAPP_FIELD_SOURCES.map((f) => (
                          <option key={f.pointer} value={`field:${f.pointer}`}>
                            {f.label}
                            {fieldValue(f.pointer) ? "" : " (empty)"}
                          </option>
                        ))}
                      </optgroup>
                      <option value="literal">Fixed text</option>
                    </Select>
                    {src?.kind === "literal" && (
                      <Input aria-label={`Text for ${slot.label}`} value={src.value} maxLength={1024} placeholder={slot.example ? `e.g. ${slot.example}` : ""} onChange={(e) => setVar(slot.component, slot.key, { kind: "literal", value: e.target.value })} />
                    )}
                    {src?.kind === "contact" && (
                      <label className="flex items-center gap-2 text-sm text-ink-2">
                        <span className="shrink-0">If there’s no name:</span>
                        <Input className="h-8" value={src.fallback} maxLength={60} onChange={(e) => setVar(slot.component, slot.key, { kind: "contact", field: "name", fallback: e.target.value })} />
                      </label>
                    )}
                    {src?.kind === "field" && <p className="line-clamp-2 text-sm text-ink-2">{fieldValue(src.pointer) || <span className="text-warn">This field is empty.</span>}</p>}
                    {!src && slot.example && <p className="text-xs text-ink-3">Meta’s example: “{slot.example}”</p>}
                  </div>
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
