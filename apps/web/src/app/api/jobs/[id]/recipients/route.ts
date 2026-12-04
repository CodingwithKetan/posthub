import { whatsappJobProblems } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

/** WhatsApp recipients of a job who didn't get it (failed, or couldn't be confirmed), with why. */
export const GET = route<undefined, Params>({ permission: "contact:manage" }, async ({ ctx, params }) => ({
  recipients: await whatsappJobProblems(ctx.workspace.id, params.id, 100),
}));
