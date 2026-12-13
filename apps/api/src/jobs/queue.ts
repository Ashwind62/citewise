import { PgBoss } from "pg-boss";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { storage } from "../storage/storage";

/**
 * Background jobs live in Postgres (pg-boss): retries with backoff, no extra service to run,
 * and enqueueing can share the database the rest of the app already depends on.
 */
export const QUEUES = {
  ingest: "ingest-version",
  purgeFiles: "purge-files",
} as const;

export interface IngestJob {
  userId: string;
  documentId: string;
  versionId: string;
}

export interface PurgeFilesJob {
  /** A storage key or prefix built by storage.ts helpers (UUID segments only). */
  prefix: string;
}

let bossPromise: Promise<PgBoss> | undefined;

export function getBoss(): Promise<PgBoss> {
  bossPromise ??= (async () => {
    const boss = new PgBoss({ connectionString: env.DATABASE_URL, schema: "pgboss" });
    boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
    await boss.start();
    for (const name of Object.values(QUEUES)) {
      await boss.createQueue(name).catch(() => undefined); // already exists
    }
    return boss;
  })();
  return bossPromise;
}

export async function enqueueIngest(job: IngestJob): Promise<void> {
  const boss = await getBoss();
  await boss.send(QUEUES.ingest, job, {
    retryLimit: 3,
    retryDelay: 15,
    retryBackoff: true,
    // One ingestion per version, even if enqueued twice.
    singletonKey: job.versionId,
    expireInSeconds: 60 * 60,
  });
}

/**
 * Deletes files now; if the filesystem fails, hands the deletion to a retrying job so
 * "deleted" files are never silently left behind (R6).
 */
export async function purgeFiles(prefix: string): Promise<void> {
  try {
    await storage.deletePrefix(prefix);
  } catch (err) {
    logger.warn({ err, prefix }, "file purge failed; scheduling retry");
    const boss = await getBoss();
    await boss.send(QUEUES.purgeFiles, { prefix } satisfies PurgeFilesJob, {
      retryLimit: 20,
      retryDelay: 30,
      retryBackoff: true,
    });
  }
}

export async function stopBoss(): Promise<void> {
  if (!bossPromise) return;
  const boss = await bossPromise;
  await boss.stop({ graceful: true, timeout: 10_000 });
}
