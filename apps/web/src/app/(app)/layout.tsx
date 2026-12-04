import { can } from "@posthub/core";
import { countAccountsByStatus, countPendingApprovals, countPostsByTab } from "@posthub/db";
import { Sidebar } from "@/components/shell/sidebar";
import { requireContext } from "@/server/session";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireContext();
  const [counts, posts, approvals] = await Promise.all([
    countAccountsByStatus(ctx.workspace.id),
    countPostsByTab(ctx.workspace.id),
    can(ctx.role, "post:approve") ? countPendingApprovals(ctx.workspace.id) : 0,
  ]);
  const attention = counts.expired + counts.error + counts.expiring;

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[16rem_1fr]">
      <Sidebar user={ctx.user} workspace={ctx.workspace} workspaces={ctx.workspaces} attentionCount={attention} postAttentionCount={posts.attention} approvalCount={approvals} />
      <main className="min-w-0">{children}</main>
    </div>
  );
}
