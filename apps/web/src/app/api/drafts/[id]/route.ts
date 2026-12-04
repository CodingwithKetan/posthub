import { DraftSaveInput, requiredVariants } from "@posthub/core";
import { deleteDraft, getDraft, requestVariants, saveDraft } from "@posthub/db";
import { logger } from "@posthub/log";
import { enqueueMedia } from "@posthub/media";
import { route } from "@/server/route";

type Params = { id: string };

export const GET = route<undefined, Params>({ permission: "post:write" }, async ({ ctx, params }) => ({ draft: await getDraft(ctx.workspace.id, params.id) }));

/**
 * Save, then ask for any platform copies of the draft's media that don't exist yet (a crop for
 * Instagram, a smaller video for WhatsApp…). Existing copies are reused; the worker makes the rest.
 * A queue hiccup doesn't fail the save: the copies are already recorded as pending, and the
 * worker's sweeper queues them again.
 */
export const PUT = route<typeof DraftSaveInput, Params>({ permission: "post:write", body: DraftSaveInput }, async ({ ctx, params, body }) => {
  const draft = await saveDraft(ctx.workspace.id, ctx.user.id, params.id, body);
  try {
    const added = await requestVariants(ctx.workspace.id, requiredVariants(body.package, body.platforms));
    await enqueueMedia(added.map((a) => ({ kind: "variant" as const, ...a })));
  } catch (err) {
    logger.warn({ err, draftId: params.id }, "couldn't request media variants");
  }
  return { draft };
});

export const DELETE = route<undefined, Params>({ permission: "post:write" }, async ({ ctx, params }) => {
  await deleteDraft(ctx.workspace.id, ctx.user.id, params.id);
  return { ok: true };
});
