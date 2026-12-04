"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, X, XCircle } from "lucide-react";
import { AI_CAPABILITIES, AI_PROVIDERS, AI_PROVIDER_INFO, STRUCTURED_MODES, type AiCapability, type AiProviderId, type StructuredMode } from "@posthub/core";
import { SUGGESTED_MODELS, guessCapabilities } from "@posthub/ai/browser";
import type { AiConnectionDTO } from "@posthub/db";
import { ProviderTile } from "@/components/ai/provider-mark";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Modal, ModalClose } from "@/components/ui/modal";
import { Notice } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

export const CAPABILITY_LABEL: Record<AiCapability, string> = { text: "Writing", vision: "Vision", image: "Images", transcription: "Transcription" };

type ProbeResult = { ok: boolean; message: string; models: string[]; modelsError: string | null; structured: { ok: boolean; ms: number; message: string } | null };

// ---------- list ----------
export function AiConnections({ connections, usedBy, canEdit, localHost }: { connections: AiConnectionDTO[]; usedBy: Record<string, string[]>; canEdit: boolean; localHost: string }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {connections.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed px-6 py-10 text-center">
          <div className="flex -space-x-2">
            {AI_PROVIDERS.map((p) => (
              <span key={p} className="rounded-lg ring-2 ring-surface">
                <ProviderTile provider={p} />
              </span>
            ))}
          </div>
          <p className="mt-4 font-semibold">No AI connected yet</p>
          <p className="mt-1 max-w-md text-sm text-ink-2">Connect Claude, OpenAI, Gemini or a model running on your own computer. Keys are encrypted before they're stored and never shown again.</p>
          {canEdit && (
            <Button variant="primary" className="mt-5" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Add connection
            </Button>
          )}
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {connections.map((c) => (
              <ConnectionRow key={c.id} c={c} usedBy={usedBy[c.id] ?? []} canEdit={canEdit} localHost={localHost} />
            ))}
          </ul>
          {canEdit && (
            <div>
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Add connection
              </Button>
            </div>
          )}
        </>
      )}
      {adding && <ConnectionModal open onOpenChange={setAdding} localHost={localHost} />}
    </div>
  );
}

function TestBadge({ c }: { c: AiConnectionDTO }) {
  if (!c.lastTest) return <span className="inline-flex h-6 items-center rounded-full bg-sunken px-2.5 text-xs font-medium text-ink-2">Not tested</span>;
  return (
    <span
      title={c.lastTest.message}
      className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", c.lastTest.ok ? "bg-ok-wash text-ok" : "bg-err-wash text-err")}
    >
      <span className={cn("size-1.5 rounded-full", c.lastTest.ok ? "bg-ok" : "bg-err")} aria-hidden />
      {c.lastTest.ok ? "Working" : "Test failed"} · {relativeTime(c.lastTest.at)}
    </span>
  );
}

function ConnectionRow({ c, usedBy, canEdit, localHost }: { c: AiConnectionDTO; usedBy: string[]; canEdit: boolean; localHost: string }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);

  async function test() {
    setTesting(true);
    setResult(null);
    const model = c.models.find((m) => m.capabilities.includes("text"))?.id;
    const res = await api<ProbeResult>("/api/ai/connections/probe", {
      body: { connectionId: c.id, provider: c.provider, baseUrl: c.baseUrl, structuredMode: c.structuredMode, ...(model ? { model } : {}) },
    });
    setTesting(false);
    setResult(res.ok ? res.data : { ok: false, message: res.message, models: [], modelsError: null, structured: null });
    router.refresh();
  }

  return (
    <li className="rounded-xl border bg-surface p-4 shadow-xs">
      <div className="flex flex-wrap items-start gap-3">
        <ProviderTile provider={c.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="font-semibold">{c.name}</p>
            <TestBadge c={c} />
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-ink-2">
            <span>{AI_PROVIDER_INFO[c.provider].name}</span>
            {c.baseUrl && <span className="truncate font-mono text-xs text-ink-3">{c.baseUrl}</span>}
            <span className="inline-flex items-center gap-1 text-xs text-ink-3">
              <KeyRound className="size-3" aria-hidden />
              {c.hasKey ? "Key saved" : "No key"}
            </span>
          </p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-1">
            <Button size="sm" onClick={test} disabled={testing}>
              {testing ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
              Test
            </Button>
            <Menu
              trigger={
                <button type="button" aria-label={`More actions for ${c.name}`} className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink data-[state=open]:bg-sunken">
                  <MoreHorizontal className="size-4" />
                </button>
              }
            >
              <MenuItem onSelect={() => setEditing(true)}>
                <Pencil aria-hidden />
                Edit
              </MenuItem>
              <MenuItem danger onSelect={() => setDeleting(true)}>
                <Trash2 aria-hidden />
                Delete…
              </MenuItem>
            </Menu>
          </div>
        )}
      </div>

      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Models">
        {c.models.map((m) => (
          <li key={m.id} className="inline-flex h-7 items-center gap-2 rounded-lg bg-sunken px-2.5 text-sm">
            <span className="font-mono text-xs font-medium text-ink">{m.id}</span>
            <span className="text-xs text-ink-3">{m.capabilities.map((cap) => CAPABILITY_LABEL[cap]).join(" · ")}</span>
          </li>
        ))}
      </ul>
      {usedBy.length > 0 && <p className="mt-3 text-sm text-ink-2">Default for {usedBy.join(", ")}.</p>}
      {result && <ProbeNotice r={result} className="mt-3" />}

      {editing && <ConnectionModal open onOpenChange={setEditing} existing={c} localHost={localHost} />}
      <Modal open={deleting} onOpenChange={setDeleting} title={`Delete ${c.name}?`} size="sm" description="Its stored key is deleted too. Drafts and usage history stay.">
        <DeleteConnection c={c} usedBy={usedBy} onDone={() => setDeleting(false)} />
      </Modal>
    </li>
  );
}

