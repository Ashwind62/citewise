/**
 * Ingestion: one document version from uploaded file to searchable chunks.
 *
 *   claim -> read file -> parse -> chunk -> embed -> enrich -> FINALIZE (one transaction)
 *
 * Correctness properties (each covered by tests):
 *  - Idempotent: a re-run of the same version produces the same result; duplicates are harmless.
 *  - A deleted document is never resurrected by a job that was already running (R6).
 *  - The version swap + purge of the old version's chunks is atomic (R3).
 *  - A slower, OLDER version finishing after a newer one never becomes current (R3).
 *  - A user-fixable problem (encrypted PDF…) fails fast with a clear message; transient provider
 *    errors are retried by the queue.
 */
import { randomUUID } from "node:crypto";
import type { IngestionProgress, IngestionStage, SupportedMimeType } from "@citewise/shared";
import { env } from "../config/env";
import { toVectorLiteral, withUser, type UserTx } from "../db/pool";
import type { IngestJob } from "../jobs/queue";
import { purgeFiles } from "../jobs/queue";
import { logger } from "../lib/logger";
import { embed, ProviderError } from "../providers/voyage";
import { storage, versionKey } from "../storage/storage";
import { buildEmbedText, chunkBlocks, type Chunk } from "./chunker";
import { buildOverview, scanForInjection } from "./enrich";
import { IngestionError } from "./errors";
import { parseDocument } from "./parsers";
import { transcribePage } from "./vision";

export type IngestOutcome = "ready" | "skipped" | "discarded" | "superseded";

