/**
 * Background worker process: document ingestion + file purges.
 * Runs separately from the API so a 500-page PDF never slows down chat requests.
 */
import { env } from "./config/env";
import { pool } from "./db/pool";
import { markFailed, runIngestion } from "./ingestion/pipeline";
import { getBoss, QUEUES, stopBoss, enqueueIngest, type IngestJob, type PurgeFilesJob } from "./jobs/queue";
import { logger } from "./lib/logger";
import { storage } from "./storage/storage";

const INGEST_RETRY_LIMIT = 3;
const STALE_AFTER = "10 minutes";
const RECONCILE_EVERY_MS = 5 * 60_000;

async function main() {
  const boss = await getBoss();

  await boss.work<IngestJob>(QUEUES.ingest, { localConcurrency: 2 }, async ([job]) => {
    if (!job) return;
    try {
      await runIngestion(job.data);
    } catch (err) {
      const finalAttempt = (job.retryCount ?? 0) >= INGEST_RETRY_LIMIT;
      logger.error(
        { err: err instanceof Error ? err.message : String(err), versionId: job.data.versionId, finalAttempt },
        "ingestion attempt failed",
      );
      if (finalAttempt) {
        await markFailed(
          job.data.userId,
          job.data.versionId,
          null,
          "PROVIDER_UNAVAILABLE",
          "Processing failed because an AI service was unavailable. Please retry.",
        );
        return;
      }
      throw err; // pg-boss retries with backoff
    }
  });

  await boss.work<PurgeFilesJob>(QUEUES.purgeFiles, async ([job]) => {
    if (job) await storage.deletePrefix(job.data.prefix);
  });

  // Reconciler: re-enqueue versions whose job was lost (enqueue failed after commit, worker
  // crashed mid-run). Safe to over-enqueue: runIngestion claims the version, and only the
  // latest claim can finalize it.
  const reconcile = async () => {
    try {
      const { rows } = await pool.query<{ user_id: string; document_id: string; version_id: string }>(
        `SELECT user_id, document_id, version_id FROM stalled_ingestions($1::interval)`,
        [STALE_AFTER],
      );
      for (const r of rows) {
        await enqueueIngest({ userId: r.user_id, documentId: r.document_id, versionId: r.version_id });
      }
      if (rows.length) logger.info({ count: rows.length }, "re-enqueued stalled ingestions");
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : String(err) }, "reconcile failed");
    }
  };
  await reconcile();
  const timer = setInterval(reconcile, RECONCILE_EVERY_MS);

  logger.info({ embeddingModel: env.EMBEDDING_MODEL }, "worker ready");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "worker shutting down");
    clearInterval(timer);
    await stopBoss().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "worker failed to start");
  process.exit(1);
});
