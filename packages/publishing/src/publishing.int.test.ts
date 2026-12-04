/**
 * The publish state machine against a real MongoDB (own database), with Telegram replaced by a
 * scripted fake. Covers idempotency, claiming, every outcome class, the sweeper and the actions
 * people take on a post.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const URI = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_publishing");

const db = await import("@posthub/db");
const { processPublishJob } = await import("./processor");
const { memoryThrottle } = await import("./throttle");

const TOKEN = "123456789:AAH" + "y".repeat(32);
let ws: string;
let user: string;
let otherWs: string;

type Answer = { status?: number; json?: unknown } | Error;
let script: Answer[] = [];
let sent: Array<{ method: string; body: unknown }> = [];
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const method = String(url).split("/").pop()!;
  sent.push({ method, body: init?.body instanceof FormData ? "form" : JSON.parse(String(init?.body ?? "{}")) });
  const a = script.shift() ?? { json: { ok: true, result: { message_id: 100 + sent.length, chat: {} } } };
  if (a instanceof Error) throw a;
  return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
}) as typeof fetch;

const deps = () => ({
  ctx: { fetch: fakeFetch, readMedia: async () => Buffer.from("img"), apiBase: "http://tg.test" },
  throttle: memoryThrottle(),
  requestMedia: async () => undefined,
});

const pkg = (body = "Chai is back.") => ({ schemaVersion: 1, core: { topic: "Monsoon", language: "en" }, text: { title: "Monsoon", body }, media: [], platformOverrides: {}, localizations: {}, provenance: {} });

async function account(name: string, over: Record<string, unknown> = {}) {
  const a = await db.upsertConnectedAccount({ workspaceId: ws, actorId: user, platform: "telegram", externalId: `-100${randomBytes(4).readUInt32BE()}`, displayName: name, handle: "@kulhadcafe", tokens: { botToken: TOKEN }, platformMeta: { chatType: "channel" } });
  if (Object.keys(over).length) await db.models.Account.updateOne({ _id: a.id }, { $set: over });
  return a.id;
}

async function schedule(accountIds: string[], opts: { at?: Date; needsApproval?: boolean; requestId?: string; offsets?: number[] } = {}) {
  const draft = await db.createDraft(ws, user);
  const at = opts.at ?? new Date();
  return db.createPost({
    workspaceId: ws,
    actorId: user,
    draftId: draft.id,
    requestId: opts.requestId ?? randomUUID(),
    title: "Monsoon",
    package: pkg(),
    platforms: ["telegram"],
    scheduledAt: opts.at ?? null,
    timezone: "Asia/Kolkata",
    spread: false,
    needsApproval: opts.needsApproval ?? false,
    approvedBy: null,
    jobs: accountIds.map((id, i) => ({ accountId: id, platform: "telegram" as const, runAt: new Date(at.getTime() + (opts.offsets?.[i] ?? 0)), offsetMs: opts.offsets?.[i] ?? 0, language: "en", notes: [] })),
  });
}

/** What the worker does for one post: claim its due jobs, then process each. */
async function runDue(postId: string, now = new Date(), d = deps()) {
  const due = await db.claimDueJobs(now, 50, postId);
  const out: string[] = [];
  for (const j of due) out.push(await processPublishJob(j.id, randomUUID(), await db.peekQueuedJob(j.id), d));
  return out;
}

const jobsOf = async (postId: string) => (await db.getPost(ws, postId)).jobs;

