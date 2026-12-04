"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BookUser, ChevronLeft, ChevronRight, FileUp, Loader2, MoreHorizontal, Plus, Search, UserPlus } from "lucide-react";
import { OPT_IN_LABELS, OPT_IN_SOURCES, formatPhone } from "@posthub/core";
import type { ContactDTO, ContactListDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Card, Notice, PageHeader } from "@/components/ui/misc";
import { Modal, ModalClose } from "@/components/ui/modal";
import { api } from "@/lib/api";
import { cn, plural } from "@/lib/utils";

type Status = "all" | "reachable" | "opted_out";
type Result = { contacts: ContactDTO[]; total: number; page: number; pages: number };

const OPT_OUT_WHY: Record<string, string> = {
  stop_reply: "replied STOP",
  user_preferences: "turned off marketing in WhatsApp",
  marketing_stopped: "turned off marketing in WhatsApp",
  manual: "marked by hand",
};
/** Short form for the row's badge; the full reason is its tooltip. */
const OPT_OUT_SHORT: Record<string, string> = { stop_reply: "STOP reply", user_preferences: "in WhatsApp", marketing_stopped: "in WhatsApp", manual: "by hand" };

const today = () => new Date().toISOString().slice(0, 10);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** +919820000001 → +91 98200 00001 (good enough to read; stored as E.164). */
const pretty = formatPhone;

function href(base: { listId: string | null; q: string; status: Status }, patch: Partial<{ listId: string | null; q: string; status: Status; page: number }>) {
  const v = { ...base, page: 1, ...patch };
  const sp = new URLSearchParams();
  if (v.listId) sp.set("list", v.listId);
  if (v.q) sp.set("q", v.q);
  if (v.status !== "all") sp.set("status", v.status);
  if (v.page > 1) sp.set("page", String(v.page));
  const s = sp.toString();
  return `/contacts${s ? `?${s}` : ""}`;
}

