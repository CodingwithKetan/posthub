import type { AccountStatus, ErrorClass, JobStatus, PlatformId, PostStatus } from "@posthub/core";
import type { IAccount, IPost, IPublishJob, JobEvent } from "./models";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type PostSummaryDTO = {
  id: string;
  title: string;
  status: PostStatus;
  platforms: PlatformId[];
  scheduledAt: string | null;
  timezone: string;
  nextRunAt: string | null;
  counts: Partial<Record<JobStatus, number>>;
  approval: { required: boolean; approvedAt: string | null };
  retryOf: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PostDTO = PostSummaryDTO & {
  draftId: string | null;
  spread: boolean;
  package: Record<string, unknown>;
};

export type PublishJobDTO = {
  id: string;
  postId: string;
  accountId: string;
  account: { displayName: string; handle: string | null; status: AccountStatus; timezone: string | null } | null;
  platform: PlatformId;
  status: JobStatus;
  runAt: string;
  /** How far after the first account this one was planned (the spread). */
  offsetMs: number;
  /** When the platform makes it public, if the platform does the scheduling (YouTube). */
  publishAt: string | null;
  language: string;
  attempts: number;
  maxAttempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: { class: ErrorClass; code: string; message: string; at: string } | null;
  result: { externalId: string; url: string | null } | null;
  notes: string[];
  history: Array<{ at: string; attempt: number; event: JobEvent; message: string; ms: number | null }>;
  supersededBy: string | null;
};

export function toPostSummaryDTO(p: IPost): PostSummaryDTO {
  return {
    id: String(p._id),
    title: p.title,
    status: p.status,
    platforms: [...(p.platforms ?? [])],
    scheduledAt: iso(p.scheduledAt),
    timezone: p.timezone,
    nextRunAt: iso(p.nextRunAt),
    counts: { ...(p.counts ?? {}) },
    approval: { required: p.approval?.required ?? false, approvedAt: iso(p.approval?.approvedAt) },
    retryOf: p.retryOf ? String(p.retryOf) : null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

export function toPostDTO(p: IPost): PostDTO {
  return { ...toPostSummaryDTO(p), draftId: p.draftId ? String(p.draftId) : null, spread: p.spread, package: p.package };
}

export function toJobDTO(j: IPublishJob, account?: Pick<IAccount, "displayName" | "handle" | "status" | "timezone"> | null): PublishJobDTO {
  return {
    id: String(j._id),
    postId: String(j.postId),
    accountId: String(j.accountId),
    account: account ? { displayName: account.displayName, handle: account.handle ?? null, status: account.status, timezone: account.timezone ?? null } : null,
    platform: j.platform,
    status: j.status,
    runAt: j.runAt.toISOString(),
    offsetMs: j.offsetMs ?? 0,
    publishAt: iso(j.publishAt ?? null),
    language: j.language,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    startedAt: iso(j.startedAt),
    finishedAt: iso(j.finishedAt),
    lastError: j.lastError ? { class: j.lastError.class, code: j.lastError.code, message: j.lastError.message, at: j.lastError.at.toISOString() } : null,
    // Only what a person needs: the platform's id and link. Raw API responses stay server-side.
    result: j.result ? { externalId: j.result.externalId, url: j.result.url ?? null } : null,
    notes: [...(j.notes ?? [])],
    history: (j.history ?? []).map((h) => ({ at: h.at.toISOString(), attempt: h.attempt, event: h.event, message: h.message, ms: h.ms ?? null })),
    supersededBy: j.supersededBy ? String(j.supersededBy) : null,
  };
}
