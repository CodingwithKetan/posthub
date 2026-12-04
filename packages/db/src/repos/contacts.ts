import { Types } from "mongoose";
import { conflict, invalid, notFound, type ContactInput, type ContactListInput, type ContactOptInput, type ContactUpdateInput, type OptInInput, type ParsedContactRow } from "@posthub/core";
import { connectDb, isDuplicateKeyError } from "../connection";
import { Contact, ContactList, WhatsAppMessage, type IContact, type IContactList, type OptOutSource, type WaMessageStatus } from "../models";
import { recordAudit } from "./audit";

const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const optInDate = (o: OptInInput) => new Date(`${o.date}T00:00:00Z`);
/** Contacts a message may go to: opted in, never opted out. */
const REACHABLE = { optedOutAt: null } as const;
/** Uniqueness key for list names: case, spacing and surrounding blanks ignored. */
const listKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();

// ---------- DTOs ----------

export type ContactListDTO = { id: string; name: string; description: string; total: number; reachable: number; optedOut: number; updatedAt: string };
export type ContactDTO = {
  id: string;
  phone: string;
  name: string;
  listIds: string[];
  optIn: { source: string; at: string; note: string; via: "manual" | "import" };
  optedOutAt: string | null;
  optOutSource: OptOutSource | null;
  lastSentAt: string | null;
  createdAt: string;
};

const toListDTO = (l: IContactList, counts?: { total: number; optedOut: number }): ContactListDTO => ({
  id: String(l._id),
  name: l.name,
  description: l.description ?? "",
  total: counts?.total ?? 0,
  reachable: (counts?.total ?? 0) - (counts?.optedOut ?? 0),
  optedOut: counts?.optedOut ?? 0,
  updatedAt: l.updatedAt.toISOString(),
});

export const toContactDTO = (c: IContact): ContactDTO => ({
  id: String(c._id),
  phone: c.phone,
  name: c.name ?? "",
  listIds: (c.listIds ?? []).map(String),
  optIn: { source: c.optIn.source, at: c.optIn.at.toISOString(), note: c.optIn.note ?? "", via: c.optIn.via },
  optedOutAt: iso(c.optedOutAt),
  optOutSource: c.optOutSource ?? null,
  lastSentAt: iso(c.lastSentAt),
  createdAt: c.createdAt.toISOString(),
});

// ---------- lists ----------

