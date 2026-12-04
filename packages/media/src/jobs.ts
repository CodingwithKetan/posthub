import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { getEnv } from "@posthub/env";

/**
 * The media queue only triggers work; the MediaAsset document says what state things are in.
 * Job ids are derived from what they do, so asking twice while a job is waiting is a no-op, and
 * finished jobs are removed so the same work can be asked for again later (e.g. "Try again").
 */
export const MEDIA_QUEUE = "media";

export type MediaJob = { kind: "process"; assetId: string } | { kind: "variant"; assetId: string; variant: string };

export const mediaJobId = (j: MediaJob) => (j.kind === "process" ? `process_${j.assetId}` : `variant_${j.assetId}_${j.variant.replace(/[^a-zA-Z0-9]/g, "_")}`);

export const MEDIA_JOB_ATTEMPTS = 3;

export function redisConnection(): Redis {
  // BullMQ requires maxRetriesPerRequest: null on its connections.
  return new Redis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
}

const g = globalThis as unknown as { __posthubMediaQueue?: Queue };
export function getMediaQueue(): Queue {
  g.__posthubMediaQueue ??= new Queue(MEDIA_QUEUE, {
    connection: redisConnection(),
    defaultJobOptions: {
      attempts: MEDIA_JOB_ATTEMPTS,
      backoff: { type: "exponential", delay: 15_000 },
      removeOnComplete: true,
      removeOnFail: true,
    },
  });
  return g.__posthubMediaQueue;
}

export async function enqueueMedia(jobs: MediaJob[]): Promise<void> {
  if (!jobs.length) return;
  await getMediaQueue().addBulk(jobs.map((j) => ({ name: j.kind, data: j, opts: { jobId: mediaJobId(j) } })));
}
