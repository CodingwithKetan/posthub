import { z } from "zod";

/**
 * Member lists of the workspace's own Telegram groups, read through the connected bot (which must
 * be an admin there). Only what Telegram gives an admin bot: a phone number appears only when the
 * member's own privacy settings show it.
 */
export const MEMBER_ROLES = ["creator", "admin", "member", "restricted"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MembersQuery = z.object({
  q: z.string().trim().max(100).optional().default(""),
  role: z.enum(MEMBER_ROLES).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
});
export type MembersQuery = z.infer<typeof MembersQuery>;

export const MEMBERS_PAGE_SIZE = 50;

/** Where the last read of a group's members stands (kept on the account, no personal data). */
export type MembersReadState = {
  status: "reading" | "done" | "failed";
  /** The read in progress (while reading). */
  runId: string;
  /** The read whose list is shown: the last one that finished. */
  currentRunId: string | null;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** Members stored by the last finished read. */
  count: number;
  /** Members Telegram says the group has (can be more than it lists). */
  total: number | null;
  error: string | null;
  /** When Telegram asked to wait (FLOOD_WAIT), the earliest time to try again. */
  retryAfter: string | null;
};

/** Group chats can have member lists; channels have subscribers, which aren't covered. */
export const isTelegramGroup = (chatType: unknown) => chatType === "group" || chatType === "supergroup";
