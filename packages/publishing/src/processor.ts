/**
 * Publish one job. The steps, each safe to repeat:
 *   1. per-account throttle (one post at a time per account, with a gap between posts)
 *   2. queued → publishing (counts the attempt; a canceled job stops here)
 *   3. check the frozen package again for this account (settings may have changed since)
 *   4. build the request (waits for media copies without using up an attempt)
 *   5. send, then record the classified outcome
 * Anything thrown after the request may have gone out is "ambiguous": a person checks.
 */
import { backoffMs, utmFor, type JobStatus } from "@posthub/core";
import {
  deferJob,
  finishJob,
  getWorkspace,
  loadJobContext,
  markAccountProblem,
  requestVariants,
  saveJobProgress,
  startJob,
  saveRefreshedTokens,
  unsealAccountTokens,
  type JobOutcome,
} from "@posthub/db";
import { logger } from "@posthub/log";
import { PublishError, type AdapterContext } from "./adapter";
import { publishAssetsFor } from "./assets";
import { getAdapter } from "./registry";
import { shortLinkerFor, type ShortLinker } from "./short-links";

/** Per-account mutual exclusion and spacing. Redis in production, a Map in tests. */
export interface Throttle {
  /** True if this account is free and its gap since the last post has passed. */
  acquire(accountId: string, holder: string): Promise<boolean>;
  /** Free the account and start its gap. */
  release(accountId: string, holder: string, gapMs: number): Promise<void>;
}

export type ProcessDeps = {
  ctx: AdapterContext;
  throttle: Throttle;
  /** Ask for missing platform copies of media (queues media work). */
  requestMedia: (workspaceId: string, wanted: Array<{ assetId: string; variant: string }>) => Promise<void>;
  now?: () => Date;
};

export type ProcessResult = JobStatus | "skipped" | "deferred";

const log = logger.child({ component: "publisher" });