function DeleteConnection({ c, usedBy, onDone }: { c: AiConnectionDTO; usedBy: string[]; onDone: () => void }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {usedBy.length > 0 && <Notice tone="warn">It's the default for {usedBy.join(", ")}. Those tasks will have no model until you choose another.</Notice>}
      {error && <Notice tone="err">{error}</Notice>}
      <div className="flex justify-end gap-2">
        <ModalClose asChild>
          <Button variant="ghost">Cancel</Button>
        </ModalClose>
        <Button
          variant="danger-solid"
          disabled={pending}
          onClick={async () => {
            setPending(true);
            const res = await api(`/api/ai/connections/${c.id}`, { method: "DELETE" });
            setPending(false);
            if (!res.ok) return setError(res.message);
            onDone();
            router.refresh();
          }}
        >
          {pending ? "Deleting…" : "Delete connection"}
        </Button>
      </div>
    </div>
  );
}

function ProbeNotice({ r, className }: { r: ProbeResult; className?: string }) {
  const ok = r.ok;
  return (
    <div className={cn("flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm", ok ? "bg-ok-wash" : "bg-err-wash", className)} role="status">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <XCircle className="mt-0.5 size-4 shrink-0 text-err" aria-hidden />}
      <div className="min-w-0 break-words">
        <p className="font-medium text-ink">{r.message}</p>
        {r.structured && r.models.length > 0 && <p className="text-ink-2">Server lists {r.models.length} models.</p>}
        {r.modelsError && r.structured?.ok && <p className="text-ink-2">The model list wasn't available ({r.modelsError}), but the test call worked.</p>}
      </div>
    </div>
  );
}

// ---------- add / edit ----------
type ModelRow = { key: string; id: string; capabilities: AiCapability[]; inputPricePerM: string; outputPricePerM: string };
const rowKey = () => Math.random().toString(36).slice(2);
const priceText = (n: number | null) => (n === null ? "" : String(n));
const toRow = (m: { id: string; capabilities: AiCapability[]; inputPricePerM: number | null; outputPricePerM: number | null }): ModelRow => ({
  key: rowKey(),
  id: m.id,
  capabilities: [...m.capabilities],
  inputPricePerM: priceText(m.inputPricePerM),
  outputPricePerM: priceText(m.outputPricePerM),
});
/** New connections start with the provider's recommended model, if there is one. */
const suggestedRows = (p: AiProviderId) => SUGGESTED_MODELS[p].slice(0, 1).map(toRow);

const MODE_INFO: Record<StructuredMode, { label: string; hint: string }> = {
  json_schema: { label: "JSON schema", hint: "Best. The server enforces the exact shape. Ollama, LM Studio, vLLM and llama.cpp support it." },
  json_object: { label: "JSON mode", hint: "The server guarantees valid JSON; the shape is checked and repaired here." },
  prompt: { label: "Instructions only", hint: "For servers with no JSON support. The shape is described in the prompt, then checked and repaired." },
};

