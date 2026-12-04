"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Megaphone, MoreHorizontal, Pencil, Plus, Trash2, X } from "lucide-react";
import type { BrandVoiceDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Modal, ModalClose } from "@/components/ui/modal";
import { Notice } from "@/components/ui/misc";
import { TokenInput } from "@/components/ui/token-input";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/utils";

export function BrandVoices({ voices, canEdit }: { voices: BrandVoiceDTO[]; canEdit: boolean }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {voices.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed bg-surface px-6 py-12 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <Megaphone className="size-5" aria-hidden />
          </span>
          <p className="mt-4 font-semibold">No brand voice yet</p>
          <p className="mt-1 max-w-md text-sm text-ink-2">Describe how your brand sounds, the words you use and avoid, and paste a few posts you like. It's added to every generation that uses it.</p>
          {canEdit && (
            <Button variant="primary" className="mt-5" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Create brand voice
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {voices.map((v) => (
              <VoiceCard key={v.id} v={v} canEdit={canEdit} />
            ))}
          </div>
          {canEdit && (
            <Button className="mt-4" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              New brand voice
            </Button>
          )}
        </>
      )}
      {adding && <VoiceModal open onOpenChange={setAdding} />}
    </>
  );
}

function VoiceCard({ v, canEdit }: { v: BrandVoiceDTO; canEdit: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <article className="flex flex-col rounded-xl border bg-surface p-5 shadow-card">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-wash text-accent">
          <Megaphone className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-semibold">{v.name}</h3>
          <p className="text-xs text-ink-3">Edited {relativeTime(v.updatedAt)}</p>
        </div>
        {canEdit && (
          <Menu
            trigger={
              <button type="button" aria-label={`More actions for ${v.name}`} className="-mt-1 -mr-1 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink data-[state=open]:bg-sunken">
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
        )}
      </div>
      {v.description && <p className="mt-3 line-clamp-3 text-sm text-ink-2">{v.description}</p>}
      <dl className="mt-4 grid gap-2 text-sm">
        {v.doWords.length > 0 && <WordRow label="Uses" words={v.doWords} />}
        {v.dontWords.length > 0 && <WordRow label="Avoids" words={v.dontWords} strike />}
        {v.alwaysHashtags.length > 0 && <WordRow label="Always" words={v.alwaysHashtags.map((h) => `#${h}`)} />}
      </dl>
      <p className="mt-auto pt-4 text-xs text-ink-3">
        {v.examples.length} example post{v.examples.length === 1 ? "" : "s"}
        {v.bannedHashtags.length > 0 && ` · ${v.bannedHashtags.length} banned hashtag${v.bannedHashtags.length === 1 ? "" : "s"}`}
      </p>
      {editing && <VoiceModal open onOpenChange={setEditing} existing={v} />}
      <Modal open={deleting} onOpenChange={setDeleting} size="sm" title={`Delete ${v.name}?`} description="Drafts that used it keep their text. New generations won't use it.">
        {error && <Notice tone="err" className="mb-4">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button
            variant="danger-solid"
            onClick={async () => {
              const res = await api(`/api/brand-voices/${v.id}`, { method: "DELETE" });
              if (!res.ok) return setError(res.message);
              setDeleting(false);
              router.refresh();
            }}
          >
            Delete brand voice
          </Button>
        </div>
      </Modal>
    </article>
  );
}

function WordRow({ label, words, strike }: { label: string; words: string[]; strike?: boolean }) {
  return (
    <div className="grid grid-cols-[4rem_1fr] items-baseline gap-2">
      <dt className="text-xs font-semibold text-ink-3">{label}</dt>
      <dd className="flex flex-wrap gap-1">
        {words.slice(0, 8).map((w) => (
          <span key={w} className={strike ? "rounded-md bg-err-wash px-1.5 text-xs text-err line-through decoration-err/50" : "rounded-md bg-sunken px-1.5 text-xs text-ink"}>
            {w}
          </span>
        ))}
        {words.length > 8 && <span className="text-xs text-ink-3">+{words.length - 8}</span>}
      </dd>
    </div>
  );
}

function VoiceModal({ open, onOpenChange, existing }: { open: boolean; onOpenChange: (o: boolean) => void; existing?: BrandVoiceDTO }) {
  const router = useRouter();
  const [v, setV] = useState({
    name: existing?.name ?? "",
    description: existing?.description ?? "",
    doWords: existing?.doWords ?? [],
    dontWords: existing?.dontWords ?? [],
    examples: existing?.examples.length ? existing.examples : [""],
    alwaysHashtags: existing?.alwaysHashtags ?? [],
    bannedHashtags: existing?.bannedHashtags ?? [],
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const set = <K extends keyof typeof v>(k: K, value: (typeof v)[K]) => setV((p) => ({ ...p, [k]: value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    setFields({});
    const body = { ...v, examples: v.examples.map((x) => x.trim()).filter(Boolean) };
    const res = existing ? await api(`/api/brand-voices/${existing.id}`, { method: "PUT", body }) : await api("/api/brand-voices", { body });
    setPending(false);
    if (!res.ok) {
      setFields(res.fields);
      return setError(Object.keys(res.fields).length ? "Some fields need attention." : res.message);
    }
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} size="lg" title={existing ? `Edit ${existing.name}` : "New brand voice"} description="Sent with every generation that uses this voice. Be specific: examples teach more than adjectives.">
      <form onSubmit={save} noValidate className="flex flex-col gap-5">
        {error && <Notice tone="err">{error}</Notice>}
        <Field label="Name" error={fields.name}>
          {(p) => <Input {...p} value={v.name} onChange={(e) => set("name", e.target.value)} maxLength={80} placeholder="e.g. Chai Corner, friendly" />}
        </Field>
        <Field label="How it sounds" error={fields.description} hint="Who's talking, to whom, and how. A few sentences.">
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              value={v.description}
              onChange={(e) => set("description", e.target.value)}
              maxLength={2000}
              placeholder="Warm and neighbourly, like the owner chatting at the counter. Short sentences. Light humour, never sarcasm."
            />
          )}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Words we use" error={fields.doWords} hint="Enter or comma to add.">
            {(p) => <TokenInput {...p} value={v.doWords} onChange={(x) => set("doWords", x)} max={100} placeholder="fresh, homemade" />}
          </Field>
          <Field label="Words we never use" error={fields.dontWords} hint="Flagged if the AI uses them.">
            {(p) => <TokenInput {...p} value={v.dontWords} onChange={(x) => set("dontWords", x)} max={100} placeholder="cheap, synergy" />}
          </Field>
          <Field label="Hashtags on every post" error={fields.alwaysHashtags} hint="Up to 10. Added where hashtags are used.">
            {(p) => <TokenInput {...p} prefix="#" value={v.alwaysHashtags} onChange={(x) => set("alwaysHashtags", x)} max={10} placeholder="ChaiCorner" />}
          </Field>
          <Field label="Hashtags never to use" error={fields.bannedHashtags} hint="Removed from AI output.">
            {(p) => <TokenInput {...p} prefix="#" value={v.bannedHashtags} onChange={(x) => set("bannedHashtags", x)} max={100} placeholder="FollowForFollow" />}
          </Field>
        </div>
        <fieldset>
          <legend className="text-sm font-semibold">Example posts</legend>
          <p className="mt-0.5 text-sm text-ink-2">Up to five posts that sound right. The AI copies the voice, not the content.</p>
          <div className="mt-2 flex flex-col gap-2">
            {v.examples.map((ex, i) => (
              <div key={i} className="flex gap-2">
                <Textarea
                  aria-label={`Example ${i + 1}`}
                  rows={3}
                  value={ex}
                  maxLength={3000}
                  onChange={(e) => set("examples", v.examples.map((x, j) => (j === i ? e.target.value : x)))}
                  aria-invalid={fields[`examples.${i}`] ? true : undefined}
                />
                {v.examples.length > 1 && (
                  <button type="button" aria-label={`Remove example ${i + 1}`} onClick={() => set("examples", v.examples.filter((_, j) => j !== i))} className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-sunken hover:text-ink">
                    <X className="size-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {v.examples.length < 5 && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => set("examples", [...v.examples, ""])}>
              <Plus aria-hidden />
              Add example
            </Button>
          )}
        </fieldset>
        <div className="flex justify-end gap-2 border-t pt-5">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : existing ? "Save changes" : "Create brand voice"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
