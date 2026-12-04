"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Check, FileWarning, Link2Off, ShieldAlert, TriangleAlert } from "lucide-react";
import { AI_TASKS, AI_TASK_INFO, EFFORTS, type AiTask, type Effort } from "@posthub/core";
import type { AiConnectionDTO, IWorkspaceAiSettings } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select, Textarea } from "@/components/ui/input";
import { Card, Notice } from "@/components/ui/misc";
import { Section } from "@/components/ui/section";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";

type Choice = { value: string; effort: Effort | "" };
const enc = (connectionId: string, model: string) => `${connectionId}::${model}`;

const EFFORT_LABEL: Record<Effort, string> = { low: "Low: fastest, cheapest", medium: "Medium", high: "High: most careful" };

/** Default model per task, plus the safety settings. One Save for both. */
export function AiDefaultsForm({ connections, settings, disabled }: { connections: AiConnectionDTO[]; settings: IWorkspaceAiSettings; disabled: boolean }) {
  const router = useRouter();
  const initial = useMemo(() => {
    const tasks = {} as Record<AiTask, Choice>;
    for (const t of AI_TASKS) {
      const c = settings.tasks[t];
      tasks[t] = { value: c ? enc(c.connectionId, c.model) : "", effort: c?.effort ?? "" };
    }
    return { tasks, moderation: settings.moderation, bannedClaims: settings.bannedClaims.join("\n") };
  }, [settings]);
  const [v, setV] = useState(initial);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);

  const setTask = (t: AiTask, patch: Partial<Choice>) => {
    setSaved(false);
    setV((prev) => ({ ...prev, tasks: { ...prev.tasks, [t]: { ...prev.tasks[t], ...patch } } }));
  };

  const optionsFor = (t: AiTask) =>
    connections
      .map((c) => ({ c, models: c.models.filter((m) => m.capabilities.includes(AI_TASK_INFO[t].capability)) }))
      .filter((g) => g.models.length > 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    setFields({});
    const tasks = Object.fromEntries(
      AI_TASKS.map((t) => {
        const c = v.tasks[t];
        if (!c.value) return [t, null];
        const [connectionId, model] = c.value.split("::") as [string, string];
        return [t, { connectionId, model, ...(c.effort ? { effort: c.effort } : {}) }];
      }),
    );
    const bannedClaims = v.bannedClaims
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    const res = await api("/api/ai/settings", { method: "PUT", body: { tasks, moderation: v.moderation, bannedClaims } });
    setPending(false);
    if (!res.ok) {
      setFields(res.fields);
      return setError(Object.keys(res.fields).length ? "Some choices need attention." : res.message);
    }
    setSaved(true);
    router.refresh();
  }

  const claimCount = v.bannedClaims.split("\n").filter((s) => s.trim()).length;

  return (
    <form onSubmit={save} noValidate>
      {error && <Notice tone="err" className="mb-4">{error}</Notice>}
      <Card>
        <fieldset disabled={disabled} className="divide-y">
          <Section title="Default models" description="Which model does each job. People can pick a different one for a single generation in the composer.">
            {AI_TASKS.map((t) => {
              const groups = optionsFor(t);
              const choice = v.tasks[t];
              const conn = connections.find((c) => choice.value.startsWith(`${c.id}::`));
              const showEffort = (t === "copywriting" || t === "vision") && conn?.provider === "anthropic";
              const err = fields[`tasks.${t}`];
              return (
                <div key={t} className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_16rem]">
                  <div>
                    <p className="font-semibold">{AI_TASK_INFO[t].name}</p>
                    <p className="text-sm text-ink-2">{AI_TASK_INFO[t].description}</p>
                  </div>
                  <div className="flex flex-col gap-2">
                    {groups.length === 0 ? (
                      <p className="flex h-9 items-center text-sm text-ink-3">No connected model can do this yet.</p>
                    ) : (
                      <Select aria-label={`Model for ${AI_TASK_INFO[t].name}`} value={choice.value} onChange={(e) => setTask(t, { value: e.target.value })} aria-invalid={err ? true : undefined}>
                        <option value="">Not used</option>
                        {groups.map((g) => (
                          <optgroup key={g.c.id} label={g.c.name}>
                            {g.models.map((m) => (
                              <option key={m.id} value={enc(g.c.id, m.id)}>
                                {m.id}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </Select>
                    )}
                    {showEffort && (
                      <Select aria-label={`Effort for ${AI_TASK_INFO[t].name}`} value={choice.effort} onChange={(e) => setTask(t, { effort: e.target.value as Effort | "" })}>
                        <option value="">Effort: model default</option>
                        {EFFORTS.map((ef) => (
                          <option key={ef} value={ef}>
                            Effort: {EFFORT_LABEL[ef]}
                          </option>
                        ))}
                      </Select>
                    )}
                    {err && <p className="text-sm text-err">{err}</p>}
                  </div>
                </div>
              );
            })}
          </Section>

          <Section title="Safety" description="Checks that run on every generation before you see the text. Findings appear next to the field they're about.">
            <div className="grid gap-2 sm:grid-cols-2">
              {[
                { icon: Link2Off, title: "Links not in your brief", body: "Blocked until removed. The AI may only use links you gave it." },
                { icon: ShieldAlert, title: "Banned phrases", body: "Blocked. Your list is below." },
                { icon: FileWarning, title: "Numbers not in your brief", body: "Flagged, so made-up statistics get checked." },
                { icon: TriangleAlert, title: "Promises", body: "“Guaranteed”, “cures”, “risk-free”… flagged for a second look." },
              ].map(({ icon: Icon, title, body }) => (
                <div key={title} className="flex gap-3 rounded-lg bg-sunken/70 p-3">
                  <Icon className="mt-0.5 size-4 shrink-0 text-ink-2" aria-hidden />
                  <div>
                    <p className="text-sm font-semibold">{title}</p>
                    <p className="text-sm text-ink-2">{body}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="-mt-2 text-sm text-ink-3">These always run, on every model.</p>

            <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border p-4 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10">
              <span>
                <span className="block font-semibold">AI safety review</span>
                <span className="mt-0.5 block text-sm text-ink-2">
                  After writing, the writing model reads its own text for harmful content, invented testimonials and risky claims. Adds one call per generation.
                </span>
              </span>
              <Switch
                checked={v.moderation}
                onCheckedChange={(on) => {
                  setSaved(false);
                  setV((p) => ({ ...p, moderation: on }));
                }}
              />
            </label>

            <Field
              label="Banned phrases and claims"
              hint={`One per line. Matching text is blocked, in any language you write it in.${claimCount ? ` ${claimCount} listed.` : ""}`}
              error={fields.bannedClaims}
            >
              {(p) => (
                <Textarea
                  {...p}
                  rows={5}
                  value={v.bannedClaims}
                  onChange={(e) => {
                    setSaved(false);
                    setV((prev) => ({ ...prev, bannedClaims: e.target.value }));
                  }}
                  placeholder={"best in the world\nclinically proven\nlowest price guaranteed"}
                />
              )}
            </Field>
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
              <Button variant="ghost" onClick={() => setV(initial)}>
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
