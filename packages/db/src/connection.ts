import mongoose from "mongoose";
import { logger } from "@posthub/log";

mongoose.set("strictQuery", true);

// Cached on globalThis so Next.js dev hot reloads reuse one pool instead of opening a new one per edit.
const g = globalThis as typeof globalThis & { __posthubMongo?: Promise<typeof mongoose> };

export function connectDb(uri = process.env.MONGODB_URI): Promise<typeof mongoose> {
  if (g.__posthubMongo) return g.__posthubMongo;
  if (!uri) return Promise.reject(new Error("MONGODB_URI is not set"));
  g.__posthubMongo = mongoose
    .connect(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 5_000 })
    .then((m) => {
      logger.info({ db: m.connection.name }, "mongo connected");
      return m;
    })
    .catch((err) => {
      g.__posthubMongo = undefined; // let the next call retry
      throw err;
    });
  return g.__posthubMongo;
}

export async function disconnectDb(): Promise<void> {
  g.__posthubMongo = undefined;
  await mongoose.disconnect();
}

/** Runs fn in a transaction (requires a replica set; docker-compose runs a single-node one). */
export async function withTransaction<T>(fn: (session: mongoose.ClientSession) => Promise<T>): Promise<T> {
  await connectDb();
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => fn(session));
  } finally {
    await session.endSession();
  }
}

export const isDuplicateKeyError = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;

/** For health checks. Throws if Mongo isn't reachable. */
export async function pingDb(): Promise<void> {
  const m = await connectDb();
  await m.connection.db!.admin().ping();
}
