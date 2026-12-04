import { ContactInput } from "@posthub/core";
import { addContact, listContacts } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "contact:manage" }, async ({ ctx, req }) => {
  const q = req.nextUrl.searchParams;
  const status = q.get("status");
  return listContacts(ctx.workspace.id, {
    listId: q.get("list") || undefined,
    q: q.get("q")?.slice(0, 100) || undefined,
    status: status === "reachable" || status === "opted_out" ? status : "all",
    page: Number(q.get("page")) || 1,
    limit: 50,
  });
});

export const POST = route<typeof ContactInput>({ permission: "contact:manage", body: ContactInput }, async ({ ctx, body }) => ({
  contact: await addContact(ctx.workspace.id, ctx.user.id, body),
}));
