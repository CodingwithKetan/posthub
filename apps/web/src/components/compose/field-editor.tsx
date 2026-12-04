"use client";

import { useId, useState } from "react";
import { Check, CheckCircle2, ChevronDown, Loader2, PenLine, ShieldAlert, Sparkles, TriangleAlert, Wand2, XCircle } from "lucide-react";
import { cleanHashtags, measure, type FieldSpec, type RegeneratePreset } from "@posthub/core";
import type { GuardrailFinding, ModerationFinding } from "@posthub/ai/browser";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui/menu";
import { Modal, ModalClose } from "@/components/ui/modal";
import { TokenInput } from "@/components/ui/token-input";
import { cn } from "@/lib/utils";

export type FieldSource = { source: "manual" | "ai" | "derived"; derivedFrom?: string; reviewedAt?: string } | undefined;
export type FieldConflict = { proposed: unknown };

const TEXT_PRESETS: Array<[RegeneratePreset, string]> = [
  ["shorter", "Shorter"],
  ["longer", "Longer"],
  ["more_formal", "More formal"],
  ["more_casual", "More casual"],
  ["rephrase", "Say it differently"],
];
const LIST_PRESETS: Array<[RegeneratePreset, string]> = [
  ["more_hashtags", "More"],
  ["fewer_hashtags", "Fewer, more relevant"],
  ["rephrase", "Different ones"],
];

export function SourceBadge({ source, onReviewed }: { source: FieldSource; onReviewed?: () => void }) {
  if (!source) return null;
  if (source.source === "manual")
    return (
      <span className="inline-flex h-5 items-center gap-1 rounded-full bg-sunken px-2 text-[11px] font-semibold text-ink-2">
        <PenLine className="size-3" aria-hidden />
        Edited by you
      </span>
    );
  if (source.reviewedAt)
    return (
      <span className="inline-flex h-5 items-center gap-1 rounded-full bg-ok-wash px-2 text-[11px] font-semibold text-ok">
        <CheckCircle2 className="size-3" aria-hidden />
        {source.source === "derived" ? "Derived" : "AI"} · reviewed
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-flex h-5 items-center gap-1 rounded-full bg-warn-wash px-2 text-[11px] font-semibold text-warn">
        <Sparkles className="size-3" aria-hidden />
        {source.source === "derived" ? `From ${source.derivedFrom === "/taxonomy/tags" ? "tags" : "another field"}` : "AI draft"}
      </span>
      {onReviewed && (
        <button
          type="button"
          onClick={onReviewed}
          className="inline-flex h-5 items-center gap-1 rounded-full border border-rule-strong px-2 text-[11px] font-semibold text-ink-2 hover:border-ok hover:bg-ok-wash hover:text-ok"
          title="I've read this and it's right"
        >
          <Check className="size-3" aria-hidden />
          Looks good
        </button>
      )}
    </span>
  );
}

function Counter({ value, spec }: { value: unknown; spec: FieldSpec }) {
  if (spec.kind === "list") {
    const n = Array.isArray(value) ? value.length : 0;
    if (!spec.maxItems) return null;
    const over = n > spec.maxItems;
    return <span className={cn("num text-xs", over ? "font-semibold text-err" : "text-ink-3")}>{n} / {spec.maxItems}</span>;
  }
  const n = measure(typeof value === "string" ? value : "", spec.mode);
  const over = n > spec.max;
  const near = !over && n > spec.max * 0.9;
  return (
    <span className={cn("num text-xs", over ? "font-semibold text-err" : near ? "text-warn" : "text-ink-3")} aria-live="polite">
      {n.toLocaleString("en-IN")} / {spec.max.toLocaleString("en-IN")}
      {spec.mode === "utf8Bytes" ? " bytes" : ""}
    </span>
  );
}

