import { notFound } from "@posthub/core";
import { getMediaAssetForRead } from "@posthub/db";
import { getStorage, thumbnail } from "@posthub/media";
import { route } from "@/server/route";
import { serveStored } from "@/server/serve-media";

type Params = { id: string };

/**
 * Workspace members only.
 *   (none)           the stored file (images: already cleaned of metadata unless the workspace keeps it)
 *   ?size=thumb      small WebP preview (a video's poster frame for videos)
 *   ?variant=<key>   a platform copy, once ready
 */
export const GET = route<undefined, Params>({}, async ({ ctx, params, req }) => {
  const asset = await getMediaAssetForRead(ctx.workspace.id, params.id);
  const q = req.nextUrl.searchParams;
  const cache = "private, max-age=3600";

  if (q.get("size") === "thumb") {
    const source = asset.kind === "video" ? asset.posterKey : asset.kind === "image" ? asset.storageKey : null;
    if (!source) throw notFound("Preview");
    const data = await thumbnail(await getStorage().get(source));
    return new Response(new Uint8Array(data), {
      headers: { "content-type": "image/webp", "content-length": String(data.length), "cache-control": cache, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
    });
  }

  const variantKey = q.get("variant");
  if (variantKey) {
    const v = asset.variants.find((x) => x.key === variantKey);
    if (!v || v.status !== "ready" || !v.storageKey || !v.mimeType) throw notFound("Platform copy");
    return serveStored(req, v.storageKey, v.mimeType, cache);
  }
  if (asset.status !== "ready" && asset.kind === "video") throw notFound("Video (still processing)");
  return serveStored(req, asset.storageKey, asset.mimeType, cache);
});
