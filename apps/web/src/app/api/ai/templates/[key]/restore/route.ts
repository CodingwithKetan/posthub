import { z } from "zod";
import { notFound } from "@posthub/core";
import { TEMPLATES, isTemplateKey } from "@posthub/ai";
import { addTemplateVersion, templateHistory } from "@posthub/db";
import { route } from "@/server/route";

type Params = { key: string };
const Body = z.object({ version: z.int().min(0) });

/** Rollback = a new version with an old body, so the history keeps every step. Version 0 is the built-in default. */
export const POST = route<typeof Body, Params>({ permission: "settings:ai", body: Body }, async ({ ctx, params, body }) => {
  if (!isTemplateKey(params.key)) throw notFound("Template");
  const key = params.key;
  let source = TEMPLATES[key].body;
  if (body.version > 0) {
    const found = (await templateHistory(ctx.workspace.id, key)).find((v) => v.version === body.version);
    if (!found) throw notFound("Template version");
    source = found.body;
  }
  const note = body.version === 0 ? "Reset to the built-in default" : `Restored version ${body.version}`;
  return { version: await addTemplateVersion(ctx.workspace.id, ctx.user.id, key, source, note) };
});
