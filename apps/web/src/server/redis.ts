import "server-only";
import { Redis } from "ioredis";

const g = globalThis as typeof globalThis & { __posthubRedis?: Redis };

export function getRedis(): Redis {
  g.__posthubRedis ??= new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: false,
  });
  return g.__posthubRedis;
}