export function ContactsManager({ lists, listId, q, status, result }: { lists: ContactListDTO[]; listId: string | null; q: string; status: Status; result: Result }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [optIn, setOptIn] = useState<ContactDTO | null>(null);
  const [editList, setEditList] = useState<ContactListDTO | "new" | null>(null);
  const [search, setSearch] = useState(q);
  const list = lists.find((l) => l.id === listId) ?? null;
  const base = { listId, q, status };

  async function act(path: string, body?: unknown, method = "POST") {
    setError(null);
    const res = await api(path, { method, body });
    if (!res.ok) setError(res.message);
    router.refresh();
    return res.ok;
  }

  const empty = lists.length === 0 && result.total === 0 && !q && status === "all";

  return (
    <>
      <PageHeader
        title="Contacts"
        description="People who agreed to get WhatsApp messages from you. Posts go to lists; anyone who opted out is skipped, and a STOP reply opts them out on its own."
        actions={
          !empty && (
            <div className="flex flex-wrap gap-2">
              <ImportDialog lists={lists} defaultListId={listId} onDone={() => router.refresh()} />
              <AddContactDialog lists={lists} defaultListId={listId} onDone={() => router.refresh()} />
            </div>
          )
        }
      />

      {empty ? (
        <Card className="flex flex-col items-center px-6 py-14 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-accent-wash text-accent">
            <BookUser className="size-6" aria-hidden />
          </span>
          <h2 className="mt-5 text-xl font-bold tracking-[-0.02em]">Start a contact list</h2>
          <p className="mt-2 max-w-md text-ink-2">
            Make a list (say, “Newsletter”), then import a CSV or add people one by one. Each person needs a record of where and when they agreed to hear from you.
          </p>
          <Button variant="primary" size="lg" className="mt-6" onClick={() => setEditList("new")}>
            <Plus aria-hidden />
            New list
          </Button>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Lists" className="flex flex-col gap-1">
            <p className="px-3 pb-1 text-xs font-bold tracking-wide text-ink-3 uppercase">Lists</p>
            <Link
              href={href(base, { listId: null })}
              className={cn("flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium", !listId ? "bg-accent-wash text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink")}
              aria-current={!listId ? "page" : undefined}
            >
              All contacts
            </Link>
            {lists.map((l) => (
              <Link
                key={l.id}
                href={href(base, { listId: l.id })}
                className={cn("flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium", l.id === listId ? "bg-accent-wash text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink")}
                aria-current={l.id === listId ? "page" : undefined}
              >
                <span className="truncate">{l.name}</span>
                <span className="num text-xs text-ink-3" title={`${l.reachable} can receive, ${l.optedOut} opted out`}>
                  {l.reachable.toLocaleString("en-US")}
                </span>
              </Link>
            ))}
            <button type="button" onClick={() => setEditList("new")} className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink">
              <Plus className="size-4" aria-hidden />
              New list
            </button>
          </nav>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate font-bold">{list ? list.name : "All contacts"}</h2>
                <p className="num text-sm text-ink-2">
                  {list
                    ? `${plural(list.reachable, "person can", "people can")} receive messages${list.optedOut ? ` · ${list.optedOut.toLocaleString("en-US")} opted out` : ""}`
                    : plural(result.total, "contact", "contacts")}
                  {list?.description ? ` · ${list.description}` : ""}
                </p>
              </div>
              {list && (
                <Menu trigger={<Button size="sm" variant="ghost" aria-label="List actions"><MoreHorizontal aria-hidden /></Button>}>
                  <MenuItem onSelect={() => setEditList(list)}>Rename</MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    danger
                    onSelect={async () => {
                      if (!confirm(`Delete the list “${list.name}”? The contacts stay in your workspace.`)) return;
                      if (await act(`/api/contact-lists/${list.id}`, undefined, "DELETE")) router.push(href(base, { listId: null }));
                    }}
                  >
                    Delete list
                  </MenuItem>
                </Menu>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
              <form
                className="relative min-w-48 flex-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  router.push(href(base, { q: search.trim() }));
                }}
              >
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                <Input aria-label="Search contacts" placeholder="Search name or number" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
              </form>
              <div className="inline-flex rounded-lg bg-sunken p-1" role="group" aria-label="Show">
                {(
                  [
                    ["all", "All"],
                    ["reachable", "Can receive"],
                    ["opted_out", "Opted out"],
                  ] as const
                ).map(([v, label]) => (
                  <Link key={v} href={href(base, { status: v })} className={cn("h-8 rounded-md px-3 text-sm leading-8 font-medium", status === v ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink")} aria-current={status === v ? "true" : undefined}>
                    {label}
                  </Link>
                ))}
              </div>
            </div>

            {error && (
              <div className="border-b px-5 py-3">
                <Notice tone="err">{error}</Notice>
              </div>
            )}

            {result.contacts.length === 0 ? (
              <p className="px-5 py-12 text-center text-ink-2">
                {q || status !== "all" ? "No contacts match." : list ? "This list is empty. Import a CSV or add people to it." : "No contacts yet."}
              </p>
            ) : (
              <ul className="divide-y">
                {result.contacts.map((c) => {
                  const out = !!c.optedOutAt;
                  const names = c.listIds.map((id) => lists.find((l) => l.id === id)?.name).filter(Boolean) as string[];
                  return (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="truncate font-semibold">{c.name || <span className="font-normal text-ink-3">No name</span>}</p>
                        <p className="num truncate text-sm text-ink-2">{pretty(c.phone)}</p>
                      </div>
                      <div className="min-w-0 flex-1 basis-56 text-sm text-ink-2">
                        <p className="truncate">
                          Opted in: {OPT_IN_LABELS[c.optIn.source as keyof typeof OPT_IN_LABELS] ?? c.optIn.source}, {day(c.optIn.at)}
                          {c.optIn.via === "import" && <span className="text-ink-3"> (imported)</span>}
                        </p>
                        {!listId && names.length > 0 && <p className="truncate text-ink-3">{names.join(", ")}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", out ? "bg-sunken text-ink-2" : "bg-ok-wash text-ok")}
                          title={out ? `Opted out ${day(c.optedOutAt!)}: ${OPT_OUT_WHY[c.optOutSource ?? "manual"]}` : undefined}
                        >
                          <span className={cn("size-1.5 rounded-full", out ? "bg-ink-3" : "bg-ok")} aria-hidden />
                          {out ? `Opted out · ${OPT_OUT_SHORT[c.optOutSource ?? "manual"]}` : "Can receive"}
                        </span>
                        <Menu trigger={<Button size="sm" variant="ghost" aria-label={`Actions for ${c.name || c.phone}`}><MoreHorizontal aria-hidden /></Button>}>
                          {out ? (
                            <MenuItem onSelect={() => setOptIn(c)}>They opted in again…</MenuItem>
                          ) : (
                            <MenuItem onSelect={() => act(`/api/contacts/${c.id}/opt`, { action: "opt_out" })}>Opt out</MenuItem>
                          )}
                          {listId && <MenuItem onSelect={() => act(`/api/contacts/${c.id}`, { listIds: c.listIds.filter((l) => l !== listId) }, "PATCH")}>Remove from this list</MenuItem>}
                          <MenuSeparator />
                          <MenuItem
                            danger
                            onSelect={() => {
                              if (confirm(`Delete ${c.name || pretty(c.phone)} for good? Use this for a deletion request. To stop messages, opt them out instead.`)) void act(`/api/contacts/${c.id}`, undefined, "DELETE");
                            }}
                          >
                            Delete contact
                          </MenuItem>
                        </Menu>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {result.pages > 1 && (
              <div className="flex items-center justify-between border-t px-5 py-3 text-sm">
                <span className="num text-ink-2">
                  Page {result.page} of {result.pages}
                </span>
                <div className="flex gap-2">
                  <Button asChild size="sm" variant="secondary" disabled={result.page <= 1}>
                    <Link href={href(base, { page: result.page - 1 })} aria-disabled={result.page <= 1}>
                      <ChevronLeft aria-hidden />
                      Previous
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="secondary" disabled={result.page >= result.pages}>
                    <Link href={href(base, { page: result.page + 1 })} aria-disabled={result.page >= result.pages}>
                      Next
                      <ChevronRight aria-hidden />
                    </Link>
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {editList && (
        <ListDialog
          list={editList === "new" ? null : editList}
          onClose={() => setEditList(null)}
          onSaved={(id) => {
            setEditList(null);
            router.push(href(base, { listId: id }));
            router.refresh();
          }}
        />
      )}
      {optIn && (
        <OptInAgainDialog
          contact={optIn}
          onClose={() => setOptIn(null)}
          onSaved={() => {
            setOptIn(null);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function ListDialog({ list, onClose, onSaved }: { list: ContactListDTO | null; onClose: () => void; onSaved: (id: string) => void }) {
  const [name, setName] = useState(list?.name ?? "");
  const [description, setDescription] = useState(list?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api<{ list: ContactListDTO }>(list ? `/api/contact-lists/${list.id}` : "/api/contact-lists", { method: list ? "PATCH" : "POST", body: { name, description } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    onSaved(res.data.list.id);
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={list ? "Rename list" : "New list"} size="sm">
      <form onSubmit={save} className="flex flex-col gap-4">
        <Field label="Name" error={fields.name}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="Newsletter" maxLength={80} required autoFocus />}
        </Field>
        <Field label="Description" error={fields.description} hint="Optional. Who’s on it and how they joined.">
          {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />}
        </Field>
        {error && <Notice tone="err">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {list ? "Save" : "Create list"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type OptInValue = { source: (typeof OPT_IN_SOURCES)[number]; date: string; note: string };

function OptInFields({ value, onChange, fields, prefix = "optIn" }: { value: OptInValue; onChange: (v: OptInValue) => void; fields: Record<string, string>; prefix?: string }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Where they agreed" error={fields[`${prefix}.source`]}>
        {(p) => (
          <Select {...p} value={value.source} onChange={(e) => onChange({ ...value, source: e.target.value as OptInValue["source"] })}>
            {OPT_IN_SOURCES.map((s) => (
              <option key={s} value={s}>
                {OPT_IN_LABELS[s]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="When" error={fields[`${prefix}.date`]}>
        {(p) => <Input {...p} type="date" max={today()} value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} required />}
      </Field>
      <div className="sm:col-span-2">
        <Field label="Note" error={fields[`${prefix}.note`]} hint="Optional, e.g. the form’s name or the event.">
          {(p) => <Input {...p} value={value.note} onChange={(e) => onChange({ ...value, note: e.target.value })} maxLength={200} />}
        </Field>
      </div>
    </div>
  );
}

function AddContactDialog({ lists, defaultListId, onDone }: { lists: ContactListDTO[]; defaultListId: string | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [listIds, setListIds] = useState<string[]>(defaultListId ? [defaultListId] : []);
  const [optIn, setOptIn] = useState<OptInValue>({ source: "website_form", date: today(), note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const res = await api("/api/contacts", { body: { phone, name, listIds, optIn } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    setPhone("");
    setName("");
    setOpen(false);
    onDone();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setListIds(defaultListId ? [defaultListId] : []);
      }}
      trigger={
        <Button variant="primary">
          <UserPlus aria-hidden />
          Add contact
        </Button>
      }
      title="Add a contact"
      description="Only add people who agreed to get WhatsApp messages from you."
    >
      <form onSubmit={save} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="WhatsApp number" error={fields.phone} hint="With + and country code.">
            {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="off" placeholder="+91 98200 00001" value={phone} onChange={(e) => setPhone(e.target.value)} required autoFocus />}
          </Field>
          <Field label="Name" error={fields.name} hint="Optional. Templates can greet them by it.">
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />}
          </Field>
        </div>
        {lists.length > 0 && (
          <fieldset>
            <legend className="text-sm font-semibold">Lists</legend>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
              {lists.map((l) => (
                <label key={l.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={listIds.includes(l.id)} onCheckedChange={(on) => setListIds((xs) => (on ? [...xs, l.id] : xs.filter((x) => x !== l.id)))} />
                  {l.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <OptInFields value={optIn} onChange={setOptIn} fields={fields} />
        {error && <Notice tone="err">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy || !phone.trim()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Add contact
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function OptInAgainDialog({ contact, onClose, onSaved }: { contact: ContactDTO; onClose: () => void; onSaved: () => void }) {
  const [optIn, setOptIn] = useState<OptInValue>({ source: "whatsapp_chat", date: today(), note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await api(`/api/contacts/${contact.id}/opt`, { body: { action: "opt_in", optIn } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    onSaved();
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`${contact.name || pretty(contact.phone)} opted in again`} description="Record where and when they agreed again. Their earlier opt-out stays in the audit log.">
      <form onSubmit={save} className="flex flex-col gap-4">
        <OptInFields value={optIn} onChange={setOptIn} fields={fields} />
        {error && <Notice tone="err">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

type Preview = { rows: number; withoutOptIn: number; problems: Array<{ line: number; message: string }>; problemCount: number; columns: { phone: string; name: string | null; source: string | null; date: string | null } | null };
type ImportResult = { added: number; addedToList: number; alreadyOnList: number; skipped: Array<{ line: number; message: string }>; skippedCount: number };

function ImportDialog({ lists, defaultListId, onDone }: { lists: ContactListDTO[]; defaultListId: string | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [listId, setListId] = useState(defaultListId ?? lists[0]?.id ?? "");
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [optIn, setOptIn] = useState<OptInValue>({ source: "website_form", date: today(), note: "" });
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  function reset() {
    setCsv(null);
    setFileName("");
    setPreview(null);
    setResult(null);
    setError(null);
    setFields({});
    setListId(defaultListId ?? lists[0]?.id ?? "");
  }

  async function read(file: File) {
    setError(null);
    setPreview(null);
    setResult(null);
    if (file.size > 2 * 1024 * 1024) return setError("Files up to 2 MB. Split bigger lists into several files.");
    const text = await file.text();
    setCsv(text);
    setFileName(file.name);
    if (!listId) return;
    setBusy(true);
    const res = await api<{ preview: Preview }>(`/api/contact-lists/${listId}/import`, { body: { csv: text, dryRun: true } });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    setPreview(res.data.preview);
  }

  async function run() {
    if (!csv || !preview) return;
    setBusy(true);
    setError(null);
    const res = await api<{ result: ImportResult }>(`/api/contact-lists/${listId}/import`, { body: { csv, ...(preview.withoutOptIn ? { optIn } : {}) } });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      setFields(res.fields);
      return;
    }
    setResult(res.data.result);
    onDone();
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) reset();
      }}
      size="lg"
      trigger={
        <Button variant="secondary" disabled={!lists.length} title={lists.length ? undefined : "Make a list first"}>
          <FileUp aria-hidden />
          Import CSV
        </Button>
      }
      title="Import contacts"
      description="A CSV with a header row. It needs a phone column (with + and country code); name, opt_in_source and opt_in_date columns are read when present."
    >
      {result ? (
        <div className="flex flex-col gap-4">
          <Notice tone="ok" title={`${plural(result.added, "new contact", "new contacts")} added`}>
            {result.addedToList ? `${plural(result.addedToList, "contact", "contacts")} already in your workspace joined the list. ` : ""}
            {result.alreadyOnList ? `${plural(result.alreadyOnList, "was", "were")} already on it. ` : ""}
            Existing contacts keep their opt-in record and any opt-out.
          </Notice>
          {result.skippedCount > 0 && <Problems title={`${plural(result.skippedCount, "row", "rows")} skipped`} items={result.skipped} />}
          <div className="flex justify-end">
            <ModalClose asChild>
              <Button variant="primary">Done</Button>
            </ModalClose>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="Into list">
            {(p) => (
              <Select
                {...p}
                value={listId}
                onChange={(e) => {
                  setListId(e.target.value);
                  setPreview(null);
                  setCsv(null);
                  setFileName("");
                }}
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <label className={cn("flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-6 text-center hover:bg-sunken/60", busy && "opacity-60")}>
            <FileUp className="size-5 text-ink-3" aria-hidden />
            <span className="font-medium">{fileName || "Choose a .csv file"}</span>
            <span className="text-sm text-ink-3">Up to 10,000 rows, 2 MB</span>
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </label>
          <pre className="overflow-x-auto rounded-lg bg-sunken px-3 py-2 text-xs text-ink-2">{"phone,name,opt_in_source,opt_in_date\n+919820000001,Asha,website_form,2026-11-02"}</pre>

          {preview && (
            <div className="flex flex-col gap-3">
              <Notice tone={preview.rows ? "ok" : "warn"} title={`${plural(preview.rows, "row", "rows")} ready to import`}>
                Read “{preview.columns?.phone}” as the number{preview.columns?.name ? `, “${preview.columns.name}” as the name` : ""}
                {preview.columns?.source ? `, “${preview.columns.source}” as where they agreed` : ""}
                {preview.columns?.date ? `, “${preview.columns.date}” as when` : ""}.
              </Notice>
              {preview.problemCount > 0 && <Problems title={`${plural(preview.problemCount, "row", "rows")} will be skipped`} items={preview.problems} />}
              {preview.withoutOptIn > 0 && (
                <div className="rounded-xl border p-4">
                  <p className="font-semibold">{plural(preview.withoutOptIn, "row has", "rows have")} no opt-in record</p>
                  <p className="mb-4 text-sm text-ink-2">Say where and when these people agreed. It’s stored with each new contact.</p>
                  <OptInFields value={optIn} onChange={setOptIn} fields={fields} />
                </div>
              )}
            </div>
          )}
          {error && <Notice tone="err">{error}</Notice>}
          <div className="flex justify-end gap-2">
            <ModalClose asChild>
              <Button variant="ghost">Cancel</Button>
            </ModalClose>
            <Button variant="primary" onClick={run} disabled={busy || !preview || preview.rows === 0}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {preview ? `Import ${plural(preview.rows, "contact", "contacts")}` : "Import"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Problems({ title, items }: { title: string; items: Array<{ line: number; message: string }> }) {
  return (
    <details className="rounded-xl border px-4 py-3">
      <summary className="cursor-pointer text-sm font-semibold">{title}</summary>
      <ul className="mt-2 max-h-48 overflow-y-auto text-sm text-ink-2">
        {items.map((p, i) => (
          <li key={i}>
            {p.line ? <span className="num text-ink-3">Row {p.line}: </span> : null}
            {p.message}
          </li>
        ))}
      </ul>
    </details>
  );
}
