/**
 * Integration tests against a real MongoDB replica set (docker compose up -d mongo).
 *   pnpm test:int
 * Uses the posthub_test database and drops it before each run.
 */
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const BASE = process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true";

const db = await import("./index");
const { models } = db;

let alice: { userId: string; workspaceId: string };
let bob: { userId: string; workspaceId: string };

beforeAll(async () => {
  await db.connectDb(BASE);
  await mongoose.connection.dropDatabase();
  const all = (Object.values(models) as unknown[]).filter((m): m is mongoose.Model<unknown> => typeof m === "function" && "syncIndexes" in m);
  await Promise.all(all.map((m) => m.syncIndexes()));
  alice = await db.createUserWithWorkspace({ name: "Alice Rao", email: "alice@example.com", passwordHash: "x" });
  bob = await db.createUserWithWorkspace({ name: "Bob", email: "bob@example.com", passwordHash: "x" });
});

afterAll(async () => {
  await db.disconnectDb();
});

describe("sign-up", () => {
  it("creates user, workspace and owner membership together", async () => {
    expect(await db.getRole(alice.workspaceId, alice.userId)).toBe("owner");
    const [ws] = await db.listWorkspacesForUser(alice.userId);
    expect(ws).toMatchObject({ name: "Alice’s workspace", role: "owner" });
  });

  it("rejects a duplicate email and leaves no partial workspace behind", async () => {
    const before = await models.Workspace.countDocuments();
    await expect(db.createUserWithWorkspace({ name: "A2", email: "ALICE@example.com", passwordHash: "x" })).rejects.toMatchObject({ code: "conflict" });
    expect(await models.Workspace.countDocuments()).toBe(before);
  });
});

