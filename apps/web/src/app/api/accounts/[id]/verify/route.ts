import { getAccount } from "@posthub/db";
import { adapterContext, checkAccountHealth } from "@posthub/publishing";
import { route } from "@/server/route";

type Params = { id: string };

const noMedia = async (): Promise<Buffer> => {
  throw new Error("not used for checks");
};

/** "Check now": is the connection still good? */
export const POST = route<undefined, Params>(
  { permission: "account:manage", rateLimit: { name: "verify", limit: 20, windowSec: 60 } },
  async ({ ctx, params }) => {
    await getAccount(ctx.workspace.id, params.id);
    const result = await checkAccountHealth(ctx.workspace.id, params.id, adapterContext({ readMedia: noMedia }));
    return { result, account: await getAccount(ctx.workspace.id, params.id) };
  },
);
