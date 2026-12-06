/**
 * Phase 10 against a real MongoDB: reading a Telegram group's member list. The rules that matter:
 * only the workspace's own groups (and only when its bot is an admin), one read at a time, a
 * failed read never replaces or mixes into the list shown, Telegram's wait is respected, the list
 * goes with the account, and the bot's MTProto session is kept sealed.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembersQuery } from "@posthub/core";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const URI = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_members");

const db = await import("@posthub/db");
const { runMembersRead } = await import("./telegram/members-job");
const { classifyMembersError } = await import("./telegram/members");
type Reader = import("./telegram/members").MembersReader;
type Row = import("./telegram/members").ReadMember;

const TOKEN = "123456789:AAH" + "z".repeat(32);
let ws: string;
let user: string;
let other: string;

/** Bot API: the bot's status in the group. */
const botApi = (status: string) =>
  (async (url: string | URL) => {
    const method = String(url).split("/").pop();
    const result = method === "getMe" ? { id: 1, username: "kulhad_bot" } : { status };
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;

const person = (i: number, extra: Partial<Row> = {}): Row => ({
  userId: String(1000 + i),
  firstName: ["Asha", "Ravi", "Meera", "Kabir"][i % 4]!,
  lastName: "Rao",
  username: i % 2 ? `user${i}` : null,
  phone: null,
  isBot: false,
  isPremium: false,
  isDeleted: false,
  role: i === 0 ? "creator" : i === 1 ? "admin" : "member",
  joinedAt: null,
  ...extra,
});

/** A reader that hands over these rows in batches of 2, then (optionally) fails. */
const reader = (rows: Row[], opts: { failWith?: Error; session?: string; total?: number } = {}): Reader & { inputs: unknown[] } => {
  const inputs: unknown[] = [];
  return {
    kind: "fake",
    inputs,
    async read(input, onBatch) {
      inputs.push(input);
      for (let i = 0; i < rows.length; i += 2) await onBatch(rows.slice(i, i + 2));
      if (opts.failWith) throw opts.failWith;
      return { total: opts.total ?? rows.length, read: rows.length, session: opts.session ?? null };
    },
  };
};

async function group(chatType = "supergroup", workspaceId = ws) {
  const a = await db.upsertConnectedAccount({ workspaceId, actorId: user, platform: "telegram", externalId: `-100${randomBytes(4).readUInt32BE()}`, displayName: "Kulhad regulars", handle: null, tokens: { botToken: TOKEN }, platformMeta: { chatType, botUsername: "kulhad_bot" } });
  return a.id;
}

async function read(accountId: string, r: Reader | null, status = "administrator") {
  const runId = await db.startMembersRead(ws, accountId, user);
  const out = await runMembersRead({ workspaceId: ws, accountId, runId }, { reader: r, apiBase: "http://tg.test", fetch: botApi(status) });
  return { runId, out };
}
const list = (accountId: string, q: Partial<MembersQuery> = {}) => db.listTelegramMembers(ws, accountId, MembersQuery.parse(q));

beforeAll(async () => {
  await db.connectDb(URI);
  await db.models.Account.db.dropDatabase();
  await db.models.TelegramMember.syncIndexes();
  const a = await db.createUserWithWorkspace({ name: "Members Tester", email: "members@example.com", passwordHash: "x" });
  const b = await db.createUserWithWorkspace({ name: "Other", email: "other-members@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
  other = b.workspaceId;
});

afterAll(async () => {
  await db.disconnectDb();
});

describe("which chats", () => {
  it("only groups: a channel has subscribers, not a member list", async () => {
    const ch = await group("channel");
    await expect(db.startMembersRead(ws, ch, user)).rejects.toMatchObject({ status: 400 });
    await expect(db.listTelegramMembers(ws, ch, MembersQuery.parse({}))).rejects.toMatchObject({ status: 400 });
  });
  it("only the workspace's own groups", async () => {
    const theirs = await group("supergroup", other);
    await expect(db.startMembersRead(ws, theirs, user)).rejects.toMatchObject({ status: 404 });
    await expect(db.listTelegramMembers(ws, theirs, MembersQuery.parse({}))).rejects.toMatchObject({ status: 404 });
  });
  it("only while the bot is an admin there: Telegram isn't even asked otherwise", async () => {
    const g = await group();
    const r = reader([person(0)]);
    const { out } = await read(g, r, "member");
    expect(out).toBe("failed");
    expect(r.inputs).toHaveLength(0);
    const page = await list(g);
    expect(page.state).toMatchObject({ status: "failed", currentRunId: null });
    expect(page.state?.error).toContain("@kulhad_bot isn’t an admin");
    expect(page.members).toEqual([]);
  });
  it("says what to set up when the server has no Telegram app id", async () => {
    const g = await group();
    const { out } = await read(g, null);
    expect(out).toBe("failed");
    expect((await db.getMembersState(ws, g))?.error).toContain("TELEGRAM_API_ID");
  });
});

describe("a read", () => {
  it("stores the list, owners and admins first, and records who asked (not who's in it)", async () => {
    const g = await group();
    const { out } = await read(g, reader([person(3), person(2), person(1), person(0), person(4, { firstName: "", lastName: "", isDeleted: true })], { total: 7 }));
    expect(out).toBe("done");
    const page = await list(g);
    expect(page.members.map((m) => m.role)).toEqual(["creator", "admin", "member", "member", "member"]);
    expect(page.members.at(-1)?.name).toBe("Deleted account");
    expect(page.roles).toEqual({ creator: 1, admin: 1, member: 3, restricted: 0 });
    expect(page.state).toMatchObject({ status: "done", count: 5, total: 7 });
    const audit = await db.models.AuditLog.findOne({ workspaceId: ws, action: "members.read", targetId: g }).lean();
    expect(audit?.meta).toEqual({ count: 5, total: 7 });
    expect(String(audit?.actorId)).toBe(user);
  });

  it("one read at a time; a read stuck for 15 minutes can be replaced", async () => {
    const g = await group();
    const now = new Date();
    await db.startMembersRead(ws, g, user, now);
    await expect(db.startMembersRead(ws, g, user, new Date(now.getTime() + 60_000))).rejects.toMatchObject({ status: 409 });
    await expect(db.startMembersRead(ws, g, user, new Date(now.getTime() + 16 * 60_000))).resolves.toBeTruthy();
  });

  it("a failed read keeps the previous list, whole, and drops its own rows", async () => {
    const g = await group();
    await read(g, reader([person(0), person(1), person(2)]));
    const { out } = await read(g, reader([person(0), person(5), person(6), person(7)], { failWith: classifyMembersError("SOMETHING_NEW") }));
    expect(out).toBe("failed");
    const page = await list(g);
    expect(page.members.map((m) => m.userId).sort()).toEqual(["1000", "1001", "1002"]);
    expect(page.state).toMatchObject({ status: "failed", count: 3 });
    expect(await db.models.TelegramMember.countDocuments({ accountId: g })).toBe(3);
  });

  it("a finished read replaces the list: people who left are gone", async () => {
    const g = await group();
    await read(g, reader([person(0), person(1), person(2)]));
    await read(g, reader([person(0), person(8)]));
    expect((await list(g)).members.map((m) => m.userId).sort()).toEqual(["1000", "1008"]);
    expect(await db.models.TelegramMember.countDocuments({ accountId: g })).toBe(2);
  });

  it("Telegram's flood wait: no new read before the time it gave", async () => {
    const g = await group();
    await read(g, reader([], { failWith: classifyMembersError("FLOOD_WAIT_600") }));
    const st = await db.getMembersState(ws, g);
    expect(new Date(st!.retryAfter!).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    await expect(db.startMembersRead(ws, g, user)).rejects.toMatchObject({ status: 400 });
    await expect(db.startMembersRead(ws, g, user, new Date(Date.now() + 11 * 60_000))).resolves.toBeTruthy();
  });

  it("keeps the bot's MTProto session sealed with its token, and reuses it", async () => {
    const g = await group();
    await read(g, reader([person(0)], { session: "1BQANOTREAL" }));
    const tokens = await db.unsealAccountTokens<{ botToken: string; mtprotoSession?: string }>(ws, g);
    expect(tokens).toEqual({ botToken: TOKEN, mtprotoSession: "1BQANOTREAL" });
    const raw = await db.models.Account.findById(g).select("+encryptedTokens").lean();
    expect(raw?.encryptedTokens).not.toContain("1BQANOTREAL");
    const r = reader([person(0)]);
    await read(g, r);
    expect(r.inputs[0]).toMatchObject({ session: "1BQANOTREAL" });
  });
});

describe("search and pages", () => {
  it("finds by name, @username, id or phone; regex characters are plain text", async () => {
    const g = await group();
    await read(g, reader([person(0, { firstName: "Zoya" }), person(1, { username: "zoya_cafe" }), person(2, { phone: "+919820012345" }), person(3, { firstName: "a.*b" })]));
    expect((await list(g, { q: "zoya" })).members.map((m) => m.userId).sort()).toEqual(["1000", "1001"]);
    expect((await list(g, { q: "@zoya_cafe" })).members.map((m) => m.userId)).toEqual(["1001"]);
    expect((await list(g, { q: "1002" })).members.map((m) => m.userId)).toEqual(["1002"]);
    expect((await list(g, { q: "98200123" })).members.map((m) => m.userId)).toEqual(["1002"]);
    expect((await list(g, { q: "a.*b" })).members.map((m) => m.userId)).toEqual(["1003"]);
    expect((await list(g, { q: "zo.*" })).matching).toBe(0);
    expect((await list(g, { role: "admin" })).members.map((m) => m.userId)).toEqual(["1001"]);
  });

  it("50 to a page", async () => {
    const g = await group();
    await read(g, reader(Array.from({ length: 120 }, (_, i) => person(i + 10))));
    const p3 = await list(g, { page: 3 });
    expect(p3).toMatchObject({ page: 3, pages: 3, matching: 120 });
    expect(p3.members).toHaveLength(20);
    expect((await list(g, { page: 99 })).page).toBe(3);
  });
});

describe("disconnecting", () => {
  it("takes the member list with it", async () => {
    const g = await group();
    await read(g, reader([person(0), person(1)]));
    await db.deleteAccount(ws, user, g);
    expect(await db.models.TelegramMember.countDocuments({ accountId: g })).toBe(0);
  });
});
