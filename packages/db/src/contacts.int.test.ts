/**
 * WhatsApp contacts and per-recipient message records against a real MongoDB (own database).
 * The rules that matter: an opt-out always wins, imports never change an existing contact's
 * opt-in or opt-out, and a recipient is sent to at most once per job.
 */
import { randomBytes } from "node:crypto";
import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseContactsCsv } from "@posthub/core";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const BASE = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_contacts");

const db = await import("./index");

let ws: string;
let user: string;
let other: string;
const optIn = { source: "website_form" as const, date: "2026-11-01", note: "" };

beforeAll(async () => {
  await db.connectDb(BASE);
  await mongoose.connection.dropDatabase();
  await Promise.all([db.models.ContactList.syncIndexes(), db.models.Contact.syncIndexes(), db.models.WhatsAppMessage.syncIndexes()]);
  const a = await db.createUserWithWorkspace({ name: "Contacts Tester", email: "contacts@example.com", passwordHash: "x" });
  const b = await db.createUserWithWorkspace({ name: "Other", email: "other-contacts@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
  other = b.workspaceId;
});

afterAll(async () => {
  await db.disconnectDb();
});

describe("lists and contacts", () => {
  it("keeps list names unique per workspace, case ignored", async () => {
    await db.createContactList(ws, user, { name: "Newsletter", description: "" });
    await expect(db.createContactList(ws, user, { name: "newsletter ", description: "" })).rejects.toMatchObject({ status: 409 });
    // Another workspace may use the same name.
    await expect(db.createContactList(other, user, { name: "Newsletter", description: "" })).resolves.toMatchObject({ name: "Newsletter" });
  });

  it("refuses a duplicate number and lists from another workspace", async () => {
    const mine = await db.createContactList(ws, user, { name: "VIP", description: "" });
    const theirs = await db.createContactList(other, user, { name: "Theirs", description: "" });
    await db.addContact(ws, user, { phone: "+919820000001", name: "Asha", listIds: [mine.id], optIn });
    await expect(db.addContact(ws, user, { phone: "+919820000001", name: "", listIds: [], optIn })).rejects.toMatchObject({ status: 409 });
    await expect(db.addContact(ws, user, { phone: "+919820000002", name: "", listIds: [theirs.id], optIn })).rejects.toBeTruthy();
    const page = await db.listContacts(ws, { listId: mine.id });
    expect(page.contacts.map((c) => c.phone)).toEqual(["+919820000001"]);
  });
});

describe("import", () => {
  it("adds new numbers, adds existing ones to the list, and never changes an opt-out", async () => {
    const list = await db.createContactList(ws, user, { name: "Import", description: "" });
    const out = await db.addContact(ws, user, { phone: "+919820000010", name: "", listIds: [], optIn });
    await db.setContactOpt(ws, user, out.id, { action: "opt_out" });

    const csv = ["phone,name,opt-in source,opt-in date", "+91 98200 00010,Ravi,website_form,2026-10-01", "+919820000011,Meera,,", "+919820000012,,checkout,2026-10-02", "nonsense,X,,"].join("\n");
    const parsed = parseContactsCsv(csv);
    expect(parsed.problems).toHaveLength(1); // "nonsense"

    // Without a default opt-in, the row without one is skipped.
    const first = await db.importContacts(ws, user, list.id, parsed.rows);
    expect(first).toMatchObject({ added: 1, addedToList: 1, alreadyOnList: 0 });
    expect(first.skipped).toHaveLength(1);

    // With a default, it goes in; the rest are already there.
    const second = await db.importContacts(ws, user, list.id, parsed.rows, optIn);
    expect(second).toMatchObject({ added: 1, addedToList: 0, alreadyOnList: 2 });

    const ravi = (await db.listContacts(ws, { q: "0010" })).contacts[0]!;
    expect(ravi.optedOutAt).not.toBeNull(); // the import's opt-in didn't undo it
    expect(ravi.name).toBe("Ravi"); // but an empty name was filled
    const aud = await db.audienceFor(ws, [list.id]);
    expect(aud).toMatchObject({ total: 3, reachable: 2, optedOut: 1, missing: [] });
  });

  it("reports deleted lists and counts someone on two lists once", async () => {
    const a = await db.createContactList(ws, user, { name: "A", description: "" });
    const b = await db.createContactList(ws, user, { name: "B", description: "" });
    await db.addContact(ws, user, { phone: "+447700900001", name: "", listIds: [a.id, b.id], optIn });
    await db.addContact(ws, user, { phone: "+447700900002", name: "", listIds: [b.id], optIn });
    const gone = new Types.ObjectId().toString();
    const aud = await db.audienceFor(ws, [a.id, b.id, gone]);
    expect(aud).toMatchObject({ total: 2, reachable: 2, missing: [gone] });
    // Other workspaces can't see these lists.
    expect((await db.audienceFor(other, [a.id])).reachable).toBe(0);

    const page1 = await db.reachableContacts(ws, [a.id, b.id], null, 1);
    const page2 = await db.reachableContacts(ws, [a.id, b.id], page1[0]!.id, 1);
    const page3 = await db.reachableContacts(ws, [a.id, b.id], page2[0]!.id, 1);
    expect([...page1, ...page2].map((c) => c.phone).sort()).toEqual(["+447700900001", "+447700900002"]);
    expect(page3).toEqual([]);
  });
});

describe("sending records", () => {
  const job = new Types.ObjectId().toString();
  const post = new Types.ObjectId().toString();
  const account = new Types.ObjectId().toString();
  let c1: string;
  let c2: string;
  let c3: string;

  beforeAll(async () => {
    const l = await db.createContactList(ws, user, { name: "Send", description: "" });
    c1 = (await db.addContact(ws, user, { phone: "+15550000001", name: "", listIds: [l.id], optIn })).id;
    c2 = (await db.addContact(ws, user, { phone: "+15550000002", name: "", listIds: [l.id], optIn })).id;
    c3 = (await db.addContact(ws, user, { phone: "+15550000003", name: "", listIds: [l.id], optIn })).id;
  });

  const claim = (contactId: string, to: string) => db.claimWhatsAppMessage({ workspaceId: ws, jobId: job, postId: post, accountId: account, contactId, to });

  it("claims each recipient once per job", async () => {
    expect(await claim(c1, "+15550000001")).toBe(true);
    expect(await claim(c1, "+15550000001")).toBe(false);
  });

  it("settles, releases, and marks interrupted sends as unconfirmed", async () => {
    await db.settleWhatsAppMessage(job, c1, { status: "accepted", wamid: "wamid.A1", waId: "15550000001" });
    // Released after an error answer: it can be claimed again on retry.
    expect(await claim(c2, "+15550000002")).toBe(true);
    await db.releaseWhatsAppMessage(job, c2);
    expect(await claim(c2, "+15550000002")).toBe(true);
    await db.settleWhatsAppMessage(job, c2, { status: "failed", code: "131026", message: "Not on WhatsApp." });
    // Left "sending" by a worker that died: never resent.
    expect(await claim(c3, "+15550000003")).toBe(true);
    expect(await db.markInterruptedWhatsAppMessages(job)).toBe(1);
    expect(await claim(c3, "+15550000003")).toBe(false);

    const stats = (await db.whatsappJobStats([job]))[job]!;
    expect(stats).toMatchObject({ accepted: 1, failed: 1, unconfirmed: 1, total: 3 });
    const problems = await db.whatsappJobProblems(ws, job);
    expect(problems.map((p) => p.code).sort()).toEqual(["131026", "worker_lost"]);
    await expect(db.whatsappJobProblems(other, job)).resolves.toEqual([]);
  });

  it("applies delivery webhooks forward only", async () => {
    const at = new Date("2026-12-01T10:00:00Z");
    expect(await db.applyWhatsAppStatus("wamid.A1", "read", at)).toMatchObject({ contactId: c1, jobId: job });
    // Late "delivered" after "read" changes nothing.
    expect(await db.applyWhatsAppStatus("wamid.A1", "delivered", at)).toBeNull();
    expect(await db.applyWhatsAppStatus("wamid.unknown", "sent", at)).toBeNull();
    const m = await db.models.WhatsAppMessage.findOne({ wamid: "wamid.A1" }).lean();
    expect(m).toMatchObject({ status: "read" });
    expect(m!.deliveredAt).toEqual(at); // read implies delivered
  });
});

describe("opt-outs", () => {
  it("STOP opts out in every workspace with that number; resume undoes only WhatsApp's own switch", async () => {
    await db.addContact(ws, user, { phone: "+15550009999", name: "", listIds: [], optIn });
    await db.addContact(other, user, { phone: "+15550009999", name: "", listIds: [], optIn });
    expect(await db.optOutByPhone([ws, other], "+15550009999", "stop_reply")).toBe(2);
    expect(await db.optOutByPhone([ws, other], "+15550009999", "stop_reply")).toBe(0);
    // A STOP reply isn't undone by WhatsApp's "resume marketing".
    expect(await db.resumeByPhone([ws, other], "+15550009999")).toBe(0);

    await db.addContact(ws, user, { phone: "+15550008888", name: "", listIds: [], optIn });
    expect(await db.optOutByPhone([ws], "+15550008888", "user_preferences")).toBe(1);
    expect(await db.resumeByPhone([ws], "+15550008888")).toBe(1);
    expect((await db.listContacts(ws, { q: "8888" })).contacts[0]!.optedOutAt).toBeNull();
  });

  it("opting back in by hand needs a new opt-in and clears the opt-out", async () => {
    const c = await db.addContact(ws, user, { phone: "+15550007777", name: "", listIds: [], optIn });
    expect((await db.setContactOpt(ws, user, c.id, { action: "opt_out" })).optedOutAt).not.toBeNull();
    const back = await db.setContactOpt(ws, user, c.id, { action: "opt_in", optIn: { source: "in_store", date: "2026-12-01", note: "Asked at the counter" } });
    expect(back).toMatchObject({ optedOutAt: null, optOutSource: null, optIn: { source: "in_store", note: "Asked at the counter" } });
    await expect(db.setContactOpt(other, user, c.id, { action: "opt_out" })).rejects.toMatchObject({ status: 404 });
  });
});
