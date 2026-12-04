import { cancelPost } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const POST = route<undefined, Params>({ permission: "post:publish" }, async ({ ctx, params }) => ({
  canceled: await cancelPost(ctx.workspace.id, ctx.user.id, params.id),
}));