async function listCounts(workspaceId: string, listIds?: Types.ObjectId[]) {
  const rows = await Contact.aggregate<{ _id: Types.ObjectId; total: number; optedOut: number }>([
    { $match: { workspaceId: new Types.ObjectId(workspaceId), ...(listIds ? { listIds: { $in: listIds } } : {}) } },
    { $unwind: "$listIds" },
    ...(listIds ? [{ $match: { listIds: { $in: listIds } } }] : []),
    { $group: { _id: "$listIds", total: { $sum: 1 }, optedOut: { $sum: { $cond: [{ $ne: ["$optedOutAt", null] }, 1, 0] } } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

export async function listContactLists(workspaceId: string): Promise<ContactListDTO[]> {
  await connectDb();
  const lists = await ContactList.find({ workspaceId }).sort({ nameKey: 1 }).lean();
  const counts = await listCounts(workspaceId);
  return lists.map((l) => toListDTO(l, counts.get(String(l._id))));
}

export async function getContactList(workspaceId: string, listId: string): Promise<ContactListDTO> {
  await connectDb();
  const l = await ContactList.findOne({ _id: oid(listId, "List"), workspaceId }).lean();
  if (!l) throw notFound("List");
  return toListDTO(l, (await listCounts(workspaceId, [l._id])).get(String(l._id)));
}

const duplicateList = (err: unknown) => (isDuplicateKeyError(err) ? conflict("A list with this name already exists") : err);

export async function createContactList(workspaceId: string, actorId: string, input: ContactListInput): Promise<ContactListDTO> {
  await connectDb();
  try {
    const doc = await ContactList.create({ workspaceId, createdBy: actorId, name: input.name.trim(), nameKey: listKey(input.name), description: input.description });
    await recordAudit({ workspaceId, actorId, action: "contact_list.create", targetType: "contact_list", targetId: String(doc._id) });
    return toListDTO(doc.toObject());
  } catch (err) {
    throw duplicateList(err);
  }
}

export async function updateContactList(workspaceId: string, actorId: string, listId: string, input: ContactListInput): Promise<ContactListDTO> {
  await connectDb();
  try {
    const doc = await ContactList.findOneAndUpdate(
      { _id: oid(listId, "List"), workspaceId },
      { $set: { name: input.name.trim(), nameKey: listKey(input.name), description: input.description } },
      { returnDocument: "after" },
    ).lean();
    if (!doc) throw notFound("List");
    await recordAudit({ workspaceId, actorId, action: "contact_list.update", targetType: "contact_list", targetId: listId });
    return toListDTO(doc, (await listCounts(workspaceId, [doc._id])).get(listId));
  } catch (err) {
    throw duplicateList(err);
  }
}

/** Deletes the list; its contacts stay (they may be on other lists, and their opt-in history matters). */
export async function deleteContactList(workspaceId: string, actorId: string, listId: string): Promise<void> {
  await connectDb();
  const id = oid(listId, "List");
  const r = await ContactList.deleteOne({ _id: id, workspaceId });
  if (r.deletedCount === 0) throw notFound("List");
  await Contact.updateMany({ workspaceId, listIds: id }, { $pull: { listIds: id } });
  await recordAudit({ workspaceId, actorId, action: "contact_list.delete", targetType: "contact_list", targetId: listId });
}

async function assertLists(workspaceId: string, listIds: string[]): Promise<Types.ObjectId[]> {
  const ids = [...new Set(listIds)].map((id) => oid(id, "List"));
  if (ids.length && (await ContactList.countDocuments({ workspaceId, _id: { $in: ids } })) !== ids.length) throw invalid("Some lists aren’t in this workspace any more. Reload and try again");
  return ids;
}

// ---------- contacts ----------

export type ContactFilter = { listId?: string; q?: string; status?: "all" | "reachable" | "opted_out"; page?: number; limit?: number };

export async function listContacts(workspaceId: string, f: ContactFilter = {}): Promise<{ contacts: ContactDTO[]; total: number; page: number; pages: number }> {
  await connectDb();
  const q: Record<string, unknown> = { workspaceId };
  if (f.listId) q.listIds = oid(f.listId, "List");
  if (f.status === "reachable") Object.assign(q, REACHABLE);
  if (f.status === "opted_out") q.optedOutAt = { $ne: null };
  const term = f.q?.trim();
  if (term) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const digits = term.replace(/[^\d]/g, "");
    q.$or = [{ name: { $regex: esc, $options: "i" } }, ...(digits.length >= 3 ? [{ phone: { $regex: digits } }] : [])];
  }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const total = await Contact.countDocuments(q);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(f.page ?? 1, 1), pages);
  const docs = await Contact.find(q).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean();
  return { contacts: docs.map(toContactDTO), total, page, pages };
}

export async function addContact(workspaceId: string, actorId: string, input: ContactInput): Promise<ContactDTO> {
  await connectDb();
  const listIds = await assertLists(workspaceId, input.listIds);
  try {
    const doc = await Contact.create({
      workspaceId,
      phone: input.phone,
      name: input.name,
      listIds,
      optIn: { source: input.optIn.source, at: optInDate(input.optIn), note: input.optIn.note, by: actorId, via: "manual" },
    });
    await recordAudit({ workspaceId, actorId, action: "contact.create", targetType: "contact", targetId: String(doc._id), meta: { lists: listIds.length, optIn: input.optIn.source } });
    return toContactDTO(doc.toObject());
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(`${input.phone} is already in your contacts. Find it and add it to the list instead`);
    throw err;
  }
}

export async function updateContact(workspaceId: string, actorId: string, contactId: string, input: ContactUpdateInput): Promise<ContactDTO> {
  await connectDb();
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.listIds !== undefined) set.listIds = await assertLists(workspaceId, input.listIds);
  const doc = await Contact.findOneAndUpdate({ _id: oid(contactId, "Contact"), workspaceId }, { $set: set }, { returnDocument: "after" }).lean();
  if (!doc) throw notFound("Contact");
  await recordAudit({ workspaceId, actorId, action: "contact.update", targetType: "contact", targetId: contactId, meta: { fields: Object.keys(set) } });
  return toContactDTO(doc);
}

/** Opt out by hand, or record that they opted in again (a new opt-in is required for that). */
export async function setContactOpt(workspaceId: string, actorId: string, contactId: string, input: ContactOptInput, now = new Date()): Promise<ContactDTO> {
  await connectDb();
  const update =
    input.action === "opt_out"
      ? { $set: { optedOutAt: now, optOutSource: "manual" } }
      : { $set: { optedOutAt: null, optOutSource: null, optIn: { source: input.optIn.source, at: optInDate(input.optIn), note: input.optIn.note, by: new Types.ObjectId(actorId), via: "manual" } } };
  const doc = await Contact.findOneAndUpdate({ _id: oid(contactId, "Contact"), workspaceId }, update, { returnDocument: "after" }).lean();
  if (!doc) throw notFound("Contact");
  await recordAudit({ workspaceId, actorId, action: input.action === "opt_out" ? "contact.opt_out" : "contact.opt_in", targetType: "contact", targetId: contactId });
  return toContactDTO(doc);
}

/** Removes the contact for good (a deletion request). Their sent-message records lose the link but keep counts. */
export async function deleteContact(workspaceId: string, actorId: string, contactId: string): Promise<void> {
  await connectDb();
  const r = await Contact.deleteOne({ _id: oid(contactId, "Contact"), workspaceId });
  if (r.deletedCount === 0) throw notFound("Contact");
  await recordAudit({ workspaceId, actorId, action: "contact.delete", targetType: "contact", targetId: contactId });
}

export type ImportResult = { added: number; addedToList: number; alreadyOnList: number; skipped: Array<{ line: number; message: string }> };

/**
 * Adds CSV rows to a list. New numbers are created with the row's opt-in (or the form's default).
 * Numbers already in the workspace are added to the list as they are: their opt-in and any
 * opt-out are never changed by an import.
 */
export async function importContacts(workspaceId: string, actorId: string, listId: string, rows: ParsedContactRow[], defaultOptIn?: OptInInput): Promise<ImportResult> {
  await connectDb();
  const [list] = await assertLists(workspaceId, [listId]);
  const out: ImportResult = { added: 0, addedToList: 0, alreadyOnList: 0, skipped: [] };
  const existing = new Map(
    (await Contact.find({ workspaceId, phone: { $in: rows.map((r) => r.phone) } }, { phone: 1, listIds: 1, name: 1 }).lean()).map((c) => [c.phone, c]),
  );
  const fresh: Array<Record<string, unknown>> = [];
  const toList: Types.ObjectId[] = [];
  const named: Array<{ id: Types.ObjectId; name: string }> = [];
  for (const r of rows) {
    const have = existing.get(r.phone);
    if (have) {
      if (have.listIds.some((l) => l.equals(list!))) out.alreadyOnList++;
      else toList.push(have._id);
      if (!have.name && r.name) named.push({ id: have._id, name: r.name });
      continue;
    }
    const optIn = r.optIn ?? defaultOptIn;
    if (!optIn) {
      out.skipped.push({ line: r.line, message: `${r.phone}: no opt-in source and date. Add those columns, or give a default in the import form.` });
      continue;
    }
    fresh.push({ workspaceId, phone: r.phone, name: r.name, listIds: [list], optIn: { source: optIn.source, at: optInDate(optIn), note: optIn.note, by: new Types.ObjectId(actorId), via: "import" } });
  }
  if (fresh.length) {
    try {
      const r = await Contact.insertMany(fresh, { ordered: false });
      out.added = r.length;
    } catch (err) {
      // Someone added one of these numbers meanwhile: count what went in, leave the rest as they are.
      const e = err as { code?: number; writeErrors?: unknown[]; insertedDocs?: unknown[]; result?: { insertedCount?: number } };
      if (e.code !== 11000 && !e.writeErrors?.length) throw err;
      out.added = e.insertedDocs?.length ?? e.result?.insertedCount ?? 0;
      out.skipped.push({ line: 0, message: `${fresh.length - out.added} numbers were added by someone else during the import and were left as they are.` });
    }
  }
  if (toList.length) {
    const r = await Contact.updateMany({ workspaceId, _id: { $in: toList } }, { $addToSet: { listIds: list } });
    out.addedToList = r.modifiedCount;
  }
  for (const n of named) await Contact.updateOne({ _id: n.id, name: "" }, { $set: { name: n.name } });
  await recordAudit({ workspaceId, actorId, action: "contact.import", targetType: "contact_list", targetId: listId, meta: { added: out.added, addedToList: out.addedToList, skipped: out.skipped.length } });
  return out;
}

// ---------- sending ----------

export type Audience = { lists: Array<{ id: string; name: string }>; missing: string[]; total: number; reachable: number; optedOut: number };

/** Who a post would reach: unique contacts across the lists, and how many may be messaged. */
export async function audienceFor(workspaceId: string, listIds: string[]): Promise<Audience> {
  await connectDb();
  const ids = [...new Set(listIds)].filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
  const lists = await ContactList.find({ workspaceId, _id: { $in: ids } }, { name: 1 }).lean();
  const found = lists.map((l) => l._id);
  const missing = listIds.filter((id) => !found.some((f) => String(f) === id));
  if (!found.length) return { lists: [], missing, total: 0, reachable: 0, optedOut: 0 };
  const total = await Contact.countDocuments({ workspaceId, listIds: { $in: found } });
  const reachable = await Contact.countDocuments({ workspaceId, listIds: { $in: found }, ...REACHABLE });
  return { lists: lists.map((l) => ({ id: String(l._id), name: l.name })), missing, total, reachable, optedOut: total - reachable };
}

/** The next page of reachable contacts across lists, by id (stable while sending). */
export async function reachableContacts(workspaceId: string, listIds: string[], afterId: string | null, limit: number): Promise<Array<{ id: string; phone: string; name: string }>> {
  await connectDb();
  const ids = listIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
  const q: Record<string, unknown> = { workspaceId, listIds: { $in: ids }, ...REACHABLE };
  if (afterId) q._id = { $gt: new Types.ObjectId(afterId) };
  const docs = await Contact.find(q, { phone: 1, name: 1 }).sort({ _id: 1 }).limit(limit).lean();
  return docs.map((d) => ({ id: String(d._id), phone: d.phone, name: d.name ?? "" }));
}

/** Writes the record before sending. False: this contact already has one for this job (skip). */
export async function claimWhatsAppMessage(m: { workspaceId: string; jobId: string; postId: string; accountId: string; contactId: string; to: string }): Promise<boolean> {
  await connectDb();
  try {
    await WhatsAppMessage.create({ ...m, status: "sending" });
    return true;
  } catch (err) {
    if (isDuplicateKeyError(err)) return false;
    throw err;
  }
}

export async function settleWhatsAppMessage(
  jobId: string,
  contactId: string,
  r: { status: "accepted"; wamid: string; waId?: string | null } | { status: "failed"; code: string; message: string } | { status: "unconfirmed"; message: string },
  now = new Date(),
): Promise<void> {
  await connectDb();
  const key = { jobId: new Types.ObjectId(jobId), contactId: new Types.ObjectId(contactId), status: "sending" as const };
  if (r.status === "accepted") {
    await WhatsAppMessage.updateOne(key, { $set: { status: "accepted", wamid: r.wamid, acceptedAt: now } });
    await Contact.updateOne({ _id: contactId }, { $set: { lastSentAt: now, ...(r.waId ? { waId: r.waId } : {}) } });
  } else if (r.status === "failed") {
    await WhatsAppMessage.updateOne(key, { $set: { status: "failed", failedAt: now, error: { code: r.code, message: r.message } } });
  } else {
    await WhatsAppMessage.updateOne(key, { $set: { status: "unconfirmed", error: { code: "unconfirmed", message: r.message } } });
  }
}

/** WhatsApp answered with an error that means nothing was sent: drop the record so a retry sends it. */
export async function releaseWhatsAppMessage(jobId: string, contactId: string): Promise<void> {
  await connectDb();
  await WhatsAppMessage.deleteOne({ jobId: new Types.ObjectId(jobId), contactId: new Types.ObjectId(contactId), status: "sending" });
}

/** Records left "sending" by a worker that stopped mid-request: we can't know, so they're never resent. */
export async function markInterruptedWhatsAppMessages(jobId: string): Promise<number> {
  await connectDb();
  const r = await WhatsAppMessage.updateMany(
    { jobId: new Types.ObjectId(jobId), status: "sending" },
    { $set: { status: "unconfirmed", error: { code: "worker_lost", message: "The worker stopped while sending; not sent again in case it went out." } } },
  );
  return r.modifiedCount;
}

export type WhatsAppJobStats = Record<WaMessageStatus, number> & { total: number };

export async function whatsappJobStats(jobIds: string[]): Promise<Record<string, WhatsAppJobStats>> {
  await connectDb();
  const ids = jobIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
  if (!ids.length) return {};
  const rows = await WhatsAppMessage.aggregate<{ _id: { job: Types.ObjectId; status: WaMessageStatus }; n: number }>([
    { $match: { jobId: { $in: ids } } },
    { $group: { _id: { job: "$jobId", status: "$status" }, n: { $sum: 1 } } },
  ]);
  const out: Record<string, WhatsAppJobStats> = {};
  for (const r of rows) {
    const k = String(r._id.job);
    out[k] ??= { sending: 0, accepted: 0, sent: 0, delivered: 0, read: 0, failed: 0, unconfirmed: 0, total: 0 };
    out[k][r._id.status] = r.n;
    out[k].total += r.n;
  }
  return out;
}

/** Failed and unconfirmed recipients of a job, for the post page. */
export async function whatsappJobProblems(workspaceId: string, jobId: string, limit = 50): Promise<Array<{ to: string; status: WaMessageStatus; code: string; message: string; at: string }>> {
  await connectDb();
  const docs = await WhatsAppMessage.find({ workspaceId, jobId: oid(jobId, "Job"), status: { $in: ["failed", "unconfirmed"] } })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();
  return docs.map((d) => ({ to: d.to, status: d.status, code: d.error?.code ?? "", message: d.error?.message ?? "", at: d.updatedAt.toISOString() }));
}

const RANK: Record<WaMessageStatus, number> = { sending: 0, unconfirmed: 0, accepted: 1, sent: 2, delivered: 3, read: 4, failed: 5 };

/**
 * A status webhook for a message we sent. Only moves forward (webhooks can arrive late, twice, or
 * out of order). Returns the message when it changed, so callers can act on failures.
 */
export async function applyWhatsAppStatus(
  wamid: string,
  status: "sent" | "delivered" | "read" | "failed",
  at: Date,
  error?: { code: string; message: string },
): Promise<{ workspaceId: string; contactId: string; jobId: string } | null> {
  await connectDb();
  const lower = (Object.keys(RANK) as WaMessageStatus[]).filter((s) => RANK[s] < RANK[status] && s !== "sending");
  const set: Record<string, unknown> = { status };
  if (status === "delivered") set.deliveredAt = at;
  if (status === "read") {
    set.readAt = at;
    // A read message was delivered, even if that webhook never came.
  }
  if (status === "failed") {
    set.failedAt = at;
    set.error = error ?? { code: "failed", message: "WhatsApp couldn’t deliver it." };
  }
  const doc = await WhatsAppMessage.findOneAndUpdate({ wamid, status: { $in: lower } }, { $set: set }, { projection: { workspaceId: 1, contactId: 1, jobId: 1, deliveredAt: 1 } }).lean();
  if (!doc) return null;
  if (status === "read" && !doc.deliveredAt) await WhatsAppMessage.updateOne({ _id: doc._id }, { $set: { deliveredAt: at } });
  return { workspaceId: String(doc.workspaceId), contactId: String(doc.contactId), jobId: String(doc.jobId) };
}

/** A contact said stop (a STOP reply, WhatsApp's marketing switch, or error 131050). Returns how many were marked. */
export async function optOutByPhone(workspaceIds: string[], phone: string, source: Exclude<OptOutSource, "manual">, at = new Date()): Promise<number> {
  if (!workspaceIds.length) return 0;
  await connectDb();
  const ws = workspaceIds.map((w) => new Types.ObjectId(w));
  const hits = await Contact.find({ workspaceId: { $in: ws }, phone, optedOutAt: null }, { workspaceId: 1 }).lean();
  if (!hits.length) return 0;
  const r = await Contact.updateMany({ _id: { $in: hits.map((h) => h._id) }, optedOutAt: null }, { $set: { optedOutAt: at, optOutSource: source } });
  for (const h of hits) await recordAudit({ workspaceId: String(h.workspaceId), actorId: null, action: "contact.opt_out", targetType: "contact", targetId: String(h._id), meta: { source } });
  return r.modifiedCount;
}

export async function optOutContact(contactId: string, source: Exclude<OptOutSource, "manual">, at = new Date()): Promise<boolean> {
  await connectDb();
  const r = await Contact.updateOne({ _id: new Types.ObjectId(contactId), optedOutAt: null }, { $set: { optedOutAt: at, optOutSource: source } });
  return r.modifiedCount === 1;
}

/** WhatsApp's "resume marketing": undoes only an opt-out that came from WhatsApp's own marketing switch. */
export async function resumeByPhone(workspaceIds: string[], phone: string): Promise<number> {
  if (!workspaceIds.length) return 0;
  await connectDb();
  const r = await Contact.updateMany(
    { workspaceId: { $in: workspaceIds.map((w) => new Types.ObjectId(w)) }, phone, optOutSource: { $in: ["user_preferences", "marketing_stopped"] } },
    { $set: { optedOutAt: null, optOutSource: null } },
  );
  return r.modifiedCount;
}
