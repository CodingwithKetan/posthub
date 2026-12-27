/**
 * Worker process. Nothing slow or platform-facing runs in the web process; it all happens here:
 *   - media queue: video probing, metadata stripping, per-platform copies
 *   - publish queue: one PublishJob at a time per account
 *   - dispatcher (every 5 s): due jobs in the database → publish queue (the outbox)
 *   - sweepers: work the queue lost, sends a worker died in the middle of
 *   - health check (hourly): accounts not verified in the last day
 *   - analytics: post numbers when due (every 5 min), follower counts once a day (hourly runs)
 */
import { randomUUID } from "node:crypto";
import { whatsappWebhookRoute } from "./whatsapp-webhook";
import { openAsBlob } from "node:fs";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { connectDb, disconnectDb, findStuckMedia, peekQueuedJob, sweepStuckJobs, touchMedia, accountsForHealthCheck } from "@posthub/db";
import { PLATFORMS } from "@posthub/core";
import { getEnv } from "@posthub/env";
import { logger, withLogContext } from "@posthub/log";
import {
  MEDIA_JOB_ATTEMPTS,
  MEDIA_QUEUE,
  buildVariant,
  enqueueMedia,
  getMediaQueue,
  getStorage,
  mediaToolsAvailable,
  publicMediaTarget,
  signedMediaUrl,
  startPublicMediaServer,
  processAsset,
  redisConnection,
  type MediaJob,
} from "@posthub/media";
import {
  PUBLISH_QUEUE,
  adapterContext,
  canPublishTo,
  checkAccountHealth,
  dispatchDue,
  enqueuePublish,
  getPublishQueue,
  MEMBERS_QUEUE,
  getMembersQueue,
  membersReaderFromEnv,
  runMembersRead,
  type MembersQueueJob,
  processPublishJob,
  redisThrottle,
  type PublishQueueJob,
  backfillStats,
  readDueStats,
  readFollowers,
  telegramPostsReaderFromEnv,
} from "@posthub/publishing";

const log = logger.child({ component: "worker" });

/** Run fn on an interval, one run at a time, each with its own correlation id. */
function every(ms: number, name: string, fn: () => Promise<void>, firstAfterMs = 0): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void withLogContext({ correlationId: randomUUID(), task: name }, async () => {
      try {
        await fn();
      } catch (err) {
        log.error({ err, task: name }, "periodic task failed");
      } finally {
        running = false;
      }
    });
  };
  const first = setTimeout(tick, firstAfterMs);
  const t = setInterval(tick, ms);
  return () => {
    clearTimeout(first);
    clearInterval(t);
  };
}

