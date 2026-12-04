import { z } from "zod";
import { notFound } from "@posthub/core";
import { getMediaAssetForRead } from "@posthub/db";
import { signedMediaUrl } from "@posthub/media";
import { route } from "@/server/route";

type Params = { id: string };
const Body = z.object({ variant: z.string().min(1).max(80), ttlSec: z.int().min(60).max(24 * 3600).default(3600) });

/**
 * A signed, expiring public link to one platform copy: what Instagram and Medium will fetch.
 * Exposed in the composer so the link can be checked before publishing exists (Phase 4+).
 */
export const POST = route<typeof Body, Params>({ permission: "post:write", body: Body }, async ({ ctx, params, body }) => {
  const asset = await getMediaAssetForRead(ctx.workspace.id, params.id);
  const v = asset.variants.find((x) => x.key === body.variant);
  if (!v || v.status !== "ready") throw notFound("Platform copy");
  const { url, expiresAt } = signedMediaUrl(String(asset._id), v.key, body.ttlSec);
  return { url, expiresAt: expiresAt.toISOString() };
});
