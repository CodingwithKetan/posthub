import "server-only";
import { allowedUrlsFrom, checkText } from "@posthub/ai";
import { can, conflict, fieldSpec, invalid, requiredVariants, zonedTimeToUtc, type PublishInput, type RescheduleInput, type Role } from "@posthub/core";
import {
  countAccountJobsBetween,
  createPost,
  getAiSettings,
  getBrandVoice,
  getDraft,
  getPostIdByRequestId,
  getWorkspace,
  listAccounts,
  requestVariants,
  type DraftDTO,
  audienceFor,
  getAccountsMeta,
  getMovableJobs,
  moveJobs,
} from "@posthub/db";
import { logger } from "@posthub/log";
import { getEnv } from "@posthub/env";
import { enqueueMedia, publicMediaTarget } from "@posthub/media";
import { dispatchDue, googleConfigFromEnv, linkedinConfigured, planPublish, publishAssetsFor, youtubeConfigured, youtubeQuotaMeter, type Plan } from "@posthub/publishing";

/** Who a post's WhatsApp lists reach, when a WhatsApp number is picked. */
async function whatsappAudienceFor(workspaceId: string, pkg: Record<string, unknown>, picked: boolean) {
  if (!picked) return undefined;
  const ids = ((pkg.platformOverrides as { whatsapp?: { listIds?: string[] } } | undefined)?.whatsapp?.listIds ?? []).filter((x) => typeof x === "string");
  if (!ids.length) return undefined; // the checks already say "pick a list"
  const a = await audienceFor(workspaceId, ids);
  return { reachable: a.reachable, total: a.total, optedOut: a.optedOut, missing: a.missing.length };
}

/** Today's YouTube quota use and the project's limits. */
export async function youtubeQuotaNow() {
  const g = googleConfigFromEnv();
  const used = await youtubeQuotaMeter.today();
  return { units: used.units, uploads: used.uploads, dailyUnits: g.dailyUnits, dailyUploads: g.dailyUploads };
}

type Provenance = Record<string, { source?: string }>;

