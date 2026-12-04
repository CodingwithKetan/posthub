import { getPost } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

export const GET = route<undefined, Params>({ permission: "post:write" }, async ({ ctx, params }) => getPost(ctx.workspace.id, params.id));
