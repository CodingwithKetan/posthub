/**
 * Phase 8 against a real MongoDB: moving a post (calendar), comments, the audit log query, the
 * dashboard's read models, and UTM tags reaching the platform.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UTM_DEFAULTS } from "@posthub/core";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const URI = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_phase8");

const db = await import("@posthub/db");
const { processPublishJob } = await import("./processor");
const { memoryThrottle } = await import("./throttle");

const TOKEN = "123456789:AAH" + "z".repeat(32);
let ws: string;
let user: string;
let other: { ws: string; user: string };

let sent: Array<{ method: string; body: Record<string, unknown> }> = [];
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  sent.push({ method: String(url).split("/").pop()!, body: JSON.parse(String(init?.body ?? "{}")) });
  return new Response(JSON.stringify({ ok: true, result: { message_id: 500 + sent.length, chat: {} } }));
}) as typeof fetch;
const deps = () => ({ ctx: { fetch: fakeFetch, readMedia: async () => Buffer.from("x"), apiBase: "http://tg.test" }, throttle: memoryThrottle(), requestMedia: async () => undefined });

const pkg = (body = "Chai is back.") => ({ schemaVersion: 1, core: { topic: "Monsoon", language: "en", utmCampaign: "monsoon" }, text: { title: "Monsoon", body }, media: [], platformOverrides: {}, localizations: {}, provenance: {} });

async function account(name: string, handle = "@kulhadcafe") {
  const a = await db.upsertConnectedAccount({ workspaceId: ws, actorId: user, platform: "telegram", externalId: `-100${randomBytes(4).readUInt32BE()}`, displayName: name, handle, tokens: { botToken: TOKEN }, platformMeta: { chatType: "channel" } });
  return a.id;
}

async function schedule(accountIds: string[], at: Date, opts: { offsets?: number[]; needsApproval?: boolean; body?: string } = {}) {
  const draft = await db.createDraft(ws, user);
  const r = await db.createPost({
    workspaceId: ws,
    actorId: user,
    draftId: draft.id,
    requestId: randomUUID(),
    title: "Monsoon",
    package: pkg(opts.body),
    platforms: ["telegram"],
    scheduledAt: at,
    timezone: "Asia/Kolkata",
    spread: true,
    needsApproval: opts.needsApproval ?? false,
    approvedBy: null,
    jobs: accountIds.map((id, i) => ({ accountId: id, platform: "telegram" as const, runAt: new Date(at.getTime() + (opts.offsets?.[i] ?? 0)), offsetMs: opts.offsets?.[i] ?? 0, language: "en", notes: [] })),
  });
  return { postId: r.post.id, draftId: draft.id };
}

beforeAll(async () => {
  await db.connectDb(URI);
  await db.models.Post.db.dropDatabase();
  await Promise.all([db.models.Post.syncIndexes(), db.models.PublishJob.syncIndexes(), db.models.ContentDraft.syncIndexes(), db.models.PostComment.syncIndexes()]);
  const a = await db.createUserWithWorkspace({ name: "Asha Planner", email: "p8@example.com", passwordHash: "x" });
  const b = await db.createUserWithWorkspace({ name: "Elsewhere", email: "p8-other@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
  other = { ws: b.workspaceId, user: b.userId };
});
afterAll(async () => db.disconnectDb());

describe("moving a post", () => {
  it("moves every pending job, keeps the spacing, records it, and leaves sent ones alone", async () => {
    const [a1, a2, a3] = [await account("M1"), await account("M2"), await account("M3")];
    const at = new Date(Date.now() + 3 * 3600_000);
    const { postId } = await schedule([a1, a2, a3], at, { offsets: [0, 240_000, 420_000] });
    // The third one already went (as if published early by hand).
    await db.models.PublishJob.updateOne({ postId, accountId: a3 }, { $set: { status: "published", finishedAt: new Date() } });

    const { jobs } = await db.getMovableJobs(ws, postId);
    expect(jobs.map((j) => j.accountId).sort()).toEqual([a1, a2].sort());

    const to = new Date(Date.now() + 26 * 3600_000);
    await db.moveJobs(ws, user, postId, to, "Asia/Kolkata", jobs.map((j) => ({ jobId: j.id, runAt: new Date(to.getTime() + j.offsetMs), publishAt: null, notes: [] })));
    const after = await db.getPost(ws, postId);
    const by = Object.fromEntries(after.jobs.map((j) => [j.accountId, j]));
    expect(new Date(by[a1]!.runAt).getTime()).toBe(to.getTime());
    expect(new Date(by[a2]!.runAt).getTime()).toBe(to.getTime() + 240_000);
    expect(by[a3]!.status).toBe("published");
    expect(after.post.scheduledAt).toBe(to.toISOString());
    expect(after.post.nextRunAt).toBe(to.toISOString());
    const hist = await db.models.PublishJob.findOne({ postId, accountId: a1 }).lean();
    expect(hist!.history.at(-1)).toMatchObject({ event: "rescheduled" });
    const { entries } = await db.listAudit(ws, { action: "post.reschedule", targetId: postId });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.meta).toMatchObject({ from: at.toISOString(), to: to.toISOString(), jobs: 2 });
  });

  it("all or nothing: if a job started meanwhile, nothing moves", async () => {
    const [a1, a2] = [await account("R1"), await account("R2")];
    const at = new Date(Date.now() + 3600_000);
    const { postId } = await schedule([a1, a2], at);
    const { jobs } = await db.getMovableJobs(ws, postId);
    await db.models.PublishJob.updateOne({ postId, accountId: a2 }, { $set: { status: "queued" } });
    const to = new Date(Date.now() + 7200_000);
    await expect(db.moveJobs(ws, user, postId, to, "Asia/Kolkata", jobs.map((j) => ({ jobId: j.id, runAt: to, publishAt: null, notes: [] })))).rejects.toMatchObject({ code: "conflict" });
    const after = await db.getPost(ws, postId);
    expect(after.jobs.every((j) => new Date(j.runAt).getTime() === at.getTime())).toBe(true);
  });

  it("another workspace can't move it; daily-limit counts can leave the post's own jobs out", async () => {
    const a1 = await account("C1");
    const at = new Date(Date.now() + 3600_000);
    const { postId } = await schedule([a1], at);
    await expect(db.getMovableJobs(other.ws, postId)).rejects.toMatchObject({ code: "not_found" });
    const start = new Date(at.getTime() - 60_000);
    const end = new Date(at.getTime() + 60_000);
    expect(await db.countAccountJobsBetween(a1, start, end)).toBe(1);
    expect(await db.countAccountJobsBetween(a1, start, end, postId)).toBe(0);
  });
});

describe("comments", () => {
  it("live on the post and its draft, so they survive send-back and the next submit", async () => {
    const a1 = await account("Talk");
    const { postId, draftId } = await schedule([a1], new Date(Date.now() + 3600_000), { needsApproval: true });
    const c = await db.addComment(ws, user, { postId }, "Is the discount right?");
    expect(c).toMatchObject({ body: "Is the discount right?", mine: true, author: { name: "Asha Planner" } });
    expect(await db.commentCounts(ws, [postId])).toEqual({ [postId]: 1 });

    await db.sendBackToDraft(ws, user, postId, "Fix the discount");
    const onDraft = await db.listComments(ws, user, { draftId });
    expect(onDraft.map((x) => x.body)).toEqual(["Is the discount right?"]);

    // Submitted again from the same draft: the new post shows the earlier conversation.
    const again = await db.createPost({ workspaceId: ws, actorId: user, draftId, requestId: randomUUID(), title: "Monsoon", package: pkg(), platforms: ["telegram"], scheduledAt: null, timezone: "Asia/Kolkata", spread: false, needsApproval: true, approvedBy: null, jobs: [{ accountId: a1, platform: "telegram", runAt: new Date(Date.now() + 3600_000), offsetMs: 0, language: "en", notes: [] }] });
    await db.addComment(ws, user, { postId: again.post.id }, "Fixed.");
    expect((await db.listComments(ws, other.user, { postId: again.post.id })).map((x) => [x.body, x.mine])).toEqual([
      ["Is the discount right?", false],
      ["Fixed.", false],
    ]);
    await expect(db.listComments(other.ws, other.user, { postId: again.post.id })).rejects.toMatchObject({ code: "not_found" });
    expect((await db.listAudit(ws, { action: "post.comment" })).entries.length).toBeGreaterThanOrEqual(2);
  });
});

describe("audit log", () => {
  it("filters by area, actor and time, pages newest first", async () => {
    for (let i = 0; i < 5; i++) await db.recordAudit({ workspaceId: ws, actorId: user, action: "group.update", targetType: "group", targetId: `g${i}` });
    await db.recordAudit({ workspaceId: ws, actorId: null, action: "account.reconnect", targetType: "account", targetId: "sys" });
    const first = await db.listAudit(ws, { area: "group.", limit: 3 });
    expect(first.entries.map((e) => e.targetId)).toEqual(["g4", "g3", "g2"]);
    expect(first.entries[0]!.actor).toEqual({ id: user, name: "Asha Planner" });
    const second = await db.listAudit(ws, { area: "group.", limit: 3, before: first.next! });
    expect(second.entries.map((e) => e.targetId)).toEqual(["g1", "g0"]);
    expect(second.next).toBeNull();
    expect((await db.listAudit(ws, { actorId: "system" })).entries.every((e) => e.actor === null)).toBe(true);
    expect((await db.listAudit(ws, { area: "group.", from: new Date(Date.now() + 60_000) })).entries).toEqual([]);
    expect((await db.listAudit(other.ws, { area: "group." })).entries).toEqual([]);
    // A regex in the filter is text, not a pattern.
    expect((await db.listAudit(ws, { area: ".*" })).entries).toEqual([]);
  });
});

describe("dashboard and calendar read models", () => {
  it("calendar: one item per post at its first account's time, with movable flags", async () => {
    const [a1, a2] = [await account("Cal1"), await account("Cal2")];
    const at = new Date(Date.now() + 5 * 86_400_000);
    const { postId } = await schedule([a1, a2], at, { offsets: [0, 300_000] });
    const items = await db.calendarItems(ws, new Date(at.getTime() - 3600_000), new Date(at.getTime() + 3600_000));
    const it = items.find((i) => i.postId === postId)!;
    expect(it).toMatchObject({ at: at.toISOString(), movable: true, status: "scheduled", platforms: ["telegram"] });
    expect(it.accounts).toHaveLength(2);
    expect(await db.calendarItems(other.ws, new Date(at.getTime() - 3600_000), new Date(at.getTime() + 3600_000))).toEqual([]);
  });

  it("needs-you, approvals and 30-day results come from the jobs", async () => {
    const a1 = await account("Dash");
    const { postId } = await schedule([a1], new Date(Date.now() + 3600_000), { needsApproval: true });
    const q = await db.approvalQueue(ws);
    expect(q.find((x) => x.postId === postId)).toMatchObject({ submittedBy: "Asha Planner" });
    expect(await db.countPendingApprovals(ws)).toBeGreaterThanOrEqual(1);

    const f = await schedule([a1], new Date(Date.now() - 60_000));
    await db.models.PublishJob.updateOne({ postId: f.postId }, { $set: { status: "failed", finishedAt: new Date(), lastError: { class: "permanent", code: "x", message: "nope", at: new Date() } } });
    await db.refreshPostStatus(f.postId);
    const todo = await db.needsYou(ws);
    expect(todo.failed.find((x) => x.postId === f.postId)).toMatchObject({ failed: 1, title: "Monsoon" });
    expect(todo.approvals).toBeGreaterThanOrEqual(1);

    const r = await db.publishResults(ws, 30);
    expect(r.total.failed).toBeGreaterThanOrEqual(1);
    expect(r.byAccount.find((x) => x.accountId === a1)).toMatchObject({ failed: 1, displayName: "Dash", platform: "telegram" });
  });
});

describe("UTM tags reach the platform", () => {
  it("own-domain links are tagged per account; other links and tagged links are not", async () => {
    await db.updateWorkspaceSettings(ws, user, { utm: { ...UTM_DEFAULTS, domains: ["kulhadcafe.in"] } });
    const a1 = await account("Utm", "@kulhad_cafe");
    const body = "Menu https://kulhadcafe.in/menu, map https://maps.example.com/x and https://kulhadcafe.in/a?utm_source=mail";
    const { postId } = await schedule([a1], new Date(Date.now() - 1000), { body });
    sent = [];
    const due = await db.claimDueJobs(new Date(), 10, postId);
    for (const j of due) expect(await processPublishJob(j.id, randomUUID(), await db.peekQueuedJob(j.id), deps())).toBe("published");
    const text = String(sent.find((s) => s.method === "sendMessage")!.body.text);
    expect(text).toContain("https://kulhadcafe.in/menu?utm_source=telegram&amp;utm_medium=social&amp;utm_campaign=monsoon&amp;utm_content=kulhad-cafe");
    expect(text).toContain(`href="https://maps.example.com/x"`);
    expect(text).toContain("https://kulhadcafe.in/a?utm_source=mail");
    // An account can opt out.
    await db.updateAccountSettings(ws, user, a1, { utm: { off: true, source: "", medium: "", content: "" } });
    const again = await schedule([a1], new Date(Date.now() - 1000), { body: "https://kulhadcafe.in/menu" });
    sent = [];
    for (const j of await db.claimDueJobs(new Date(), 10, again.postId)) await processPublishJob(j.id, randomUUID(), await db.peekQueuedJob(j.id), deps());
    expect(String(sent.find((s) => s.method === "sendMessage")!.body.text)).not.toContain("utm_");
  });
});