export function FindingList({ findings, moderation }: { findings: GuardrailFinding[]; moderation: ModerationFinding[] }) {
  if (!findings.length && !moderation.length) return null;
  return (
    <ul className="flex flex-col gap-1">
      {findings.map((f, i) => (
        <li key={`g${i}`} className={cn("flex items-start gap-1.5 text-sm", f.severity === "block" ? "text-err" : "text-warn")}>
          {f.severity === "block" ? <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
          <span className="text-ink">{f.message}</span>
        </li>
      ))}
      {moderation.map((m, i) => (
        <li key={`m${i}`} className={cn("flex items-start gap-1.5 text-sm", m.severity === "block" ? "text-err" : "text-warn")}>
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="text-ink">
            <span className="font-semibold">Safety review:</span> {m.reason}
          </span>
        </li>
      ))}
    </ul>
  );
}

function preview(v: unknown) {
  if (Array.isArray(v)) return v.join(", ");
  return String(v ?? "");
}

export function ConflictBox({ current, proposed, onUse, onKeep, label = "The AI suggests" }: { current: unknown; proposed: unknown; onUse: () => void; onKeep: () => void; label?: string }) {
  return (
    <div className="rounded-lg border border-accent/30 bg-accent-wash/50 p-3">
      <p className="text-sm font-semibold text-ink">
        {label} <span className="font-normal text-ink-2">(you edited this field, so it wasn't replaced)</span>
      </p>
      <p className="mt-1.5 line-clamp-6 rounded-md bg-surface px-2.5 py-2 text-sm whitespace-pre-wrap text-ink">{preview(proposed) || <em className="text-ink-3">empty</em>}</p>
      {preview(current) && <p className="mt-1 text-xs text-ink-3">Yours stays unless you choose otherwise.</p>}
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="primary" onClick={onUse}>
          Use suggestion
        </Button>
        <Button size="sm" variant="ghost" onClick={onKeep}>
          Keep mine
        </Button>
      </div>
    </div>
  );
}

export function FieldEditor({
  pointer,
  spec,
  value,
  source,
  findings,
  moderation,
  conflict,
  fallbackText,
  canRegenerate,
  regenerating,
  onChange,
  onReviewed,
  onRegenerate,
  onResolve,
}: {
  pointer: string;
  spec: FieldSpec;
  value: unknown;
  source: FieldSource;
  findings: GuardrailFinding[];
  moderation: ModerationFinding[];
  conflict?: FieldConflict;
  fallbackText?: string;
  canRegenerate: boolean;
  regenerating: boolean;
  onChange: (v: string | string[]) => void;
  onReviewed: () => void;
  onRegenerate: (opts: { preset?: RegeneratePreset; instruction?: string }) => void;
  onResolve: (use: boolean) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const [instruction, setInstruction] = useState("");
  const isHashtags = /hashtags$/.test(pointer);
  const list = spec.kind === "list";
  const blocked = findings.some((f) => f.severity === "block") || moderation.some((m) => m.severity === "block");
  const empty = list ? !Array.isArray(value) || value.length === 0 : !value;
  const placeholder = fallbackText ? `Empty: uses ${fallbackText}` : undefined;

  return (
    <div id={`field-${pointer}`} className={cn("scroll-mt-24 rounded-lg transition-colors", blocked && "-mx-3 border border-err/25 bg-err-wash/30 px-3 py-3")}>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {spec.label}
        </label>
        <SourceBadge source={empty ? undefined : source} onReviewed={onReviewed} />
        <span className="ml-auto flex items-center gap-2">
          <Counter value={value} spec={spec} />
          {canRegenerate && (
            <Menu
              trigger={
                <button
                  type="button"
                  disabled={regenerating}
                  aria-label={`Rewrite ${spec.label} with AI`}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-60 data-[state=open]:bg-sunken"
                >
                  {regenerating ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Wand2 className="size-3.5" aria-hidden />}
                  {regenerating ? "Rewriting…" : "Rewrite"}
                  {!regenerating && <ChevronDown className="size-3" aria-hidden />}
                </button>
              }
            >
              <MenuLabel>{empty ? "Write this field" : "Rewrite this field"}</MenuLabel>
              {(isHashtags ? LIST_PRESETS : list ? LIST_PRESETS.filter(([p]) => p === "rephrase") : TEXT_PRESETS).map(([preset, label]) => (
                <MenuItem key={preset} onSelect={() => onRegenerate({ preset })}>
                  {label}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onSelect={() => setCustom(true)}>Tell it what to change…</MenuItem>
            </Menu>
          )}
        </span>
      </div>

      {list ? (
        <TokenInput
          id={id}
          prefix={isHashtags ? "#" : undefined}
          value={Array.isArray(value) ? (value as string[]) : []}
          onChange={(next) => onChange(isHashtags ? cleanHashtags(next, {}) : next)}
          max={spec.maxItems ?? 30}
          placeholder={placeholder ?? (isHashtags ? "Add hashtags" : "Add")}
          aria-invalid={blocked || undefined}
        />
      ) : spec.kind === "text" && spec.max <= 200 ? (
        <Input id={id} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-invalid={blocked || undefined} />
      ) : (
        <Textarea
          id={id}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={spec.kind === "markdown" ? 12 : spec.max > 1000 ? 6 : 3}
          aria-invalid={blocked || undefined}
          className="field-sizing-content max-h-[32rem] min-h-20"
        />
      )}
      {spec.hint && <p className="mt-1 text-xs text-ink-3">{spec.hint}</p>}
      {(findings.length > 0 || moderation.length > 0) && (
        <div className="mt-2">
          <FindingList findings={findings} moderation={moderation} />
        </div>
      )}
      {conflict && (
        <div className="mt-2">
          <ConflictBox current={value} proposed={conflict.proposed} onUse={() => onResolve(true)} onKeep={() => onResolve(false)} />
        </div>
      )}

      <Modal open={custom} onOpenChange={setCustom} size="sm" title={`Rewrite ${spec.label.toLowerCase()}`} description="Say what to change. Facts, links and limits stay as they are.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!instruction.trim()) return;
            onRegenerate({ instruction: instruction.trim() });
            setCustom(false);
            setInstruction("");
          }}
          className="flex flex-col gap-4"
        >
          <Textarea aria-label="What to change" value={instruction} onChange={(e) => setInstruction(e.target.value)} maxLength={500} rows={3} placeholder="Lead with the discount. Drop the second sentence." autoFocus />
          <div className="flex justify-end gap-2">
            <ModalClose asChild>
              <Button variant="ghost">Cancel</Button>
            </ModalClose>
            <Button type="submit" variant="primary" disabled={!instruction.trim()}>
              <Wand2 aria-hidden />
              Rewrite
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