async function main() {
  const env = getEnv();
  await connectDb(env.MONGODB_URI);

  // BullMQ requires maxRetriesPerRequest: null on its connections.
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });
  await redis.connect();
  const policy = (await redis.config("GET", "maxmemory-policy")) as string[];
  if (policy[1] !== "noeviction") {
    log.warn({ policy: policy[1] }, "redis maxmemory-policy should be noeviction or queued jobs can be evicted");
  }
  if (!(await mediaToolsAvailable())) log.warn("ffmpeg/ffprobe not found: video uploads will fail until they are installed (they are in the Docker image)");

  // ---------- media ----------
  const media = new Worker<MediaJob>(
    MEDIA_QUEUE,
    (job: Job<MediaJob>) =>
      // One correlation id per job attempt, on every log line the job writes.
      withLogContext({ correlationId: `${job.id}:${job.attemptsMade + 1}`, job: job.name }, async () => {
        const final = job.attemptsMade + 1 >= (job.opts.attempts ?? MEDIA_JOB_ATTEMPTS);
        const d = job.data;
        if (d.kind === "process") await processAsset(d.assetId, final);
        else await buildVariant(d.assetId, d.variant, final);
      }),
    { connection: redisConnection(), concurrency: env.MEDIA_CONCURRENCY, lockDuration: 120_000 },
  );
  media.on("failed", (job, err) => log.warn({ jobId: job?.id, attempt: job?.attemptsMade, err: err.message }, "media job failed"));

  // Signed media links only, for a tunnel to point at (see docker compose --profile tunnel).
  // The WhatsApp webhook (delivery receipts, STOP replies) lives on the same server, so the same tunnel reaches it.
  const publicMedia = env.PUBLIC_MEDIA_PORT ? startPublicMediaServer(env.PUBLIC_MEDIA_PORT, [whatsappWebhookRoute()]) : null;

  // ---------- publishing ----------
  const storage = getStorage();
  const deps = {
    ctx: adapterContext({
      readMedia: (key) => storage.get(key),
      // File-backed, so a big video upload isn't read into memory first.
      openMedia: async (key, type) => openAsBlob(await storage.localPath(key), { type }),
      // Instagram fetches by URL. Links live 2 hours: long enough for a video to be processed.
      publicMediaUrl: async (assetId, variant) => {
        const t = await publicMediaTarget();
        return t.reachable ? signedMediaUrl(assetId, variant, 2 * 3600, Date.now(), t.base).url : null;
      },
    }),
    throttle: redisThrottle(redis),
    requestMedia: async (_ws: string, wanted: Array<{ assetId: string; variant: string }>) => enqueueMedia(wanted.map((w) => ({ kind: "variant" as const, ...w }))),
  };
  const publish = new Worker<PublishQueueJob>(
    PUBLISH_QUEUE,
    (job: Job<PublishQueueJob>) =>
      withLogContext({ correlationId: `${job.id}`, publishJobId: job.data.publishJobId }, async () => {
        const peek = await peekQueuedJob(job.data.publishJobId);
        const result = await processPublishJob(job.data.publishJobId, `${job.id}`, peek, deps);
        if (result === "deferred") {
          // Its account is busy: the dispatcher hands it out again in a few seconds.
          log.debug({ publishJobId: job.data.publishJobId }, "account busy; deferred");
        }
      }),
    // A publish holds its BullMQ lock while uploading; uploads can take minutes.
    { connection: redisConnection(), concurrency: env.PUBLISH_CONCURRENCY, lockDuration: 300_000 },
  );
  publish.on("failed", (job, err) => log.error({ jobId: job?.id, err: err.message }, "publish job crashed"));

  // Member lists of the workspace's own Telegram groups (read through each group's admin bot).
  const membersReader = membersReaderFromEnv();
  const members = new Worker<MembersQueueJob>(
    MEMBERS_QUEUE,
    (job: Job<MembersQueueJob>) =>
      withLogContext({ correlationId: `${job.id}`, accountId: job.data.accountId }, async () => {
        await runMembersRead(job.data, { reader: membersReader, apiBase: env.TELEGRAM_API_BASE, fetch: globalThis.fetch });
      }),
    // One group at a time: Telegram limits how fast one bot may page through members.
    { connection: redisConnection(), concurrency: 1, lockDuration: 15 * 60_000 },
  );
  members.on("failed", (job, err) => log.error({ jobId: job?.id, err: err.message }, "members job crashed"));

  // The outbox: the database says what is due; this hands it to the queue.
  const stopDispatch = every(5_000, "dispatch", async () => {
    const n = await dispatchDue();
    if (n) log.info({ count: n }, "dispatched publish jobs");
  });

  // Queued but never started (Redis lost it) → queue again. Started over 20 min ago and never
  // finished (the worker died mid-send) → a person checks, because it may have been posted.
  const stopPublishSweep = every(60_000, "publish-sweep", async () => {
    const now = new Date();
    // 20 min: longer than the slowest single send (a 1 GB Facebook video upload, 15 min).
    const r = await sweepStuckJobs(new Date(now.getTime() - 2 * 60_000), new Date(now.getTime() - 20 * 60_000), now);
    if (r.requeue.length) {
      await enqueuePublish(r.requeue);
      log.warn({ count: r.requeue.length }, "re-queued publish jobs the queue lost");
    }
    if (r.lost) log.warn({ count: r.lost }, "publish jobs interrupted mid-send; marked for a person to check");
  });

  // Media the queue lost: anything queued or started more than 10 minutes ago that hasn't moved.
  const stopMediaSweep = every(5 * 60_000, "media-sweep", async () => {
    const stuck = await findStuckMedia(new Date(Date.now() - 10 * 60_000));
    const jobs: MediaJob[] = [...stuck.assets.map((assetId) => ({ kind: "process" as const, assetId })), ...stuck.variants.map((v) => ({ kind: "variant" as const, ...v }))];
    if (!jobs.length) return;
    await enqueueMedia(jobs);
    for (const id of new Set(jobs.map((j) => j.assetId))) await touchMedia(id);
    log.info({ count: jobs.length }, "re-queued stuck media work");
  });

  // Daily account health check, spread over hourly runs. A Redis lock keeps several worker
  // processes from checking the same accounts at once.
  const stopHealth = every(
    60 * 60_000,
    "health-check",
    async () => {
      const lock = await redis.set("health-check:lock", "1", "EX", 55 * 60, "NX");
      if (lock !== "OK") return;
      const due = await accountsForHealthCheck(PLATFORMS.filter(canPublishTo), new Date(Date.now() - 23 * 60 * 60_000), 200);
      let broken = 0;
      for (const a of due) {
        const r = await checkAccountHealth(a.workspaceId, a.id, deps.ctx).catch((err: unknown) => {
          log.warn({ accountId: a.id, err }, "health check failed");
          return null;
        });
        if (r?.ok === false) broken++;
      }
      if (due.length) log.info({ checked: due.length, broken }, "account health check");
    },
    60_000,
  );

  // ---------- analytics ----------
  // Post numbers, read back on a schedule after each post goes out. Checked every minute (one
  // indexed query when nothing is due) so "Refresh" answers quickly. The lock keeps two workers
  // from reading at once; each read is also leased in the database for 30 minutes.
  const statsDeps = { ctx: deps.ctx, telegram: telegramPostsReaderFromEnv() };
  const stopStats = every(
    60_000,
    "stats",
    async () => {
      const lock = await redis.set("stats:lock", "1", "EX", 4 * 60, "NX");
      if (lock !== "OK") return;
      try {
        const r = await readDueStats(statsDeps);
        if (r.posts) log.info(r, "post numbers read");
      } finally {
        await redis.del("stats:lock");
      }
    },
    30_000,
  );
  // Once a day per account (the workspace's day), checked hourly. Posts from before Analytics
  // existed get their stats records at the same time.
  const stopFollowers = every(
    60 * 60_000,
    "followers",
    async () => {
      const lock = await redis.set("followers:lock", "1", "EX", 55 * 60, "NX");
      if (lock !== "OK") return;
      const added = await backfillStats();
      if (added) log.info({ count: added }, "stats records added for earlier posts");
      const n = await readFollowers(statsDeps);
      if (n) log.info({ count: n }, "follower counts saved");
    },
    45_000,
  );

  log.info({ mediaConcurrency: env.MEDIA_CONCURRENCY, publishConcurrency: env.PUBLISH_CONCURRENCY, telegramViews: statsDeps.telegram?.kind ?? "off" }, "worker ready");

  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down");
    for (const stop of [stopDispatch, stopPublishSweep, stopMediaSweep, stopHealth, stopStats, stopFollowers]) stop();
    // Let a publish in flight finish: stopping mid-request is what makes posts ambiguous.
    await publish.close().catch(() => undefined);
    await members.close().catch(() => undefined);
    await getMembersQueue().close().catch(() => undefined);
    publicMedia?.close();
    await media.close().catch(() => undefined);
    await getPublishQueue().close().catch(() => undefined);
    await getMediaQueue().close().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    await disconnectDb().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.fatal({ err }, "worker failed to start");
  process.exit(1);
});
