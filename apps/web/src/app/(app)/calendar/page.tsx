import type { Metadata } from "next";
import { can, localParts } from "@posthub/core";
import { getWorkspace } from "@posthub/db";
import { Calendar, type CalendarView } from "@/components/calendar/calendar";
import { NewDraftButton } from "@/components/compose/new-draft-button";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Calendar" };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ view?: string; date?: string }> }) {
  const ctx = await requireContext();
  if (!can(ctx.role, "post:write")) {
    return (
      <Page>
        <PageHeader title="Calendar" />
        <Notice>Your role can&apos;t see posts.</Notice>
      </Page>
    );
  }
  const workspace = await getWorkspace(ctx.workspace.id);
  const tz = workspace.settings.timezone;
  const sp = await searchParams;
  const today = localParts(new Date(), tz).date;
  const view: CalendarView = sp.view === "week" ? "week" : "month";
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && !Number.isNaN(Date.parse(sp.date)) ? sp.date : today;

  return (
    <Page className="max-w-7xl">
      <PageHeader title="Calendar" description="Everything planned and sent, by day. Drag a post to another day or hour to move it." actions={<NewDraftButton />} />
      <Calendar timezone={tz} today={today} initialView={view} initialDate={date} canMove={can(ctx.role, "post:publish") || can(ctx.role, "post:approve")} />
    </Page>
  );
}
