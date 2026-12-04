/**
 * Media asset bookkeeping against a real MongoDB (own database, so it can't disturb db.int.test).
 */
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEYS ??= `k1:${randomBytes(32).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
const BASE = (process.env.MONGODB_TEST_URI ?? "mongodb://localhost:27017/posthub_test?directConnection=true").replace("/posthub_test", "/posthub_test_media");

const db = await import("./index");

let ws: string;
let user: string;
let other: string;

beforeAll(async () => {
  await db.connectDb(BASE);
  await mongoose.connection.dropDatabase();
  await db.models.MediaAsset.syncIndexes();
  const a = await db.createUserWithWorkspace({ name: "Media Tester", email: "media@example.com", passwordHash: "x" });
  const b = await db.createUserWithWorkspace({ name: "Other", email: "other-media@example.com", passwordHash: "x" });
  ws = a.workspaceId;
  user = a.userId;
  other = b.workspaceId;
});

afterAll(async () => {
  await db.disconnectDb();
});

const asset = (over: Record<string, unknown> = {}) =>
  db.createMediaAsset({
    workspaceId: ws,
    createdBy: user,
    kind: "image",
    storageKey: `${ws}/2026/12/${crypto.randomUUID()}.jpg`,
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    width: 1080,
    height: 1920,
    sha256: "x".repeat(64),
    originalName: "chai.jpg",
    source: "upload",
    ...over,
  });

describe("variants", () => {
  it("adds each variant once, only for ready assets in the workspace", async () => {
    const a = await asset();
    const want = [
      { assetId: a.id, variant: "instagram.image" },
      { assetId: a.id, variant: "telegram.photo" },
    ];
    expect(await db.requestVariants(ws, want)).toEqual(want);
    expect(await db.requestVariants(ws, want)).toEqual([]);
    expect(await db.requestVariants(other, [{ assetId: a.id, variant: "facebook.image" }])).toEqual([]);

    const v = await asset({ kind: "video", status: "processing", mimeType: "video/mp4", storageKey: `${ws}/2026/12/${crypto.randomUUID()}.mp4`, width: 0, height: 0 });
    expect(await db.requestVariants(ws, [{ assetId: v.id, variant: "instagram.reel" }])).toEqual([]);
    const [dto] = await db.listMediaAssets(ws, [a.id]);
    expect(dto!.variants.map((x) => [x.key, x.status])).toEqual([
      ["instagram.image", "pending"],
      ["telegram.photo", "pending"],
    ]);
  });

  it("claims, finishes, fails and retries", async () => {
    const a = await asset();
    await db.requestVariants(ws, [{ assetId: a.id, variant: "whatsapp.image" }]);
    expect(await db.claimVariant(a.id, "whatsapp.image")).toBe(true);
    await db.failVariant(a.id, "whatsapp.image", "boom", false);
    let [d] = await db.listMediaAssets(ws, [a.id]);
    expect(d!.variants[0]).toMatchObject({ status: "pending", error: "boom" });

    expect(await db.claimVariant(a.id, "whatsapp.image")).toBe(true);
    await db.failVariant(a.id, "whatsapp.image", "Still broken", true);
    [d] = await db.listMediaAssets(ws, [a.id]);
    expect(d!.variants[0]).toMatchObject({ status: "failed", error: "Still broken" });
    expect(await db.claimVariant(a.id, "whatsapp.image")).toBe(false);

    expect(await db.retryVariant(other, a.id, "whatsapp.image")).toBe(false);
    expect(await db.retryVariant(ws, a.id, "whatsapp.image")).toBe(true);
    expect(await db.claimVariant(a.id, "whatsapp.image")).toBe(true);
    await db.finishVariant(a.id, "whatsapp.image", { storageKey: "k", mimeType: "image/jpeg", sizeBytes: 10, width: 100, height: 100, notes: ["Resized"] });
    [d] = await db.listMediaAssets(ws, [a.id]);
    expect(d!.variants[0]).toMatchObject({ status: "ready", width: 100, notes: ["Resized"], error: null });
    // The DTO never exposes storage keys.
    expect(JSON.stringify(d)).not.toContain('"storageKey"');
  });

  it("finds work that stopped moving, and touching it resets the clock", async () => {
    const a = await asset();
    await db.requestVariants(ws, [{ assetId: a.id, variant: "medium.image" }]);
    const future = new Date(Date.now() + 60_000);
    let stuck = await db.findStuckMedia(future);
    expect(stuck.variants).toContainEqual({ assetId: a.id, variant: "medium.image" });
    expect((await db.findStuckMedia(new Date(Date.now() - 60_000))).variants).not.toContainEqual({ assetId: a.id, variant: "medium.image" });
    await db.touchMedia(a.id);
    stuck = await db.findStuckMedia(new Date(Date.now() - 1000));
    expect(stuck.variants).not.toContainEqual({ assetId: a.id, variant: "medium.image" });
  });

  it("records video processing results", async () => {
    const v = await asset({ kind: "video", status: "processing", mimeType: "video/mp4", storageKey: `${ws}/2026/12/${crypto.randomUUID()}.mp4`, width: 0, height: 0 });
    expect((await db.findStuckMedia(new Date(Date.now() + 60_000))).assets).toContain(v.id);
    await db.completeMediaProcessing(v.id, {
      width: 1080,
      height: 1920,
      durationSec: 12.5,
      video: { videoCodec: "h264", audioCodec: "aac", fps: 30, container: "mp4", bitrateKbps: 4000 },
      storageKey: `${ws}/2026/12/${crypto.randomUUID()}.mp4`,
      mimeType: "video/mp4",
      sizeBytes: 5000,
      posterKey: null,
      metadataStripped: true,
    });
    const [d] = await db.listMediaAssets(ws, [v.id]);
    expect(d).toMatchObject({ status: "ready", width: 1080, durationSec: 12.5, metadataStripped: true, video: { videoCodec: "h264" } });
  });
});

describe("workspace privacy setting", () => {
  it("strips media metadata by default and can be turned off", async () => {
    expect((await db.getWorkspace(ws)).settings.stripMediaMetadata).toBe(true);
    await db.updateWorkspaceSettings(ws, user, { stripMediaMetadata: false });
    expect((await db.getWorkspace(ws)).settings.stripMediaMetadata).toBe(false);
  });
});
