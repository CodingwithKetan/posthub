import { SHORT_LINK_DEFAULTS, UTM_DEFAULTS, type AccountStatus, type AccountUtm, type PlatformId, type Role } from "@posthub/core";
import type { IAccount, IAccountGroup, IPostingWindow, IWorkspace } from "./models";

/**
 * DTOs are what leaves the data layer: plain JSON, string ids, ISO dates.
 * Built field by field (an allowlist), so a secret added to a model later
 * cannot reach the browser by accident.
 */

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type AccountDTO = {
  id: string;
  platform: PlatformId;
  displayName: string;
  externalId: string;
  handle: string | null;
  avatarUrl: string | null;
  labels: string[];
  status: AccountStatus;
  statusReason: string | null;
  scopes: string[];
  tokenExpiresAt: string | null;
  lastVerifiedAt: string | null;
  defaultLanguage: string | null;
  defaultTags: string[];
  defaultHashtags: string[];
  defaultSignature: string;
  timezone: string | null;
  postingWindows: IPostingWindow[];
  dailyCap: number | null;
  utm: AccountUtm | null;
  isSample: boolean;
  /** LinkedIn: a member's profile or a Company Page. Null on other platforms. */
  linkedinKind: "person" | "organization" | null;
  createdAt: string;
};

export function toAccountDTO(a: IAccount): AccountDTO {
  return {
    id: String(a._id),
    platform: a.platform,
    displayName: a.displayName,
    externalId: a.externalId,
    handle: a.handle ?? null,
    avatarUrl: a.avatarUrl ?? null,
    labels: [...(a.labels ?? [])],
    status: a.status,
    statusReason: a.statusReason ?? null,
    scopes: [...(a.scopes ?? [])],
    tokenExpiresAt: iso(a.tokenExpiresAt),
    lastVerifiedAt: iso(a.lastVerifiedAt),
    defaultLanguage: a.defaultLanguage ?? null,
    defaultTags: [...(a.defaultTags ?? [])],
    defaultHashtags: [...(a.defaultHashtags ?? [])],
    defaultSignature: a.defaultSignature ?? "",
    timezone: a.timezone ?? null,
    postingWindows: (a.postingWindows ?? []).map((w) => ({ days: [...w.days], start: w.start, end: w.end })),
    dailyCap: a.dailyCap ?? null,
    utm: a.utm ? { off: !!a.utm.off, source: a.utm.source ?? "", medium: a.utm.medium ?? "", content: a.utm.content ?? "" } : null,
    isSample: a.platformMeta?.sample === true,
    linkedinKind: a.platform === "linkedin" ? (a.platformMeta?.kind === "organization" ? "organization" : "person") : null,
    createdAt: a.createdAt.toISOString(),
  };
}

export type AccountGroupDTO = {
  id: string;
  name: string;
  description: string;
  accountIds: string[];
  updatedAt: string;
};

export function toGroupDTO(g: IAccountGroup): AccountGroupDTO {
  return {
    id: String(g._id),
    name: g.name,
    description: g.description ?? "",
    accountIds: (g.accountIds ?? []).map(String),
    updatedAt: g.updatedAt.toISOString(),
  };
}

export type WorkspaceDTO = {
  id: string;
  name: string;
  settings: IWorkspace["settings"];
};

export function toWorkspaceDTO(w: IWorkspace): WorkspaceDTO {
  const s = w.settings;
  return {
    id: String(w._id),
    name: w.name,
    settings: {
      timezone: s.timezone,
      requireApproval: s.requireApproval,
      requireAiReview: s.requireAiReview ?? true,
      utm: {
        ...UTM_DEFAULTS,
        ...(s.utm ?? {}),
        domains: [...(s.utm?.domains ?? [])],
        platforms: { ...UTM_DEFAULTS.platforms, ...(s.utm?.platforms ?? {}) },
      },
      shortLinks: { ...SHORT_LINK_DEFAULTS, ...(s.shortLinks ?? {}), platforms: { ...SHORT_LINK_DEFAULTS.platforms, ...(s.shortLinks?.platforms ?? {}) } },
      altTextPolicy: s.altTextPolicy,
      stripMediaMetadata: s.stripMediaMetadata ?? true,
      jitterMinutes: { min: s.jitterMinutes.min, max: s.jitterMinutes.max },
      ai: {
        tasks: { ...(s.ai?.tasks ?? {}) },
        moderation: s.ai?.moderation ?? true,
        bannedClaims: [...(s.ai?.bannedClaims ?? [])],
      },
    },
  };
}

export type MemberDTO = { userId: string; name: string; email: string; role: Role; joinedAt: string };
export type UserDTO = { id: string; name: string; email: string };