/** Every text value in the package a reader can see, with its pointer. */
function textLeaves(value: unknown, pointer: string, out: Array<[string, string]>) {
  if (typeof value === "string") out.push([pointer, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => textLeaves(v, v && typeof v === "object" ? `${pointer}/${i}` : pointer, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (pointer === "" && ["core", "provenance", "schemaVersion", "disclosure"].includes(k)) continue;
      if (/^\/media\/\d+$/.test(pointer) && !["altText", "caption", "title", "description"].includes(k)) continue;
      textLeaves(v, `${pointer}/${k}`, out);
    }
  }
}

/**
 * The composer's blocking checks, on the server: links nobody gave (in AI-written text) and
 * banned phrases (anywhere). The browser shows the same; this stops a request that skips it.
 */
export async function guardrailBlockers(workspaceId: string, draft: DraftDTO): Promise<string[]> {
  const pkg = draft.package;
  const core = (pkg.core ?? {}) as { topic?: string; canonicalUrl?: string; brandVoiceId?: string; audience?: string };
  const [ai, voice] = await Promise.all([getAiSettings(workspaceId), core.brandVoiceId ? getBrandVoice(workspaceId, core.brandVoiceId).catch(() => null) : null]);
  const ctx = {
    allowedUrls: allowedUrlsFrom({ canonicalUrl: core.canonicalUrl ?? null, notes: draft.brief.notes, topic: core.topic ?? "" }),
    bannedClaims: ai.bannedClaims,
    dontWords: voice?.dontWords ?? [],
    sourceText: [core.topic, draft.brief.notes, core.audience, draft.brief.keywords.join(" "), core.canonicalUrl].filter(Boolean).join("\n"),
  };
  const prov = (pkg.provenance ?? {}) as Provenance;
  const leaves: Array<[string, string]> = [];
  textLeaves(pkg, "", leaves);
  // Media items are addressed by id in pointers, not index.
  const media = (pkg.media ?? []) as Array<{ id?: string }>;
  const out = new Set<string>();
  for (const [rawPtr, text] of leaves) {
    const ptr = rawPtr.replace(/^\/media\/(\d+)/, (_, i: string) => `/media/${media[Number(i)]?.id ?? i}`);
    // The closest provenance entry decides: platform settings are set as whole objects (a WhatsApp
    // template), so a leaf inside one takes its parent's; an AI-written leaf keeps its own.
    const manual = ancestors(ptr).map((a) => prov[a]).find(Boolean)?.source === "manual";
    for (const f of checkText(ptr, text, ctx)) {
      if (f.severity !== "block" || (manual && f.code !== "banned_claim")) continue;
      const label = fieldSpec(ptr.replace(/\/\d+$/, ""), {})?.label ?? (ptr.startsWith("/media/") ? "Image text" : "A field");
      out.add(`${label}: ${f.message}`);
    }
  }
  return [...out];
}

/** "/a/b/c" → ["/a/b/c", "/a/b", "/a"]. */
const ancestors = (ptr: string) => ptr.split("/").slice(1).map((_, i, parts) => "/" + parts.slice(0, parts.length - i).join("/"));

export type PlanJSON = Omit<Plan, "scheduledAt" | "items"> & {
  scheduledAt: string | null;
  items: Array<Omit<Plan["items"][number], "runAt" | "publishAt"> & { runAt: string; publishAt: string | null }>;
};
const toJSON = (p: Plan): PlanJSON => ({
  ...p,
  scheduledAt: p.scheduledAt?.toISOString() ?? null,
  items: p.items.map((i) => ({ ...i, runAt: i.runAt.toISOString(), publishAt: i.publishAt?.toISOString() ?? null })),
});

/**
 * Plan (dry run) or publish a draft. Publishing re-plans on the server; nothing the browser
 * computed is trusted. The same requestId always returns the same post.
 */
export async function planOrPublish(ctx: { workspaceId: string; userId: string; role: Role }, input: PublishInput) {
  if (!input.dryRun) {
    const existing = await getPostIdByRequestId(ctx.workspaceId, input.requestId);
    if (existing) return { plan: null, post: { id: existing }, needsApproval: false, created: false };
  }
  const draft = await getDraft(ctx.workspaceId, input.draftId);
  if (draft.postId) throw conflict("This draft has already been scheduled");
  const [workspace, accounts, extra, assets] = await Promise.all([
    getWorkspace(ctx.workspaceId),
    listAccounts(ctx.workspaceId),
    guardrailBlockers(ctx.workspaceId, draft),
    publishAssetsFor(ctx.workspaceId, draft.package),
  ]);
  const plan = await planPublish({
    pkg: draft.package,
    draftPlatforms: draft.platforms,
    draftIssueCount: draft.issueCount,
    accountIds: input.accountIds,
    accounts: accounts.filter((a) => input.accountIds.includes(a.id)),
    when: input.when,
    spread: input.spread,
    workspace: {
      timezone: workspace.settings.timezone,
      jitterMinutes: workspace.settings.jitterMinutes,
      altTextPolicy: workspace.settings.altTextPolicy,
      requireAiReview: workspace.settings.requireAiReview,
      utm: workspace.settings.utm,
    },
    assets,
    countJobs: countAccountJobsBetween,
    extraBlockers: extra,
    publicMedia: input.accountIds.length && accounts.some((a) => a.platform === "instagram" && input.accountIds.includes(a.id)) ? (await publicMediaTarget()).reachable : undefined,
    unconfigured: [
      ...(metaConfigured() ? [] : (["facebook", "instagram"] as const)),
      ...(youtubeConfigured() ? [] : (["youtube"] as const)),
      ...(linkedinConfigured() ? [] : (["linkedin"] as const)),
    ],
    youtubeQuota: accounts.some((a) => a.platform === "youtube" && input.accountIds.includes(a.id)) ? await youtubeQuotaNow() : undefined,
    accountMeta: await getAccountsMeta(ctx.workspaceId, input.accountIds),
    whatsappAudience: await whatsappAudienceFor(ctx.workspaceId, draft.package, accounts.some((a) => a.platform === "whatsapp" && input.accountIds.includes(a.id))),
  });
  const requireApproval = workspace.settings.requireApproval;
  const canApprove = can(ctx.role, "post:approve");
  const needsApproval = requireApproval && !canApprove;
  if (input.dryRun) return { plan: toJSON(plan), post: null, needsApproval, created: false };
  if (!plan.ok) throw invalid("This post can’t go out yet. See what needs fixing.", { plan: toJSON(plan) });

  // Ask for the platform copies of the media now, so they're ready by the time it goes out.
  const platforms = [...new Set(plan.items.map((i) => i.platform))];
  try {
    const added = await requestVariants(ctx.workspaceId, requiredVariants(draft.package, platforms));
    await enqueueMedia(added.map((a) => ({ kind: "variant" as const, ...a })));
  } catch (err) {
    logger.warn({ err }, "couldn't request media variants for a post");
  }

  const pkg = draft.package;
  const { post, created } = await createPost({
    workspaceId: ctx.workspaceId,
    actorId: ctx.userId,
    draftId: draft.id,
    requestId: input.requestId,
    title: draft.title || ((pkg.core as { topic?: string } | undefined)?.topic ?? ""),
    package: pkg,
    platforms,
    scheduledAt: plan.scheduledAt,
    timezone: input.when.kind === "at" ? input.when.timezone : workspace.settings.timezone,
    spread: input.spread,
    needsApproval,
    approvedBy: requireApproval && canApprove ? ctx.userId : null,
    jobs: plan.items.map((i) => ({ accountId: i.accountId, platform: i.platform, runAt: i.runAt, offsetMs: i.offsetMs, publishAt: i.publishAt, language: i.language, notes: i.notes })),
  });
  if (created && !needsApproval) await kick(post.id);
  return { plan: toJSON(plan), post, needsApproval, created };
}

/**
 * Move a scheduled post to a new time (the calendar). The whole post moves: every account that
 * hasn't gone out yet keeps its spread offset from the first. The new time is checked like a new
 * schedule (not in the past, daily limits, posting hours, platform rules); the content isn't
 * re-reviewed, since it didn't change. Accounts already sent stay where they are.
 */
export async function reschedulePost(ctx: { workspaceId: string; userId: string }, postId: string, input: RescheduleInput) {
  const { post, jobs } = await getMovableJobs(ctx.workspaceId, postId);
  if (!jobs.length) throw conflict("Nothing in this post can move: it has gone out, started, or was canceled");
  const [workspace, accounts, assets] = await Promise.all([getWorkspace(ctx.workspaceId), listAccounts(ctx.workspaceId), publishAssetsFor(ctx.workspaceId, post.package)]);
  const accountIds = jobs.map((j) => j.accountId);
  // Offsets are relative to the earliest movable job, so the first one lands where it was dropped.
  const first = Math.min(...jobs.map((j) => j.offsetMs));
  const plan = await planPublish({
    pkg: post.package,
    draftPlatforms: post.platforms,
    draftIssueCount: 0,
    accountIds,
    accounts: accounts.filter((a) => accountIds.includes(a.id)),
    when: { kind: "at", date: input.date, time: input.time, timezone: input.timezone },
    spread: post.spread,
    fixedOffsets: Object.fromEntries(jobs.map((j) => [j.accountId, j.offsetMs - first])),
    workspace: {
      timezone: workspace.settings.timezone,
      jitterMinutes: workspace.settings.jitterMinutes,
      altTextPolicy: workspace.settings.altTextPolicy,
      requireAiReview: false,
      utm: workspace.settings.utm,
    },
    assets,
    countJobs: (accountId, start, end) => countAccountJobsBetween(accountId, start, end, postId),
    unconfigured: [
      ...(metaConfigured() ? [] : (["facebook", "instagram"] as const)),
      ...(youtubeConfigured() ? [] : (["youtube"] as const)),
      ...(linkedinConfigured() ? [] : (["linkedin"] as const)),
    ],
    accountMeta: await getAccountsMeta(ctx.workspaceId, accountIds),
  });
  // A move must never land in the past, even within the planner's one-minute grace.
  // The planner's own wording offers "publish now", which a move can't do, so replace it.
  const PAST = "That time has already passed. Pick a later time.";
  const at = zonedTimeToUtc(input.date, input.time, input.timezone);
  plan.blockers = plan.blockers.filter((b) => !b.startsWith("That time has already passed"));
  if (at.getTime() <= Date.now()) plan.blockers.push(PAST);
  plan.ok = plan.ok && plan.blockers.length === 0;
  if (input.dryRun) return { plan: toJSON(plan), moved: false };
  if (!plan.ok) throw invalid("The post can’t move there. See what’s wrong.", { plan: toJSON(plan) });
  const jobByAccount = new Map(jobs.map((j) => [j.accountId, j.id]));
  await moveJobs(
    ctx.workspaceId,
    ctx.userId,
    postId,
    plan.scheduledAt!,
    input.timezone,
    plan.items.map((i) => ({ jobId: jobByAccount.get(i.accountId)!, runAt: i.runAt, publishAt: i.publishAt, notes: i.notes })),
  );
  return { plan: toJSON(plan), moved: true };
}

export function metaConfigured(): boolean {
  const env = getEnv();
  return !!env.META_APP_ID && !!env.META_APP_SECRET;
}

/** Hand anything due now to the queue at once, instead of waiting for the worker's next pass. */
export async function kick(postId: string): Promise<void> {
  try {
    await dispatchDue(new Date(), postId);
  } catch (err) {
    // The worker's dispatcher picks it up within seconds anyway.
    logger.warn({ err, postId }, "couldn't hand the post to the queue; the worker will");
  }
}
