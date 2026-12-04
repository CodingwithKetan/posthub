import { WorkspaceSettingsInput } from "@posthub/core";
import { updateWorkspaceSettings } from "@posthub/db";
import { route } from "@/server/route";

export const PATCH = route({ permission: "workspace:manage", body: WorkspaceSettingsInput }, async ({ ctx, body }) => ({
  workspace: await updateWorkspaceSettings(ctx.workspace.id, ctx.user.id, body),
}));
