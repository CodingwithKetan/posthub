export const ROLES = ["owner", "editor", "approver"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "workspace:manage", // rename, timezone, approval policy
  "member:manage", // add/remove people, change roles
  "account:read",
  "account:manage", // connect, disconnect, edit defaults
  "group:manage", // account groups
  "post:write", // create/edit drafts and packages
  "post:publish", // schedule/publish (still subject to approval policy)
  "post:approve",
  "ai:use",
  "contact:manage", // WhatsApp contacts and lists: phone numbers, opt-ins
  "audience:read", // member lists of the workspace's own Telegram groups (names, @usernames)
  "analytics:read", // post results, followers, link clicks and reports
  "settings:ai", // AI connections and prompt templates
  "audit:read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(PERMISSIONS),
  editor: new Set<Permission>(["account:read", "group:manage", "post:write", "post:publish", "ai:use", "contact:manage", "analytics:read"]),
  approver: new Set<Permission>(["account:read", "post:write", "post:approve", "ai:use", "analytics:read"]),
};

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role].has(permission);
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Everything, including accounts, people, AI keys and the audit log.",
  editor: "Writes and schedules posts and manages account groups.",
  approver: "Reviews posts and approves them for publishing.",
};
