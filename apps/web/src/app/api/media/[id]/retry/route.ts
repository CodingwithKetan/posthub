import { z } from "zod";
import { notFound } from "@posthub/core";
import { retryVariant } from "@posthub/db";
import { enqueueMedia } from "@posthub/media";
import { route } from "@/server/route";

type Params = { id: string };
const Body = z.object({ variant: z.string().min(1).max(80) });

/** "Try again" on a platform copy that failed. */
export const POST = route<typeof Body, Params>({ permission: "post:write", body: Body }, async ({ ctx, params, body }) => {
  if (!(await retryVariant(ctx.workspace.id, params.id, body.variant))) throw notFound("Failed platform copy");
  await enqueueMedia([{ kind: "variant", assetId: params.id, variant: body.variant }]);
  return { ok: true };
});