export async function processPublishJob(publishJobId: string, holder: string, peek: { accountId: string; platform: string } | null, deps: ProcessDeps): Promise<ProcessResult> {
  const now = deps.now ?? (() => new Date());
  if (!peek) return "skipped";
  const adapter = getAdapter(peek.platform as never);
  const gap = adapter?.getLimits().minIntervalMs ?? 5_000;

  if (!(await deps.throttle.acquire(peek.accountId, holder))) {
    // Busy: come back shortly. Not an attempt, and no history line (it would flood it).
    await deferJob(publishJobId, new Date(now().getTime() + Math.max(2_000, Math.min(gap, 10_000))), "");
    return "deferred";
  }

  let sent = false;
  let attempted = false;
  try {
    const job = await startJob(publishJobId, now());
    if (!job) return "skipped";
    attempted = true;
    const started = Date.now();
    const done = (outcome: JobOutcome) => finishJob(publishJobId, outcome, (n) => backoffMs(n), now());
    const fail = (e: PublishError) => {
      if (e.accountProblem) void markAccountProblem(job.accountId, e.accountProblem);
      return done({ kind: "error", class: e.errorClass, code: e.code, message: e.message, ms: Date.now() - started, retryAfterMs: e.retryAfterMs, countsAsAttempt: e.countsAsAttempt });
    };

    try {
      if (!adapter) throw new PublishError("permanent", "no_adapter", `Publishing to ${job.platform} isn’t available yet.`);
      const { post, account } = await loadJobContext(job);
      if (!post) throw new PublishError("permanent", "post_missing", "The post was deleted.");
      if (!account) throw new PublishError("permanent", "account_missing", "The account was disconnected.");
      if (account.status === "expired") throw new PublishError("permanent", "account_expired", `Reconnect ${account.displayName} first: its access has expired.`);
      if (account.platformMeta?.sample === true) throw new PublishError("permanent", "sample_account", "Sample accounts from the development seed can’t publish.");

      const pkg = post.package;
      const assets = await publishAssetsFor(String(job.workspaceId), pkg);
      const ws = await getWorkspace(String(job.workspaceId));
      const acct = {
        id: String(account._id),
        platform: account.platform,
        externalId: account.externalId,
        displayName: account.displayName,
        handle: account.handle ?? null,
        defaultLanguage: account.defaultLanguage ?? null,
        defaultHashtags: account.defaultHashtags ?? [],
        defaultSignature: account.defaultSignature ?? "",
        platformMeta: account.platformMeta ?? {},
        // Today's UTM rules (like the signature): links are tagged as the workspace says now.
        utm: utmFor(ws.settings.utm, account.platform, account),
        shortLink: null as ((url: string) => string) | null,
      };
      const opts = { language: job.language, altPolicy: ws.settings.altTextPolicy, assets, publishAt: job.publishAt ?? null };

      // Links become PostHub short links (clicks are counted), with the same codes on every retry.
      let linker: ShortLinker | null;
      try {
        linker = await shortLinkerFor({
          base: deps.ctx.shortLinkBase,
          settings: ws.settings.shortLinks,
          timezone: ws.settings.timezone,
          job: { id: publishJobId, workspaceId: String(job.workspaceId), postId: String(job.postId) },
          account: acct,
          adapter: adapter as never,
          pkg,
          opts,
        });
      } catch (err) {
        log.warn({ publishJobId, err }, "short links failed");
        throw new PublishError("retryable", "short_links", "Couldn’t make the post’s short links. Nothing was sent; trying again shortly.");
      }
      if (linker) acct.shortLink = linker.fn;
      // LinkedIn reads a link's page for its card: it must see the page, not the redirect.
      const ctx = linker && deps.ctx.linkPreview ? { ...deps.ctx, linkPreview: (u: string) => deps.ctx.linkPreview!(linker.original(u)) } : deps.ctx;

      // The plan was checked when it was scheduled; check again with today's account settings.
      const errors = adapter.validate(pkg, acct, opts).filter((f) => f.severity === "error");
      if (errors.length) throw new PublishError("permanent", "content_invalid", `Not sent: ${errors.map((e) => e.message).join(" ")}`);

      let payload: unknown;
      try {
        payload = adapter.transform(pkg, acct, opts);
      } catch (err) {
        if (err instanceof PublishError && err.needsVariants?.length) {
          await requestVariants(String(job.workspaceId), err.needsVariants);
          await deps.requestMedia(String(job.workspaceId), err.needsVariants);
        }
        throw err;
      }

      let tokens = await unsealAccountTokens(String(job.workspaceId), String(job.accountId));
      // Platforms with short-lived access tokens (YouTube) renew them here, before anything is sent.
      const fresh = await adapter.refreshToken(acct, tokens, deps.ctx);
      if (fresh) {
        tokens = fresh.tokens as typeof tokens;
        await saveRefreshedTokens(String(job.workspaceId), String(job.accountId), tokens, fresh.expiresAt);
      }
      log.info({ publishJobId, idempotencyKey: job.idempotencyKey, platform: job.platform, attempt: job.attempts }, "publishing");
      sent = true;
      const state: Record<string, unknown> = { ...(job.progress ?? {}) };
      const progress = {
        state,
        save: async (patch: Record<string, unknown>) => {
          Object.assign(state, patch);
          await saveJobProgress(publishJobId, patch);
        },
        job: { id: publishJobId, postId: String(job.postId), workspaceId: String(job.workspaceId) },
      };
      const result = await adapter.publish(payload, acct, tokens, job.idempotencyKey, ctx, progress);
      const status = await done({ kind: "published", externalId: result.externalId, url: result.url, extra: result.extra, notes: result.notes, ms: Date.now() - started });
      log.info({ publishJobId, externalId: result.externalId, ms: Date.now() - started }, "published");
      return status;
    } catch (err) {
      if (err instanceof PublishError) {
        log.warn({ publishJobId, errorClass: err.errorClass, code: err.code, attempt: job.attempts }, "publish failed");
        return await fail(err);
      }
      log.error({ publishJobId, err }, "publish crashed");
      // Our own bug. Before the request: nothing went out, so it's safe to call it failed.
      // After it: it may have posted, so a person checks.
      return await fail(
        sent
          ? new PublishError("ambiguous", "internal_after_send", "Something failed on our side right after sending, so we can’t confirm the post. Check the account.")
          : new PublishError("permanent", "internal", "Something failed on our side before sending. Nothing was posted. Try again; if it keeps happening, check the worker logs."),
      );
    }
  } finally {
    await deps.throttle.release(peek.accountId, holder, attempted ? gap : 0);
  }
}