const LOCAL_PRESETS = [
  { name: "Ollama", port: 11434 },
  { name: "LM Studio", port: 1234 },
  { name: "llama.cpp", port: 8080 },
  { name: "vLLM", port: 8000 },
];

export function ConnectionModal({ open, onOpenChange, existing, localHost }: { open: boolean; onOpenChange: (o: boolean) => void; existing?: AiConnectionDTO; localHost: string }) {
  const router = useRouter();
  const formId = useId();
  const [provider, setProvider] = useState<AiProviderId>(existing?.provider ?? "anthropic");
  const [name, setName] = useState(existing?.name ?? "");
  const [nameTouched, setNameTouched] = useState(!!existing);
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? "");
  const [mode, setMode] = useState<StructuredMode>(existing?.structuredMode ?? "json_schema");
  const [timeoutSec, setTimeoutSec] = useState(String(existing?.timeoutSec ?? 300));
  const [models, setModels] = useState<ModelRow[]>(() => (existing ? existing.models.map(toRow) : suggestedRows("anthropic")));
  const [available, setAvailable] = useState<string[] | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "list" | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const info = AI_PROVIDER_INFO[provider];
  const compat = provider === "openai_compatible";
  const defaultName = (p: AiProviderId) => ({ anthropic: "Claude", openai: "OpenAI", gemini: "Gemini", openai_compatible: "Local model" })[p];
  const shownName = nameTouched ? name : name || defaultName(provider);

  function pickProvider(p: AiProviderId) {
    setProvider(p);
    setProbe(null);
    setAvailable(null);
    setModels(suggestedRows(p)); // only reachable when adding: the provider is fixed when editing
  }

  const addModel = (id: string, preset?: { capabilities: AiCapability[]; inputPricePerM: number | null; outputPricePerM: number | null }) => {
    if (models.some((m) => m.id === id)) return;
    setModels((ms) => [
      ...ms.filter((m) => m.id.trim() !== ""),
      { key: rowKey(), id, capabilities: preset?.capabilities ?? guessCapabilities(provider, id), inputPricePerM: priceText(preset?.inputPricePerM ?? null), outputPricePerM: priceText(preset?.outputPricePerM ?? null) },
    ]);
  };
  const updateModel = (key: string, patch: Partial<ModelRow>) => setModels((ms) => ms.map((m) => (m.key === key ? { ...m, ...patch } : m)));

  const probeBody = (model?: string) => ({
    ...(existing ? { connectionId: existing.id } : {}),
    provider,
    apiKey: removeKey ? null : apiKey || undefined,
    baseUrl: baseUrl.trim() || null,
    structuredMode: mode,
    ...(model ? { model } : {}),
  });

  async function listModels() {
    setBusy("list");
    setError(null);
    const res = await api<ProbeResult>("/api/ai/connections/probe", { body: probeBody() });
    setBusy(null);
    if (!res.ok) return setError(res.message);
    if (res.data.modelsError) setProbe(res.data);
    setAvailable(res.data.models);
  }

  async function test() {
    setBusy("test");
    setError(null);
    const model = models.find((m) => m.capabilities.includes("text") && m.id.trim())?.id;
    const res = await api<ProbeResult>("/api/ai/connections/probe", { body: probeBody(model) });
    setBusy(null);
    if (!res.ok) {
      setFields(res.fields);
      return setError(res.message);
    }
    setProbe(res.data);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setFields({});
    setError(null);
    const num = (s: string) => (s.trim() === "" ? null : Number(s));
    const body = {
      name: shownName,
      provider,
      apiKey: removeKey ? null : apiKey || undefined,
      baseUrl: baseUrl.trim() || null,
      structuredMode: mode,
      timeoutSec: Number(timeoutSec),
      models: models.filter((m) => m.id.trim()).map((m) => ({ id: m.id.trim(), capabilities: m.capabilities, inputPricePerM: num(m.inputPricePerM), outputPricePerM: num(m.outputPricePerM) })),
    };
    const res = existing ? await api(`/api/ai/connections/${existing.id}`, { method: "PUT", body }) : await api("/api/ai/connections", { body });
    setBusy(null);
    if (!res.ok) {
      setFields(res.fields);
      return setError(Object.keys(res.fields).length ? "Some fields need attention." : res.message);
    }
    onOpenChange(false);
    router.refresh();
  }

  const suggestions = SUGGESTED_MODELS[provider].filter((s) => !models.some((m) => m.id === s.id));
  const fromServer = (available ?? []).filter((id) => !models.some((m) => m.id === id));

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="lg" title={existing ? `Edit ${existing.name}` : "Add AI connection"} description="Keys are encrypted before they're stored. Nobody can read them back, including you.">
      <form id={formId} onSubmit={save} noValidate className="flex flex-col gap-6">
        {error && <Notice tone="err">{error}</Notice>}

        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Provider</legend>
          <div role="radiogroup" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {AI_PROVIDERS.map((p) => {
              const on = provider === p;
              return (
                <label
                  key={p}
                  className={cn(
                    "flex cursor-pointer flex-col items-start gap-2 rounded-lg border p-3 text-sm font-semibold transition-colors has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10",
                    on ? "border-accent bg-accent-wash/60 ring-1 ring-accent" : "hover:border-rule-strong",
                    existing && !on && "cursor-not-allowed opacity-40",
                  )}
                >
                  <input type="radio" name="provider" className="sr-only" checked={on} disabled={!!existing && !on} onChange={() => pickProvider(p)} />
                  <ProviderTile provider={p} size="sm" />
                  <span className="leading-tight">{AI_PROVIDER_INFO[p].name}</span>
                </label>
              );
            })}
          </div>
          <p className="mt-2 text-sm text-ink-2">{info.hint}</p>
        </fieldset>

        {compat && (
          <div>
            <p className="mb-2 text-sm font-semibold">Running on this computer?</p>
            <div className="flex flex-wrap gap-2">
              {LOCAL_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => {
                    setBaseUrl(`http://${localHost}:${p.port}/v1`);
                    if (!nameTouched) setName(p.name);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-surface px-3 text-sm font-medium hover:bg-sunken"
                >
                  {p.name}
                  <span className="font-mono text-xs text-ink-3">:{p.port}</span>
                </button>
              ))}
            </div>
            {localHost !== "localhost" && <p className="mt-2 text-sm text-ink-2">PostHub is running in Docker, so your computer is reached at <code className="font-mono text-xs">{localHost}</code>.</p>}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={fields.name} hint="Shown when choosing a model.">
            {(p) => (
              <Input
                {...p}
                value={shownName}
                onChange={(e) => {
                  setNameTouched(true);
                  setName(e.target.value);
                }}
                maxLength={60}
              />
            )}
          </Field>
          <Field
            label={info.needsKey ? "API key" : "API key (optional)"}
            error={fields.apiKey}
            hint={existing?.hasKey && !removeKey ? "A key is saved. Leave blank to keep it." : info.needsKey ? undefined : "Only if your server asks for one."}
          >
            {(p) => (
              <div className="flex gap-2">
                <Input
                  {...p}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  disabled={removeKey}
                  placeholder={existing?.hasKey && !removeKey ? "••••••••••••" : provider === "anthropic" ? "sk-ant-…" : ""}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="font-mono"
                />
                {existing?.hasKey && (
                  <Button size="md" variant="ghost" onClick={() => setRemoveKey((r) => !r)} title={removeKey ? "Keep the saved key" : "Remove the saved key"}>
                    {removeKey ? "Undo" : "Remove"}
                  </Button>
                )}
              </div>
            )}
          </Field>
          <Field label={compat ? "Server URL" : "Server URL (optional)"} error={fields.baseUrl} hint={compat ? "The address ending in /v1." : "Leave blank for the official API. Use it for a proxy or gateway."} className="sm:col-span-2">
            {(p) => <Input {...p} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={compat ? `http://${localHost}:11434/v1` : ""} spellCheck={false} className="font-mono" />}
          </Field>
          {compat && (
            <Field label="Structured output" hint={MODE_INFO[mode].hint} error={fields.structuredMode}>
              {(p) => (
                <Select {...p} value={mode} onChange={(e) => setMode(e.target.value as StructuredMode)}>
                  {STRUCTURED_MODES.map((m) => (
                    <option key={m} value={m}>
                      {MODE_INFO[m].label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Time limit per call" error={fields.timeoutSec} hint={compat ? "Local models can be slow; raise this if calls time out." : undefined}>
            {(p) => (
              <div className="relative">
                <Input {...p} type="number" min={10} max={1800} value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} className="num pr-16" />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-ink-3">seconds</span>
              </div>
            )}
          </Field>
        </div>

        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">Models</p>
              <p className="text-sm text-ink-2">What each model may be used for, and its price per million tokens (for cost tracking).</p>
            </div>
            <Button size="sm" variant="ghost" onClick={listModels} disabled={busy !== null}>
              {busy === "list" ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
              Load from server
            </Button>
          </div>
          {fields.models && <p className="mt-2 text-sm text-err">{fields.models}</p>}

          <ul className="mt-3 flex flex-col gap-2">
            {models.map((m, i) => (
              <li key={m.key} className="rounded-lg border p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      aria-label="Model id"
                      value={m.id}
                      onChange={(e) => updateModel(m.key, { id: e.target.value })}
                      onBlur={(e) => {
                        if (e.target.value && m.capabilities.length === 0) updateModel(m.key, { capabilities: guessCapabilities(provider, e.target.value) });
                      }}
                      placeholder="model-id"
                      spellCheck={false}
                      aria-invalid={fields[`models.${i}.id`] ? true : undefined}
                      className="font-mono"
                    />
                    {fields[`models.${i}.id`] && <p className="mt-1 text-sm text-err">{fields[`models.${i}.id`]}</p>}
                  </div>
                  <button type="button" aria-label={`Remove ${m.id || "model"}`} onClick={() => setModels((ms) => ms.filter((x) => x.key !== m.key))} className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink">
                    <X className="size-4" />
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Can be used for">
                    {AI_CAPABILITIES.map((cap) => {
                      const on = m.capabilities.includes(cap);
                      return (
                        <button
                          key={cap}
                          type="button"
                          aria-pressed={on}
                          onClick={() => updateModel(m.key, { capabilities: on ? m.capabilities.filter((c) => c !== cap) : [...m.capabilities, cap] })}
                          className={cn("h-7 rounded-full border px-2.5 text-xs font-semibold transition-colors", on ? "border-accent bg-accent-wash text-accent" : "text-ink-2 hover:bg-sunken")}
                        >
                          {CAPABILITY_LABEL[cap]}
                        </button>
                      );
                    })}
                  </div>
                  {m.capabilities.some((c) => c === "text" || c === "vision") && (
                    <div className="ml-auto flex items-center gap-2 text-sm text-ink-2">
                      <PriceInput label="Input" value={m.inputPricePerM} onChange={(v) => updateModel(m.key, { inputPricePerM: v })} />
                      <PriceInput label="Output" value={m.outputPricePerM} onChange={(v) => updateModel(m.key, { outputPricePerM: v })} />
                    </div>
                  )}
                </div>
                {fields[`models.${i}.capabilities`] && <p className="mt-1 text-sm text-err">Pick at least one use.</p>}
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setModels((ms) => [...ms, { key: rowKey(), id: "", capabilities: [], inputPricePerM: "", outputPricePerM: "" }])}>
              <Plus aria-hidden />
              Add model
            </Button>
            {suggestions.map((s) => (
              <button key={s.id} type="button" onClick={() => addModel(s.id, s)} className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-xs font-medium text-ink-2 hover:border-solid hover:bg-sunken">
                <Plus className="size-3" aria-hidden />
                {s.label}
              </button>
            ))}
          </div>
          {fromServer.length > 0 && (
            <div className="mt-3 rounded-lg bg-sunken p-3">
              <p className="text-xs font-semibold text-ink-2">On the server ({fromServer.length}). Click to add.</p>
              <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                {fromServer.map((id) => (
                  <button key={id} type="button" onClick={() => addModel(id)} className="inline-flex h-7 items-center rounded-md border bg-surface px-2 font-mono text-xs hover:border-accent hover:text-accent">
                    {id}
                  </button>
                ))}
              </div>
            </div>
          )}
          {available && available.length === 0 && !probe && <p className="mt-2 text-sm text-ink-2">The server didn't list any models. Type the model id instead.</p>}
        </div>

        {probe && <ProbeNotice r={probe} />}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
          <Button onClick={test} disabled={busy !== null}>
            {busy === "test" ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            Test connection
          </Button>
          <div className="flex gap-2">
            <ModalClose asChild>
              <Button variant="ghost">Cancel</Button>
            </ModalClose>
            <Button type="submit" variant="primary" disabled={busy !== null}>
              {busy === "save" ? "Saving…" : existing ? "Save changes" : "Add connection"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function PriceInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="relative">
      <span className="sr-only">{label} price, US dollars per million tokens</span>
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-ink-3">$</span>
      <Input type="number" min={0} step="0.01" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label.toLowerCase()} className="num h-8 w-24 pr-2 pl-5 text-sm" />
    </label>
  );
}
