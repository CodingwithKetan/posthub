/** Plain-English names for audit actions. Unknown ones fall back to "Thing: verb". */
const LABELS: Record<string, string> = {
  "workspace.create": "Created the workspace",
  "workspace.update": "Changed workspace settings",
  "member.add": "Added a member",
  "member.remove": "Removed a member",
  "member.role_change": "Changed a member’s role",
  "account.connect": "Connected an account",
  "account.reconnect": "Reconnected an account",
  "account.update": "Changed account settings",
  "account.disconnect": "Disconnected an account",
  "group.create": "Created a group",
  "group.update": "Changed a group",
  "group.delete": "Deleted a group",
  "ai_connection.create": "Added an AI connection",
  "ai_connection.update": "Changed an AI connection",
  "ai_connection.delete": "Removed an AI connection",
  "ai_settings.update": "Changed AI settings",
  "brand_voice.create": "Created a brand voice",
  "brand_voice.update": "Changed a brand voice",
  "brand_voice.delete": "Deleted a brand voice",
  "prompt_template.save": "Saved a prompt template",
  "draft.delete": "Deleted a draft",
  "post.schedule": "Scheduled a post",
  "post.submit": "Submitted a post for approval",
  "post.approve": "Approved a post",
  "post.send_back": "Sent a post back",
  "post.unschedule": "Took a post back to drafts",
  "post.reschedule": "Moved a post",
  "post.cancel": "Canceled a post",
  "post.comment": "Commented on a post",
  "post.retry_failed": "Retried failed accounts",
  "post.retry_with_edits": "Retried with edits",
  "job.cancel": "Canceled one account of a post",
  "job.retry": "Retried one account of a post",
  "job.resolve_posted": "Marked as posted",
  "job.resolve_not_posted": "Marked as not posted",
  "job.complete": "Posted by hand",
  "contact.create": "Added a contact",
  "contact.update": "Changed a contact",
  "contact.delete": "Deleted a contact",
  "contact.import": "Imported contacts",
  "contact.opt_in": "Opted a contact in",
  "contact.opt_out": "Opted a contact out",
  "contact_list.create": "Created a contact list",
  "contact_list.update": "Changed a contact list",
  "contact_list.delete": "Deleted a contact list",
};

export function auditLabel(action: string): string {
  if (LABELS[action]) return LABELS[action];
  const [thing = action, verb = ""] = action.split(".");
  return `${thing.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}${verb ? `: ${verb.replace(/_/g, " ")}` : ""}`;
}

/** The areas the filter offers (action prefixes). */
export const AUDIT_AREAS: Array<[string, string]> = [
  ["post.", "Posts"],
  ["job.", "Single accounts of a post"],
  ["account.", "Accounts"],
  ["group.", "Groups"],
  ["member.", "Members"],
  ["workspace.", "Workspace"],
  ["ai_", "AI"],
  ["contact", "Contacts"],
];

/** Where an entry's target lives in the app, when it has a page. */
export function auditHref(targetType: string, targetId: string | null, meta: Record<string, unknown>): string | null {
  if (!targetId) return null;
  if (targetType === "post") return `/posts/${targetId}`;
  if (targetType === "account") return `/accounts/${targetId}`;
  if (targetType === "publish_job" && typeof meta.postId === "string") return `/posts/${meta.postId}`;
  if (targetType === "draft") return `/compose/${targetId}`;
  return null;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** meta as short "key: value" pairs (ids and field names; never secrets, which are never stored). Times in the workspace's zone. */
export function auditDetails(meta: Record<string, unknown>, timeZone = "UTC"): string {
  const show = (v: unknown): string => {
    if (typeof v === "string" && ISO.test(v)) return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(v));
    if (Array.isArray(v)) return v.map(show).join(", ");
    if (v && typeof v === "object") return JSON.stringify(v);
    return String(v);
  };
  return Object.entries(meta)
    .filter(([k, v]) => v !== null && v !== undefined && v !== "" && k !== "postId")
    .map(([k, v]) => `${k}: ${show(v)}`)
    .join(" · ");
}
