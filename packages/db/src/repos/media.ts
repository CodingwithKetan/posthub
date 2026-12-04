import { Types } from "mongoose";
import { notFound } from "@posthub/core";
import { connectDb } from "../connection";
import { toMediaAssetDTO, type MediaAssetDTO } from "../dto-ai";
import { MediaAsset, type IMediaAsset, type IMediaVariant, type IVideoFacts } from "../models";

const oid = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) throw notFound(what);
  return new Types.ObjectId(id);
};

type NewAsset = Pick<IMediaAsset, "kind" | "storageKey" | "mimeType" | "sizeBytes" | "width" | "height" | "sha256" | "originalName" | "source"> &
  Partial<Pick<IMediaAsset, "status" | "metadataStripped" | "durationSec" | "caption">> & { workspaceId: string; createdBy: string };

export async function createMediaAsset(args: NewAsset): Promise<MediaAssetDTO> {
  await connectDb();
  const [doc] = await MediaAsset.create([{ status: "ready", ...args }]);
  return toMediaAssetDTO(doc!.toObject());
}

/** Includes the storage key: server-side use only. */
export async function getMediaAssetForRead(workspaceId: string, id: string): Promise<IMediaAsset> {
  await connectDb();
  const d = await MediaAsset.findOne({ _id: oid(id, "Media"), workspaceId }).lean();
  if (!d) throw notFound("Media");
  return d;
}

export async function listMediaAssets(workspaceId: string, ids: string[]): Promise<MediaAssetDTO[]> {
  await connectDb();
  const valid = ids.filter((id) => Types.ObjectId.isValid(id)).slice(0, 50);
  const docs = await MediaAsset.find({ _id: { $in: valid }, workspaceId }).lean();
  return docs.map(toMediaAssetDTO);
}

// ---------- worker side (by id, no workspace scope: jobs carry ids the server created) ----------
export async function getMediaAssetById(id: string): Promise<IMediaAsset | null> {
  await connectDb();
  return Types.ObjectId.isValid(id) ? MediaAsset.findById(id).lean() : null;
}

/** Server-side only (includes storage keys): the media a post uses, for the publisher. */
export async function getMediaAssetsForPublish(workspaceId: string, ids: string[]): Promise<IMediaAsset[]> {
  await connectDb();
  const valid = ids.filter((i) => Types.ObjectId.isValid(i));
  return valid.length ? MediaAsset.find({ _id: { $in: valid }, workspaceId }).lean() : [];
}

export async function completeMediaProcessing(
  id: string,
  facts: { width: number; height: number; durationSec: number | null; video: IVideoFacts | null; storageKey: string; mimeType: string; sizeBytes: number; posterKey: string | null; metadataStripped: boolean },
): Promise<void> {
  await connectDb();
  await MediaAsset.updateOne({ _id: id }, { $set: { ...facts, status: "ready", error: null } });
}

export async function failMediaProcessing(id: string, error: string): Promise<void> {
  await connectDb();
  await MediaAsset.updateOne({ _id: id }, { $set: { status: "failed", error: error.slice(0, 500) } });
}

/**
 * Ask for platform copies. Only adds variants the asset doesn't have yet, and only for assets that
 * finished processing. Returns the ones newly added, which the caller enqueues.
 */
export async function requestVariants(workspaceId: string, wanted: Array<{ assetId: string; variant: string }>): Promise<Array<{ assetId: string; variant: string }>> {
  await connectDb();
  const added: Array<{ assetId: string; variant: string }> = [];
  for (const w of wanted.slice(0, 200)) {
    if (!Types.ObjectId.isValid(w.assetId)) continue;
    const v: Partial<IMediaVariant> = { key: w.variant, status: "pending", storageKey: null, notes: [], error: null, attempts: 0, updatedAt: new Date() };
    const r = await MediaAsset.updateOne({ _id: w.assetId, workspaceId, status: "ready", "variants.key": { $ne: w.variant } }, { $push: { variants: v } });
    if (r.modifiedCount === 1) added.push(w);
  }
  return added;
}

/** A failed variant goes back to pending (the person clicked "Try again"). */
export async function retryVariant(workspaceId: string, assetId: string, key: string): Promise<boolean> {
  await connectDb();
  const r = await MediaAsset.updateOne(
    { _id: oid(assetId, "Media"), workspaceId, variants: { $elemMatch: { key, status: "failed" } } },
    { $set: { "variants.$.status": "pending", "variants.$.error": null, "variants.$.attempts": 0, "variants.$.updatedAt": new Date() } },
  );
  return r.modifiedCount === 1;
}

/** Mark a variant as being worked on. Returns false when it's gone or already done. */
export async function claimVariant(assetId: string, key: string): Promise<boolean> {
  await connectDb();
  const r = await MediaAsset.updateOne(
    { _id: assetId, variants: { $elemMatch: { key, status: { $in: ["pending", "processing"] } } } },
    { $set: { "variants.$.status": "processing", "variants.$.updatedAt": new Date() }, $inc: { "variants.$.attempts": 1 } },
  );
  return r.modifiedCount === 1;
}

export async function finishVariant(
  assetId: string,
  key: string,
  result: { storageKey: string; mimeType: string; sizeBytes: number; width: number; height: number; notes: string[] },
): Promise<void> {
  await connectDb();
  await MediaAsset.updateOne(
    { _id: assetId, "variants.key": key },
    {
      $set: {
        "variants.$.status": "ready",
        "variants.$.storageKey": result.storageKey,
        "variants.$.mimeType": result.mimeType,
        "variants.$.sizeBytes": result.sizeBytes,
        "variants.$.width": result.width,
        "variants.$.height": result.height,
        "variants.$.notes": result.notes,
        "variants.$.error": null,
        "variants.$.updatedAt": new Date(),
      },
    },
  );
}

export async function failVariant(assetId: string, key: string, error: string, final: boolean): Promise<void> {
  await connectDb();
  await MediaAsset.updateOne(
    { _id: assetId, "variants.key": key },
    { $set: { "variants.$.status": final ? "failed" : "pending", "variants.$.error": error.slice(0, 500), "variants.$.updatedAt": new Date() } },
  );
}

/** Work that was queued or started but hasn't moved for a while: the queue lost it, or a worker died. */
export async function findStuckMedia(olderThan: Date): Promise<{ assets: string[]; variants: Array<{ assetId: string; variant: string }> }> {
  await connectDb();
  const assets = await MediaAsset.find({ status: "processing", updatedAt: { $lt: olderThan } }, { _id: 1 }).limit(100).lean();
  const withVariants = await MediaAsset.find(
    { variants: { $elemMatch: { status: { $in: ["pending", "processing"] }, updatedAt: { $lt: olderThan } } } },
    { _id: 1, variants: 1 },
  )
    .limit(100)
    .lean();
  const variants = withVariants.flatMap((a) =>
    a.variants.filter((v) => (v.status === "pending" || v.status === "processing") && v.updatedAt < olderThan).map((v) => ({ assetId: String(a._id), variant: v.key })),
  );
  return { assets: assets.map((a) => String(a._id)), variants };
}

/** Touch so the sweeper doesn't pick it up again straight away. */
export async function touchMedia(assetId: string): Promise<void> {
  await connectDb();
  const now = new Date();
  await MediaAsset.updateOne(
    { _id: assetId },
    { $set: { updatedAt: now, "variants.$[v].updatedAt": now } },
    { arrayFilters: [{ "v.status": { $in: ["pending", "processing"] } }] },
  );
}
