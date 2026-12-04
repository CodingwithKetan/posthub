import { AddMemberInput } from "@posthub/core";
import { addMember, listMembers } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({}, async ({ ctx }) => ({ members: await listMembers(ctx.workspace.id) }));

export const POST = route({ permission: "member:manage", body: AddMemberInput }, async ({ ctx, body }) => {
  await addMember(ctx.workspace.id, ctx.user.id, body.email, body.role);
  return { ok: true };
});