beforeAll(async () => {
  await db.connectDb(URI);
  await db.models.Post.db.dropDatabase();
  await Promise.all([db.models.Post.syncIndexes(), db.models.PublishJob.syncIndexes(), db.models.ContentDraft.syncIndexes()]);
  const a = await db.createUserWithWorkspace({ name: "Pub Tester", email: "pub@example.com", passwordHash: "x" });
  const b = await db.createUserWithWorkspace({ name: "Other", email: "other-pub@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
  otherWs = b.workspaceId;
});
afterAll(async () => db.disconnectDb());
beforeEach(() => {
  script = [];
  sent = [];
});

describe("scheduling", () => {
  it("one job per account; the same request twice makes one post", async () => {
    const a1 = await account("One");
    const a2 = await account("Two");
    const requestId = randomUUID();
    const first = await schedule([a1, a2], { requestId, at: new Date(Date.now() + 3_600_000) });
    expect(first.created).toBe(true);
    const draft = await db.createDraft(ws, user);
    const again = await db.createPost({ workspaceId: ws, actorId: user, draftId: draft.id, requestId, title: "", package: pkg(), platforms: ["telegram"], scheduledAt: null, timezone: "UTC", spread: false, needsApproval: false, approvedBy: null, jobs: [{ accountId: a1, platform: "telegram", runAt: new Date(), offsetMs: 0, language: "en", notes: [] }] });
    expect(again).toMatchObject({ created: false, post: { id: first.post.id } });
    const jobs = await jobsOf(first.post.id);
    expect(jobs).toHaveLength(2);
    expect(first.post.status).toBe("scheduled");
    const keys = await db.models.PublishJob.find({ postId: first.post.id }).distinct("idempotencyKey");
    expect(new Set(keys).size).toBe(2);
  });

  it("a draft can only become one post, and leaves the Drafts list", async () => {
    const a1 = await account("Drafty");
    const draft = await db.createDraft(ws, user);
    const make = (requestId: string) =>
      db.createPost({ workspaceId: ws, actorId: user, draftId: draft.id, requestId, title: "", package: pkg(), platforms: ["telegram"], scheduledAt: null, timezone: "UTC", spread: false, needsApproval: false, approvedBy: null, jobs: [{ accountId: a1, platform: "telegram", runAt: new Date(Date.now() + 60_000), offsetMs: 0, language: "en", notes: [] }] });
    await make(randomUUID());
    await expect(make(randomUUID())).rejects.toMatchObject({ code: "conflict" });
    expect((await db.listDrafts(ws)).some((d) => d.id === draft.id)).toBe(false);
    await expect(db.saveDraft(ws, user, draft.id, { package: pkg(), platforms: [], version: 0 })).rejects.toMatchObject({ code: "conflict" });
  });

  it("another workspace can't see or touch it", async () => {
    const a1 = await account("Private");
    const { post } = await schedule([a1], { at: new Date(Date.now() + 60_000) });
    await expect(db.getPost(otherWs, post.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(db.cancelPost(otherWs, user, post.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("dispatch and publishing", () => {
  it("claims only due jobs, each once, and publishes", async () => {
    const a1 = await account("Due");
    const a2 = await account("Later");
    const { post } = await schedule([a1, a2], { offsets: [0, 3_600_000] });
    const now = new Date(Date.now() + 1000);
    const [c1, c2] = await Promise.all([db.claimDueJobs(now, 50, post.id), db.claimDueJobs(now, 50, post.id)]);
    const mine = [...c1, ...c2];
    expect(mine.length).toBe(1);
    const peek = await db.peekQueuedJob(mine[0]!.id);
    const r = await processPublishJob(mine[0]!.id, "w1", peek, deps());
    expect(r).toBe("published");
    expect(sent.map((s) => s.method)).toEqual(["sendMessage"]);
    const jobs = await jobsOf(post.id);
    const done = jobs.find((j) => j.status === "published")!;
    expect(done.result?.url).toMatch(/^https:\/\/t\.me\/kulhadcafe\/\d+$/);
    expect(done.attempts).toBe(1);
    expect((await db.getPost(ws, post.id)).post.status).toBe("publishing"); // one still scheduled
  });

  it("a second worker can't start a job that's already started", async () => {
    const a1 = await account("Race");
    const { post } = await schedule([a1]);
    const [claim] = await db.claimDueJobs(new Date(Date.now() + 1000), 50, post.id);
    const [x, y] = await Promise.all([db.startJob(claim!.id), db.startJob(claim!.id)]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
  });

  it("rate limit → retrying at Telegram's time → published on the next run", async () => {
    const a1 = await account("Busy");
    const { post } = await schedule([a1]);
    script = [{ status: 429, json: { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 5 } } }];
    const t0 = Date.now();
    expect(await runDue(post.id, new Date(t0 + 1000))).toContain("retrying");
    let [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "retrying", attempts: 1, lastError: { class: "retryable", code: "rate_limited" } });
    expect(new Date(job!.runAt).getTime() - t0).toBeGreaterThan(5000);
    expect(await runDue(post.id, new Date(t0 + 2000))).not.toContain("published"); // not due yet
    expect(await runDue(post.id, new Date(t0 + 10_000))).toContain("published");
    [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "published", attempts: 2, lastError: null });
    expect(job!.history.map((h) => h.event)).toEqual(["approved", "retryable", "published"]);
  });

  it("gives up after the attempt limit", async () => {
    const a1 = await account("Flaky");
    const { post } = await schedule([a1]);
    let t = Date.now();
    for (let i = 0; i < 5; i++) {
      script = [{ status: 500, json: { ok: false, error_code: 500, description: "Internal Server Error" } }];
      t += 2 * 3_600_000;
      await runDue(post.id, new Date(t));
    }
    const [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "failed", attempts: 5 });
    expect(job!.lastError!.message).toMatch(/Gave up after 5 attempts/);
  });

  it("bot removed → failed at once, account flagged, never retried", async () => {
    const a1 = await account("Kicked");
    const { post } = await schedule([a1]);
    script = [{ status: 403, json: { ok: false, error_code: 403, description: "Forbidden: bot was kicked from the channel chat" } }];
    await runDue(post.id, new Date(Date.now() + 1000));
    const [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "failed", attempts: 1, lastError: { class: "permanent", code: "bot_removed" } });
    await new Promise((r) => setTimeout(r, 50));
    expect((await db.getAccount(ws, a1)).status).toBe("error");
    expect((await db.getPost(ws, post.id)).post.status).toBe("failed");
    expect(await runDue(post.id, new Date(Date.now() + 86_400_000))).toEqual([]);
  });

  it("no answer → needs verification; never sent twice by itself; a person settles it", async () => {
    const a1 = await account("Silent");
    const a2 = await account("Silent too");
    const { post } = await schedule([a1, a2]);
    script = [Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })];
    await runDue(post.id, new Date(Date.now() + 1000));
    let jobs = await jobsOf(post.id);
    expect(jobs.map((j) => j.status)).toEqual(["needs_verification", "needs_verification"]);
    expect((await db.getPost(ws, post.id)).post.status).toBe("needs_verification");
    sent = [];
    expect(await runDue(post.id, new Date(Date.now() + 86_400_000))).toEqual([]);
    expect(sent).toEqual([]);

    await db.resolveJob(ws, user, jobs[0]!.id, "posted", "https://t.me/kulhadcafe/77");
    await db.resolveJob(ws, user, jobs[1]!.id, "not_posted");
    await expect(db.resolveJob(ws, user, jobs[0]!.id, "posted")).rejects.toMatchObject({ code: "conflict" });
    await runDue(post.id, new Date(Date.now() + 1000));
    jobs = await jobsOf(post.id);
    expect(jobs.map((j) => j.status)).toEqual(["published", "published"]);
    expect(jobs[0]!.result?.url).toBe("https://t.me/kulhadcafe/77");
    expect(sent).toHaveLength(1);
  });

  it("a canceled job isn't sent even if it was already queued", async () => {
    const a1 = await account("Cancel me");
    const { post } = await schedule([a1]);
    const [claim] = await db.claimDueJobs(new Date(Date.now() + 1000), 50, post.id);
    const peek = await db.peekQueuedJob(claim!.id);
    await db.cancelJob(ws, user, claim!.id);
    expect(await processPublishJob(claim!.id, "w", peek, deps())).toBe("skipped");
    expect(sent).toEqual([]);
    expect((await db.getPost(ws, post.id)).post.status).toBe("canceled");
  });

  it("one post at a time per account: the second waits without using an attempt", async () => {
    const a1 = await account("Throttled");
    const p1 = await schedule([a1]);
    const p2 = await schedule([a1]);
    const d = deps();
    await d.throttle.acquire(a1, "someone-else");
    const mine = [...(await db.claimDueJobs(new Date(Date.now() + 1000), 50, p1.post.id)), ...(await db.claimDueJobs(new Date(Date.now() + 1000), 50, p2.post.id))];
    for (const j of mine) expect(await processPublishJob(j.id, "w", await db.peekQueuedJob(j.id), d)).toBe("deferred");
    const jobs = [...(await jobsOf(p1.post.id)), ...(await jobsOf(p2.post.id))];
    expect(jobs.map((j) => [j.status, j.attempts])).toEqual([
      ["retrying", 0],
      ["retrying", 0],
    ]);
    expect(sent).toEqual([]);
  });

  it("checks again at publish time with the account's current settings", async () => {
    const a1 = await account("Grew a signature");
    const draft = await db.createDraft(ws, user);
    const { post } = await db.createPost({ workspaceId: ws, actorId: user, draftId: draft.id, requestId: randomUUID(), title: "", package: pkg("x".repeat(4090)), platforms: ["telegram"], scheduledAt: null, timezone: "UTC", spread: false, needsApproval: false, approvedBy: null, jobs: [{ accountId: a1, platform: "telegram", runAt: new Date(), offsetMs: 0, language: "en", notes: [] }] });
    await db.updateAccountSettings(ws, user, a1, { defaultSignature: "— a signature that makes it too long" });
    await runDue(post.id, new Date(Date.now() + 1000));
    const [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "failed", lastError: { code: "content_invalid" } });
    expect(sent).toEqual([]);
  });
});

describe("multi-step publishing", () => {
  it("steps saved on the job survive a retry, and notes reach the job", async () => {
    const { getAdapter } = await import("./registry");
    const { PublishError } = await import("./adapter");
    const adapter = getAdapter("telegram")!;
    const original = adapter.publish;
    const seen: Array<Record<string, unknown>> = [];
    adapter.publish = async (_p, _a, _t, _k, _ctx, progress) => {
      seen.push({ ...progress.state });
      if (!progress.state.step1) {
        await progress.save({ step1: "container-1" });
        throw new PublishError("retryable", "platform_processing", "Still processing.", { retryAfterMs: 1000, countsAsAttempt: false });
      }
      return { externalId: "m-1", url: null, notes: ["The first comment couldn’t be added."] };
    };
    try {
      const a1 = await account("Steps");
      const { post } = await schedule([a1]);
      const t0 = Date.now();
      expect(await runDue(post.id, new Date(t0 + 1000))).toContain("retrying");
      expect(await runDue(post.id, new Date(t0 + 60_000))).toContain("published");
      expect(seen).toEqual([{}, { step1: "container-1" }]);
      const [job] = await jobsOf(post.id);
      expect(job).toMatchObject({ status: "published", attempts: 1 }); // the wait didn't use an attempt
      expect(job!.notes).toContain("The first comment couldn’t be added.");
      const raw = await db.models.PublishJob.findById(job!.id).lean();
      expect(raw!.progress).toEqual({ step1: "container-1" });
      // Progress can only be written while the job is being sent.
      await expect(db.saveJobProgress(job!.id, { step2: "late" })).rejects.toThrow("not publishing");
    } finally {
      adapter.publish = original;
    }
  });
});

describe("the sweeper", () => {
  it("re-queues jobs the queue lost, and hands crashed sends to a person", async () => {
    const a1 = await account("Lost in queue");
    const a2 = await account("Crashed mid-send");
    const { post } = await schedule([a1, a2]);
    const claimed = await db.claimDueJobs(new Date(Date.now() + 1000), 50, post.id);
    await db.startJob(claimed[1]!.id);
    const later = new Date(Date.now() + 60 * 60_000);
    const r = await db.sweepStuckJobs(later, later, later);
    expect(r.requeue.map((x) => x.id)).toContain(claimed[0]!.id);
    expect(r.lost).toBeGreaterThanOrEqual(1);
    const jobs = await jobsOf(post.id);
    expect(jobs.find((j) => j.id === claimed[1]!.id)).toMatchObject({ status: "needs_verification", lastError: { code: "worker_lost" } });
    expect(jobs.find((j) => j.id === claimed[0]!.id)!.status).toBe("queued");
  });
});

describe("people acting on posts", () => {
  it("approval: waits, then a time that passed becomes now plus its spread", async () => {
    const a1 = await account("Needs OK");
    const a2 = await account("Needs OK 2");
    const { post } = await schedule([a1, a2], { needsApproval: true, at: new Date(Date.now() - 3_600_000), offsets: [0, 120_000] });
    expect(post.status).toBe("pending_approval");
    expect(await runDue(post.id, new Date(Date.now() + 1000))).toEqual([]);
    const now = new Date();
    await db.approvePost(ws, user, post.id, now);
    const jobs = await jobsOf(post.id);
    expect(jobs.map((j) => j.status)).toEqual(["scheduled", "scheduled"]);
    expect(jobs.map((j) => new Date(j.runAt).getTime() - now.getTime())).toEqual([0, 120_000]);
    await expect(db.approvePost(ws, user, post.id)).rejects.toMatchObject({ code: "conflict" });
  });

  it("back to drafts: only before anything was sent; the draft comes back with the note", async () => {
    const a1 = await account("Unscheduled");
    const { post } = await schedule([a1], { at: new Date(Date.now() + 3_600_000) });
    const r = await db.sendBackToDraft(ws, user, post.id, "Fix the date");
    expect(r.removed).toBe(true);
    await expect(db.getPost(ws, post.id)).rejects.toMatchObject({ code: "not_found" });
    const d = await db.getDraft(ws, r.draftId!);
    expect(d).toMatchObject({ postId: null, returnedNote: { note: "Fix the date" } });

    const a2 = await account("Already sent");
    const sentPost = await schedule([a2]);
    await runDue(sentPost.post.id, new Date(Date.now() + 1000));
    await expect(db.sendBackToDraft(ws, user, sentPost.post.id)).rejects.toMatchObject({ code: "conflict" });
  });

  it("retry failed, and retry with edits supersedes the failed job", async () => {
    const a1 = await account("Retry me");
    const { post } = await schedule([a1]);
    script = [{ status: 400, json: { ok: false, error_code: 400, description: "Bad Request: can't parse entities" } }];
    await runDue(post.id, new Date(Date.now() + 1000));
    let [job] = await jobsOf(post.id);
    expect(job!.status).toBe("failed");

    expect(await db.retryFailedJobs(ws, user, post.id)).toBe(1);
    await runDue(post.id, new Date(Date.now() + 1000));
    [job] = await jobsOf(post.id);
    expect(job).toMatchObject({ status: "published", attempts: 1 });
    expect(job!.history.map((h) => h.event)).toContain("retried_by_user");

    const a2 = await account("Edit and retry");
    const second = await schedule([a2]);
    script = [{ status: 400, json: { ok: false, error_code: 400, description: "Bad Request: message is too long" } }];
    await runDue(second.post.id, new Date(Date.now() + 1000));
    const draft = await db.draftFromFailedJobs(ws, user, second.post.id);
    expect(draft.retryOf).toEqual({ postId: second.post.id, accountIds: [a2] });
    const again = await db.createPost({ workspaceId: ws, actorId: user, draftId: draft.id, requestId: randomUUID(), title: "", package: pkg("Shorter"), platforms: ["telegram"], scheduledAt: null, timezone: "UTC", spread: false, needsApproval: false, approvedBy: null, jobs: [{ accountId: a2, platform: "telegram", runAt: new Date(), offsetMs: 0, language: "en", notes: [] }] });
    const [old] = await jobsOf(second.post.id);
    expect(old!.supersededBy).toBe(again.post.id);
    expect(again.post.retryOf).toBe(second.post.id);
    await expect(db.retryJob(ws, user, old!.id)).rejects.toMatchObject({ code: "conflict" });
  });
});

