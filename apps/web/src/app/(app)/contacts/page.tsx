import type { Metadata } from "next";
import { can } from "@posthub/core";
import { listContactLists, listContacts } from "@posthub/db";
import { ContactsManager } from "@/components/contacts/contacts-manager";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Contacts" };

type Search = { list?: string; q?: string; status?: string; page?: string };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const ctx = await requireContext();
  const sp = await searchParams;
  if (!can(ctx.role, "contact:manage")) {
    return (
      <Page>
        <PageHeader title="Contacts" description="People who agreed to get WhatsApp messages from this workspace." />
        <Notice>Only owners and editors can see contacts: they’re people’s phone numbers. You can still pick lists when you write a post.</Notice>
      </Page>
    );
  }
  const lists = await listContactLists(ctx.workspace.id);
  const listId = sp.list && lists.some((l) => l.id === sp.list) ? sp.list : undefined;
  const status = sp.status === "reachable" || sp.status === "opted_out" ? sp.status : "all";
  const result = await listContacts(ctx.workspace.id, { listId, q: sp.q?.slice(0, 100), status, page: Number(sp.page) || 1, limit: 50 });
  return (
    <Page>
      <ContactsManager lists={lists} listId={listId ?? null} q={sp.q ?? ""} status={status} result={result} />
    </Page>
  );
}