describe("sign-in lookup", () => {
  it("finds a user by email or by username, case-insensitively, and keeps usernames unique", async () => {
    await db.setSignInCredentials(alice.userId, "Alice", "hash-a");
    expect(await db.findUserForSignIn("ALICE@example.com")).toMatchObject({ id: alice.userId, passwordHash: "hash-a" });
    expect(await db.findUserForSignIn(" alice ")).toMatchObject({ id: alice.userId });
    expect(await db.findUserForSignIn("nobody")).toBeNull();
    await expect(db.setSignInCredentials(bob.userId, "alice", "hash-b")).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("accounts", () => {
  it("stores tokens encrypted, hides them from normal reads, unseals on request", async () => {
    const acc = await db.upsertConnectedAccount({
      workspaceId: alice.workspaceId, actorId: alice.userId, platform: "telegram", externalId: "-1001",
      displayName: "Alice channel", tokens: { botToken: "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ" },
    });
    const raw = await mongoose.connection.collection("accounts").findOne({ _id: new mongoose.Types.ObjectId(acc.id) });
    expect(raw!.encryptedTokens).toMatch(/^v1\.k1\./);
    expect(JSON.stringify(raw)).not.toContain("AAHdqTcv");

    const plain = await models.Account.findById(acc.id).lean();
    expect(plain).not.toHaveProperty("encryptedTokens");
    expect(JSON.stringify(await db.listAccounts(alice.workspaceId))).not.toContain("encrypted");

    expect(await db.unsealAccountTokens(alice.workspaceId, acc.id)).toEqual({ botToken: "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ" });
  });

  it("refuses ciphertext copied onto another account", async () => {
    const [a] = await db.listAccounts(alice.workspaceId);
    const other = await db.upsertConnectedAccount({
      workspaceId: alice.workspaceId, actorId: alice.userId, platform: "telegram", externalId: "-1002", displayName: "Other", tokens: { botToken: "other" },
    });
    const stolen = (await models.Account.findById(a!.id).select("+encryptedTokens").lean())!.encryptedTokens;
    await mongoose.connection.collection("accounts").updateOne({ _id: new mongoose.Types.ObjectId(other.id) }, { $set: { encryptedTokens: stolen } });
    await expect(db.unsealAccountTokens(alice.workspaceId, other.id)).rejects.toThrow("Decryption failed");
  });

  it("re-connecting the same external account updates it instead of duplicating", async () => {
    const again = await db.upsertConnectedAccount({
      workspaceId: alice.workspaceId, actorId: alice.userId, platform: "telegram", externalId: "-1001", displayName: "Renamed", tokens: { botToken: "new" },
    });
    expect(again.displayName).toBe("Renamed");
    expect(await models.Account.countDocuments({ workspaceId: alice.workspaceId, externalId: "-1001" })).toBe(1);
  });

  it("saves renewed tokens sealed, only for the account's own workspace", async () => {
    const yt = await db.upsertConnectedAccount({
      workspaceId: alice.workspaceId, actorId: alice.userId, platform: "youtube", externalId: "UCalice", displayName: "Alice cooks",
      tokens: { refreshToken: "1//r", accessToken: "ya29.old", accessTokenExpiresAt: "2026-01-01T00:00:00Z", scopes: [] },
    });
    await db.saveRefreshedTokens(alice.workspaceId, yt.id, { refreshToken: "1//r", accessToken: "ya29.new", accessTokenExpiresAt: "2026-01-01T01:00:00Z", scopes: [] });
    expect(await db.unsealAccountTokens(alice.workspaceId, yt.id)).toMatchObject({ accessToken: "ya29.new" });
    const raw = await mongoose.connection.collection("accounts").findOne({ _id: new mongoose.Types.ObjectId(yt.id) });
    expect(JSON.stringify(raw)).not.toContain("ya29");
    await expect(db.saveRefreshedTokens(bob.workspaceId, yt.id, { accessToken: "stolen" })).rejects.toMatchObject({ code: "not_found" });
    await models.Account.deleteOne({ _id: yt.id });
  });

  it("counts the YouTube quota per day, from any number of callers", async () => {
    await Promise.all(Array.from({ length: 20 }, () => db.spendQuota("youtube", "2026-07-11", 50)));
    await db.spendQuota("youtube", "2026-07-11", 0, 1);
    await db.spendQuota("youtube", "2026-07-11", 0, 0);
    expect(await db.getQuota("youtube", "2026-07-11")).toEqual({ provider: "youtube", day: "2026-07-11", units: 1000, uploads: 1 });
    expect(await db.getQuota("youtube", "2026-07-12")).toEqual({ provider: "youtube", day: "2026-07-12", units: 0, uploads: 0 });
  });

  it("keeps workspaces apart", async () => {
    const [a] = await db.listAccounts(alice.workspaceId);
    await expect(db.getAccount(bob.workspaceId, a!.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(db.updateAccountSettings(bob.workspaceId, bob.userId, a!.id, { labels: ["hijack"] })).rejects.toMatchObject({ code: "not_found" });
    await expect(db.unsealAccountTokens(bob.workspaceId, a!.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await db.listAccounts(bob.workspaceId)).toEqual([]);
  });

  it("updates settings and writes an audit entry without values", async () => {
    const [a] = await db.listAccounts(alice.workspaceId);
    const updated = await db.updateAccountSettings(alice.workspaceId, alice.userId, a!.id, { labels: ["hindi"], dailyCap: 5, defaultSignature: "— Alice" });
    expect(updated).toMatchObject({ labels: ["hindi"], dailyCap: 5 });
    const log = await models.AuditLog.findOne({ action: "account.update", targetId: a!.id }).lean();
    expect(log!.meta).toEqual({ fields: ["labels", "dailyCap", "defaultSignature"] });
  });
});

describe("groups", () => {
  it("creates groups, rejects other workspaces' accounts and duplicate names (any case)", async () => {
    const accounts = await db.listAccounts(alice.workspaceId);
    const g = await db.createGroup(alice.workspaceId, alice.userId, { name: "Client A", description: "", accountIds: accounts.map((a) => a.id) });
    expect(g.accountIds).toHaveLength(accounts.length);
    await expect(db.createGroup(alice.workspaceId, alice.userId, { name: "client a", description: "", accountIds: [] })).rejects.toMatchObject({ code: "conflict" });
    await expect(db.createGroup(bob.workspaceId, bob.userId, { name: "Steal", description: "", accountIds: [accounts[0]!.id] })).rejects.toMatchObject({ code: "invalid" });
    expect(await db.listAccounts(alice.workspaceId, { groupId: g.id })).toHaveLength(accounts.length);
  });

  it("removes a disconnected account from its groups", async () => {
    const [a] = await db.listAccounts(alice.workspaceId);
    await db.deleteAccount(alice.workspaceId, alice.userId, a!.id);
    const [g] = await db.listGroups(alice.workspaceId);
    expect(g!.accountIds).not.toContain(a!.id);
  });
});

describe("members", () => {
  it("adds members, changes roles, and never removes the last owner", async () => {
    await db.addMember(alice.workspaceId, alice.userId, "bob@example.com", "editor");
    expect(await db.getRole(alice.workspaceId, bob.userId)).toBe("editor");
    await expect(db.addMember(alice.workspaceId, alice.userId, "bob@example.com", "editor")).rejects.toMatchObject({ code: "conflict" });
    await expect(db.addMember(alice.workspaceId, alice.userId, "nobody@example.com", "editor")).rejects.toMatchObject({ code: "not_found" });

    await expect(db.changeRole(alice.workspaceId, alice.userId, alice.userId, "editor")).rejects.toMatchObject({ code: "conflict" });
    await expect(db.removeMember(alice.workspaceId, alice.userId, alice.userId)).rejects.toMatchObject({ code: "conflict" });

    await db.changeRole(alice.workspaceId, alice.userId, bob.userId, "owner");
    await db.changeRole(alice.workspaceId, bob.userId, alice.userId, "approver"); // now allowed: Bob is also an owner
    expect(await db.getRole(alice.workspaceId, alice.userId)).toBe("approver");
    const log = await models.AuditLog.findOne({ action: "member.role_change", targetId: alice.userId }).lean();
    expect(log!.meta).toEqual({ from: "owner", to: "approver" });
  });
});

describe("AI connections", () => {
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Claude",
    provider: "anthropic" as const,
    apiKey: "sk-ant-secret-value-1234567890",
    baseUrl: null,
    models: [{ id: "claude-opus-5-5", capabilities: ["text" as const, "vision" as const], inputPricePerM: 4, outputPricePerM: 20 }],
    structuredMode: "json_schema" as const,
    timeoutSec: 300,
    ...over,
  });

  it("stores the key encrypted, never returns it, and can unseal it", async () => {
    const c = await db.createAiConnection(alice.workspaceId, alice.userId, input());
    expect(c.hasKey).toBe(true);
    expect(JSON.stringify(c)).not.toContain("sk-ant");
    const raw = await models.AiConnection.findById(c.id).select("+encryptedKey").lean();
    expect(raw!.encryptedKey).toMatch(/^v1\./);
    expect(raw!.encryptedKey).not.toContain("secret");
    expect(JSON.stringify(await db.listAiConnections(alice.workspaceId))).not.toContain("sk-ant");
    expect((await db.unsealAiConnection(alice.workspaceId, c.id)).apiKey).toBe("sk-ant-secret-value-1234567890");
    // Another workspace can't read it.
    await expect(db.unsealAiConnection(bob.workspaceId, c.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps the key on update when none is sent, and removes it on null", async () => {
    const c = await db.createAiConnection(alice.workspaceId, alice.userId, input({ name: "Keep" }));
    await db.updateAiConnection(alice.workspaceId, alice.userId, c.id, input({ name: "Keep", apiKey: undefined }));
    expect((await db.unsealAiConnection(alice.workspaceId, c.id)).apiKey).toBe("sk-ant-secret-value-1234567890");
    const removed = await db.updateAiConnection(alice.workspaceId, alice.userId, c.id, input({ name: "Keep", apiKey: null }));
    expect(removed.hasKey).toBe(false);
    await expect(db.updateAiConnection(alice.workspaceId, alice.userId, c.id, input({ name: "Keep", provider: "openai" }))).rejects.toMatchObject({ code: "invalid" });
  });

  it("validates task defaults and clears them when the connection or model goes away", async () => {
    const c = await db.createAiConnection(alice.workspaceId, alice.userId, input({ name: "Defaults" }));
    await expect(db.updateAiSettings(alice.workspaceId, alice.userId, { tasks: { copywriting: { connectionId: c.id, model: "nope" } } })).rejects.toMatchObject({ code: "invalid" });
    await db.updateAiSettings(alice.workspaceId, alice.userId, { tasks: { copywriting: { connectionId: c.id, model: "claude-opus-5-5", effort: "high" } } });
    expect((await db.getAiSettings(alice.workspaceId)).tasks.copywriting).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
    await db.updateAiConnection(alice.workspaceId, alice.userId, c.id, input({ name: "Defaults", models: [{ id: "claude-haiku-5-5", capabilities: ["text"], inputPricePerM: null, outputPricePerM: null }] }));
    expect((await db.getAiSettings(alice.workspaceId)).tasks.copywriting).toBeNull();
    await db.updateAiSettings(alice.workspaceId, alice.userId, { tasks: { vision: { connectionId: c.id, model: "claude-haiku-5-5" } } });
    await db.deleteAiConnection(alice.workspaceId, alice.userId, c.id);
    expect((await db.getAiSettings(alice.workspaceId)).tasks.vision).toBeNull();
  });
});

describe("prompt templates", () => {
  it("appends versions, skips no-op saves, and restores by appending", async () => {
    const v1 = await db.addTemplateVersion(alice.workspaceId, alice.userId, "alt_text", "Body one {{language}}", "first");
    const same = await db.addTemplateVersion(alice.workspaceId, alice.userId, "alt_text", "Body one {{language}}", "again");
    expect(same.version).toBe(v1.version);
    const v2 = await db.addTemplateVersion(alice.workspaceId, alice.userId, "alt_text", "Body two", "");
    const v3 = await db.addTemplateVersion(alice.workspaceId, alice.userId, "alt_text", v1.body, "Restored version 1");
    expect([v1.version, v2.version, v3.version]).toEqual([1, 2, 3]);
    expect((await db.latestTemplates(alice.workspaceId)).alt_text).toMatchObject({ version: 3, versions: 3, body: "Body one {{language}}" });
    expect((await db.templateHistory(alice.workspaceId, "alt_text")).map((h) => h.version)).toEqual([3, 2, 1]);
    expect(await db.latestTemplates(bob.workspaceId)).toEqual({});
  });
});

describe("drafts", () => {
  it("saves invalid drafts with their issues, and rejects a stale version", async () => {
    const d = await db.createDraft(alice.workspaceId, alice.userId);
    expect(d.valid).toBe(false);
    expect(d.issues.some((i) => i.path === "/core/topic")).toBe(true);
    const pkg = { ...d.package, core: { ...(d.package.core as object), topic: "Monsoon menu" } };
    const saved = await db.saveDraft(alice.workspaceId, alice.userId, d.id, { package: pkg, platforms: ["instagram"], version: d.version, seenGenerationId: "6b116674e9420cb7efa5b2b4" });
    expect(saved).toMatchObject({ valid: true, version: d.version + 1, title: "Monsoon menu", seenGenerationId: "6b116674e9420cb7efa5b2b4" });
    await expect(db.saveDraft(alice.workspaceId, alice.userId, d.id, { package: pkg, platforms: [], version: d.version })).rejects.toMatchObject({ code: "conflict" });
    await expect(db.getDraft(bob.workspaceId, d.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("usage", () => {
  it("totals per generation, and reports unknown cost as null rather than $0", async () => {
    const g = await db.startGeneration({ workspaceId: alice.workspaceId, actorId: alice.userId, draftId: null, kind: "package", connectionId: null, provider: "openai_compatible", model: "local", input: {} });
    const base = { workspaceId: alice.workspaceId, generationId: g, userId: alice.userId, connectionId: null, task: "copywriting", operation: "package.generate", provider: "openai_compatible", ms: 5, ok: true, errorKind: null, attempt: 1 };
    await db.recordUsage({ ...base, model: "priced", inputTokens: 1000, outputTokens: 500, costUsd: 0.01 });
    await db.recordUsage({ ...base, model: "local", inputTokens: 2000, outputTokens: 100, costUsd: null });
    await db.recordUsage({ ...base, model: "local", inputTokens: 0, outputTokens: 0, costUsd: null, ok: false, errorKind: "network" });
    const fin = await db.finishGeneration(alice.workspaceId, g, { output: { ok: true } });
    expect(fin.totals).toEqual({ calls: 3, inputTokens: 3000, outputTokens: 600, costUsd: null });
    const { rows } = await db.usageSummary(alice.workspaceId);
    expect(rows.find((r) => r.model === "priced")).toMatchObject({ calls: 1, costUsd: 0.01 });
    expect(rows.find((r) => r.model === "local")).toMatchObject({ calls: 2, failed: 1, costUsd: null });
  });
});
