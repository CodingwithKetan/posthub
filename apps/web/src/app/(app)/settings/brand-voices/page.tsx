import type { Metadata } from "next";
import { can } from "@posthub/core";
import { listBrandVoices } from "@posthub/db";
import { BrandVoices } from "@/components/settings/brand-voices";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { Notice, Page, PageHeader } from "@/components/ui/misc";
import { requireContext } from "@/server/session";

export const metadata: Metadata = { title: "Brand voices" };

export default async function BrandVoicesPage() {
  const ctx = await requireContext();
  const canEdit = can(ctx.role, "settings:ai");
  const voices = await listBrandVoices(ctx.workspace.id);
  return (
    <Page>
      <PageHeader title="Settings" description="How your brand sounds. Pick a voice in the composer and it's added to every generation." />
      <SettingsTabs role={ctx.role} />
      {!canEdit && <Notice className="mb-4">Only owners can edit brand voices. You can use them in the composer.</Notice>}
      <BrandVoices voices={voices} canEdit={canEdit} />
    </Page>
  );
}
