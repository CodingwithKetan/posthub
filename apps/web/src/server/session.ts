import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import type { Role } from "@posthub/core";
import { getActiveUser, listWorkspacesForUser, type UserDTO } from "@posthub/db";
import { authOptions } from "./auth";

export const WORKSPACE_COOKIE = "ph_ws";

export type WorkspaceContext = {
  user: UserDTO;
  workspace: { id: string; name: string; role: Role };
  workspaces: Array<{ id: string; name: string; role: Role }>;
  role: Role;
};

/**
 * The user is re-read from the database on every request (not trusted from the JWT),
 * so disabling a user or removing them from a workspace takes effect immediately.
 */
export const getWorkspaceContext = cache(async (): Promise<WorkspaceContext | null> => {
  const session = await getServerSession(authOptions);
  const uid = session?.user?.id;
  if (!uid) return null;
  const user = await getActiveUser(uid);
  if (!user) return null;
  const workspaces = await listWorkspacesForUser(user.id);
  const wanted = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const workspace = workspaces.find((w) => w.id === wanted) ?? workspaces[0];
  if (!workspace) return null;
  return { user, workspace, workspaces, role: workspace.role };
});

/** For server components: the context, or a redirect to sign-in. */
export async function requireContext(): Promise<WorkspaceContext> {
  const ctx = await getWorkspaceContext();
  if (!ctx) redirect("/sign-in");
  return ctx;
}
