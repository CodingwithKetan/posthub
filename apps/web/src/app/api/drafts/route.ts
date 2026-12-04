import { z } from "zod";
import { LanguageTag } from "@posthub/core";
import { createDraft, listDrafts } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "post:write" }, async ({ ctx }) => ({ drafts: await listDrafts(ctx.workspace.id) }));

const Body = z.object({ language: LanguageTag.optional() });
export const POST = route({ permission: "post:write", body: Body }, async ({ ctx, body }) => ({
  draft: await createDraft(ctx.workspace.id, ctx.user.id, { language: body.language }),
}));