async function readAll(key: string): Promise<Buffer> {
  const stream = await storage.read(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function runIngestion(job: IngestJob): Promise<IngestOutcome> {
  const { userId, documentId, versionId } = job;
  const claimId = randomUUID();
  const log = logger.child({ documentId, versionId });

  // ---- 1. claim
  const claimed = await withUser(userId, async (tx) => {
    const { rows } = await tx.query<{ mime_type: string; storage_key: string; title: string }>(
      `UPDATE document_versions v
          SET status = 'processing', claim_id = $2, heartbeat_at = now(),
              progress = '{"stage":"parsing","done":0,"total":0}', error_code = NULL, error_message = NULL
         FROM documents d
        WHERE v.id = $1 AND d.id = v.document_id AND v.status IN ('queued', 'processing')
        RETURNING v.mime_type, v.storage_key, d.title`,
      [versionId, claimId],
    );
    return rows[0];
  });
  if (!claimed) {
    log.info("nothing to ingest (deleted, finished or failed)");
    return "skipped";
  }

  const progress = async (stage: IngestionStage, done: number, total: number) => {
    const p: IngestionProgress = { stage, done, total };
    await withUser(userId, (tx) =>
      tx.query(`UPDATE document_versions SET progress = $3, heartbeat_at = now() WHERE id = $1 AND claim_id = $2`, [
        versionId,
        claimId,
        JSON.stringify(p),
      ]),
    );
  };

  try {
    // ---- 2-3. read + parse
    const file = await readAll(claimed.storage_key);
    const parsed = await parseDocument(file, claimed.mime_type as SupportedMimeType, {
      maxPages: env.MAX_PAGES,
      // Scanned-page transcription uses Claude vision; other modes skip it (and say so).
      maxVisionPages: env.aiProvider === "claude" ? env.MAX_VISION_PAGES_PER_DOC : 0,
      transcribePage: (pdf) => transcribePage(pdf),
      onProgress: (done, total) => progress("parsing", done, total),
    });

    // ---- 4. chunk
    await progress("chunking", 0, 1);
    const chunks = chunkBlocks(parsed.blocks);
    if (chunks.length === 0) throw new IngestionError("NO_TEXT_FOUND", "No readable text was found in this file.");

    // ---- 5. embed
    const embedTexts = chunks.map((c) => buildEmbedText(claimed.title, c));
    // Announce the stage BEFORE the first batch returns, or the UI keeps showing "chunking".
    await progress("embedding", 0, chunks.length);
    const vectors = await embed(embedTexts, "document", (done, total) => progress("embedding", done, total));

    // ---- 6. enrich (best effort)
    await progress("enriching", 0, 1);
    const injectionFlags = scanForInjection(chunks);
    const overview = await buildOverview(claimed.title, chunks);

    // ---- 7. finalize atomically
    await progress("finalizing", 0, 1);
    const result = await withUser(userId, (tx) =>
      finalize(tx, {
        documentId,
        versionId,
        claimId,
        chunks,
        embedTexts,
        vectors,
        pageCount: parsed.pageCount,
        transcribedPages: parsed.transcribedPages,
        unreadablePages: parsed.unreadablePages,
        injectionFlags,
        overview,
      }),
    );

    // Files are deleted only after the transaction committed.
    if (result.outcome === "discarded" || result.outcome === "superseded") {
      await purgeFiles(versionKey(userId, documentId, versionId));
    }
    if (result.replacedVersionId) await purgeFiles(versionKey(userId, documentId, result.replacedVersionId));

    log.info({ outcome: result.outcome, chunks: chunks.length, pages: parsed.pageCount }, "ingestion finished");
    return result.outcome;
  } catch (err) {
    if (err instanceof IngestionError) {
      await markFailed(userId, versionId, claimId, err.code, err.message);
      log.info({ code: err.code }, "ingestion failed (user-fixable)");
      return "skipped";
    }
    if (err instanceof ProviderError && !err.retryable) {
      // Bad key, bad request: retrying in the background can't help, so fail now with the real
      // reason. The code stays PROVIDER_UNAVAILABLE so "Try again" works once it's fixed.
      const auth = err.status === 401 || err.status === 403;
      await markFailed(
        userId,
        versionId,
        claimId,
        "PROVIDER_UNAVAILABLE",
        auth
          ? "The search service rejected this server's API key, so the document couldn't be indexed. Once the key is fixed, use Try again."
          : "The search service rejected the request, so the document couldn't be indexed. Use Try again; if it keeps failing, contact support.",
      );
      log.warn({ status: err.status }, "ingestion failed (provider rejected request; not retrying)");
      return "skipped";
    }
    throw err; // transient: let the queue retry
  }
}

export async function markFailed(userId: string, versionId: string, claimId: string | null, code: string, message: string) {
  await withUser(userId, (tx) =>
    tx.query(
      `UPDATE document_versions
          SET status = 'failed', error_code = $3, error_message = $4, progress = NULL, heartbeat_at = now()
        WHERE id = $1 AND status IN ('queued', 'processing') AND ($2::uuid IS NULL OR claim_id = $2)`,
      [versionId, claimId, code, message],
    ),
  );
}

interface FinalizeInput {
  documentId: string;
  versionId: string;
  claimId: string;
  chunks: Chunk[];
  embedTexts: string[];
  vectors: number[][];
  pageCount: number | null;
  transcribedPages: number[];
  unreadablePages: number[];
  injectionFlags: unknown[];
  overview: { summary: string; topics: string[]; suggestedQuestions: string[] } | null;
}

async function finalize(
  tx: UserTx,
  input: FinalizeInput,
): Promise<{ outcome: IngestOutcome; replacedVersionId: string | null }> {
  // Lock the document row: serializes against delete and against other versions finalizing.
  const doc = (
    await tx.query<{ current_version_id: string | null; current_number: number | null }>(
      `SELECT d.current_version_id, cv.version_number AS current_number
         FROM documents d
         LEFT JOIN document_versions cv ON cv.id = d.current_version_id
        WHERE d.id = $1
          FOR UPDATE OF d`,
      [input.documentId],
    )
  ).rows[0];
  if (!doc) return { outcome: "discarded", replacedVersionId: null }; // deleted while we worked

  const me = (
    await tx.query<{ version_number: number; claim_id: string | null; status: string }>(
      `SELECT version_number, claim_id, status FROM document_versions WHERE id = $1 FOR UPDATE`,
      [input.versionId],
    )
  ).rows[0];
  if (!me || me.status !== "processing" || me.claim_id !== input.claimId) {
    return { outcome: "discarded", replacedVersionId: null }; // another run owns this version now
  }

  // Out-of-order guard: an older upload that finishes late must not replace a newer current version.
  if (doc.current_number !== null && doc.current_number > me.version_number) {
    await tx.query(
      `UPDATE document_versions SET status = 'superseded', progress = NULL, heartbeat_at = now() WHERE id = $1`,
      [input.versionId],
    );
    return { outcome: "superseded", replacedVersionId: null };
  }

  // Idempotency: clear anything a previous partial attempt might have left.
  await tx.query(`DELETE FROM chunks WHERE version_id = $1`, [input.versionId]);

  const BATCH = 100;
  for (let i = 0; i < input.chunks.length; i += BATCH) {
    const values: unknown[] = [];
    const rowsSql: string[] = [];
    input.chunks.slice(i, i + BATCH).forEach((c, j) => {
      const k = i + j;
      const base = values.length;
      values.push(
        tx.userId,
        input.documentId,
        input.versionId,
        c.ordinal,
        c.kind,
        c.headingPath,
        c.pageStart,
        c.pageEnd,
        c.content,
        input.embedTexts[k],
        c.tokenCount,
        toVectorLiteral(input.vectors[k]!),
      );
      const p = (n: number) => `$${base + n}`;
      rowsSql.push(
        `(${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)}, ${p(9)}, ${p(10)}, ${p(11)}, ${p(12)}::vector)`,
      );
    });
    await tx.query(
      `INSERT INTO chunks (user_id, document_id, version_id, ordinal, kind, heading_path, page_start, page_end,
                           content, embed_text, token_count, embedding)
       VALUES ${rowsSql.join(", ")}`,
      values,
    );
  }

  await tx.query(
    `UPDATE document_versions
        SET status = 'ready', ready_at = now(), progress = NULL, heartbeat_at = now(),
            page_count = $2, transcribed_pages = $3, unreadable_pages = $4, injection_flags = $5,
            summary = $6, topics = $7, suggested_questions = $8
      WHERE id = $1`,
    [
      input.versionId,
      input.pageCount,
      input.transcribedPages,
      input.unreadablePages,
      JSON.stringify(input.injectionFlags),
      input.overview?.summary ?? null,
      input.overview?.topics ?? [],
      input.overview?.suggestedQuestions ?? [],
    ],
  );

  const old = doc.current_version_id;
  await tx.query(`UPDATE documents SET current_version_id = $2, updated_at = now() WHERE id = $1`, [
    input.documentId,
    input.versionId,
  ]);

  if (old && old !== input.versionId) {
    // R3: the old version's searchable content is gone in the same transaction that makes the
    // new one current. Its row stays only as history metadata (number, filename, dates) —
    // derived content (summary, topics, questions, flags) is cleared too.
    await tx.query(`DELETE FROM chunks WHERE version_id = $1`, [old]);
    await tx.query(
      `UPDATE document_versions
          SET status = 'superseded', summary = NULL, topics = '{}', suggested_questions = '{}', injection_flags = '[]'
        WHERE id = $1`,
      [old],
    );
    await tx.query(`UPDATE citations SET superseded = true WHERE version_id = $1`, [old]);
  }
  return { outcome: "ready", replacedVersionId: old && old !== input.versionId ? old : null };
}
