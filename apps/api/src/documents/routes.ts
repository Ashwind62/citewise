import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { renameDocumentSchema, type UploadResponse } from "@citewise/shared";
import { currentUser, requireAuth } from "../auth/middleware";
import { env } from "../config/env";
import { withUser } from "../db/pool";
import { sniffMimeType } from "../ingestion/sniff";
import { enqueueIngest, purgeFiles } from "../jobs/queue";
import { AppError, notFound } from "../lib/errors";
import { logger } from "../lib/logger";
import { uploadLimiter } from "../lib/rate-limit";
import { documentPrefix, storage, versionKey } from "../storage/storage";
import * as repo from "./repository";

const idParam = z.string().uuid();
const parseId = (v: unknown) => {
  const r = idParam.safeParse(v);
  if (!r.success) throw notFound("Document"); // malformed id == not found, no oracle
  return r.data;
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5, fieldSize: 1024 },
  defParamCharset: "utf8", // non-ASCII filenames (e.g. "Vertrag_Müller.pdf") arrive intact
});

/** multer errors -> our error codes. */
const receiveFile: RequestHandler = (req, res, next) => {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") return next(new AppError("TOO_LARGE", `Files can be at most ${env.MAX_UPLOAD_MB} MB.`));
      return next(new AppError("VALIDATION_FAILED", "Upload exactly one file in the 'file' field."));
    }
    next(err);
  });
};

const uploadFieldsSchema = z.object({
  /** Upload as a new version of this document. */
  documentId: z.string().uuid().optional(),
  /** The user saw the "a document with this name exists" prompt and chose "keep both". */
  confirmNew: z.enum(["true", "false"]).optional(),
});

function titleFromFilename(name: string): string {
  const base = path.basename(name).replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return (base || "Untitled document").slice(0, 200);
}

function safeFilename(name: string): string {
  return path.basename(name).replace(/[\u0000-\u001f\u007f"\\/]/g, "_").slice(0, 255) || "document";
}

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

documentsRouter.get("/", async (req, res) => {
  const { userId } = currentUser(req);
  res.json({ documents: await withUser(userId, repo.listDocuments) });
});

documentsRouter.get("/:id", async (req, res) => {
  const { userId } = currentUser(req);
  const doc = await withUser(userId, (tx) => repo.getDocument(tx, parseId(req.params.id)));
  if (!doc) throw notFound("Document");
  res.json({ document: doc });
});

/**
 * Upload a new document, or a new version of an existing one (field `documentId`).
 * Order of operations is chosen so that no failure leaves an inconsistent state:
 *   validate -> write file -> DB transaction (rolls back + file removed on failure) -> enqueue.
 * If enqueue fails after commit, the worker's reconciler picks the version up.
 */
documentsRouter.post("/", uploadLimiter, receiveFile, async (req, res) => {
  const { userId } = currentUser(req);
  const file = req.file;
  if (!file || file.size === 0) throw new AppError("VALIDATION_FAILED", "Choose a file to upload.");
  const fields = uploadFieldsSchema.parse(req.body ?? {});

  const mimeType = sniffMimeType(file.buffer, file.originalname);
  if (!mimeType) throw new AppError("UNSUPPORTED_TYPE", "Supported formats: PDF, Word (.docx), text (.txt) and Markdown (.md).");

  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const filename = safeFilename(file.originalname);
  const versionId = randomUUID();

  // ---- Pre-checks (read-only).
  const pre = await withUser(userId, async (tx) => {
    if (fields.documentId) {
      const doc = await repo.getDocument(tx, fields.documentId);
      if (!doc) throw notFound("Document");
      const current = await repo.getCurrentVersionRow(tx, doc.id);
      if (current?.sha256 === sha256) {
        throw new AppError("IDENTICAL_VERSION", "This file is identical to the current version — nothing changed.");
      }
      if (doc.pendingVersion && ["queued", "processing"].includes(doc.pendingVersion.status)) {
        throw new AppError("CONFLICT", "A newer version of this document is still processing. Try again when it finishes.");
      }
      return { documentId: doc.id, isNew: false };
    }
    if ((await repo.countDocuments(tx)) >= env.MAX_DOCUMENTS_PER_USER) {
      throw new AppError("QUOTA_EXCEEDED", `You can store up to ${env.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload another.`);
    }
    const duplicate = await repo.findByTitle(tx, titleFromFilename(filename));
    if (duplicate && fields.confirmNew !== "true") {
      // Don't guess between "new version" and "separate document": a wrong guess either serves
      // stale answers (R3) or replaces something the user wanted to keep. Ask.
      res.status(409).json({
        error: { code: "CONFLICT", message: `You already have a document named "${duplicate.title}".` },
        possibleDuplicateOf: duplicate,
      });
      return null;
    }
    return { documentId: randomUUID(), isNew: true };
  });
  if (!pre) return;

  const key = versionKey(userId, pre.documentId, versionId);
  await storage.put(key, file.buffer);

  let document;
  try {
    document = await withUser(userId, async (tx) => {
      if (pre.isNew) {
        await tx.query(`INSERT INTO documents (id, user_id, title) VALUES ($1, $2, $3)`, [
          pre.documentId,
          userId,
          titleFromFilename(filename),
        ]);
      }
      // Lock the document so two concurrent uploads can't get the same version number.
      const locked = await tx.query(`SELECT id FROM documents WHERE id = $1 FOR UPDATE`, [pre.documentId]);
      if (locked.rowCount === 0) throw notFound("Document");
      await tx.query(
        `INSERT INTO document_versions
           (id, document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, storage_key)
         VALUES ($1, $2, $3,
                 (SELECT coalesce(max(version_number), 0) + 1 FROM document_versions WHERE document_id = $2),
                 $4, $5, $6, $7, $8)`,
        [versionId, pre.documentId, userId, filename, mimeType, file.size, sha256, key],
      );
      await tx.query(`UPDATE documents SET updated_at = now() WHERE id = $1`, [pre.documentId]);
      return repo.getDocument(tx, pre.documentId);
    });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }

  await enqueueIngest({ userId, documentId: pre.documentId, versionId }).catch((err) =>
    logger.error({ err: err instanceof Error ? err.message : String(err), versionId }, "enqueue failed; reconciler will retry"),
  );

  res.status(201).json({ document: document! } satisfies UploadResponse);
});

documentsRouter.patch("/:id", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const { title } = renameDocumentSchema.parse(req.body);
  const doc = await withUser(userId, async (tx) => {
    const r = await tx.query(`UPDATE documents SET title = $2, updated_at = now() WHERE id = $1`, [id, title]);
    return r.rowCount ? repo.getDocument(tx, id) : null;
  });
  if (!doc) throw notFound("Document");
  res.json({ document: doc });
});

/** R6: gone means gone — rows, embeddings, derived answers, then the files. */
documentsRouter.delete("/:id", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const deleted = await withUser(userId, (tx) => repo.deleteDocument(tx, id));
  if (!deleted) throw notFound("Document");
  await purgeFiles(documentPrefix(userId, id));
  res.status(204).end();
});

/** Retry a version that failed for a transient reason (AI provider outage). */
documentsRouter.post("/:id/versions/:versionId/retry", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const versionId = parseId(req.params.versionId);
  const ok = await withUser(userId, async (tx) => {
    const r = await tx.query(
      `UPDATE document_versions SET status = 'queued', error_code = NULL, error_message = NULL, claim_id = NULL
        WHERE id = $1 AND document_id = $2 AND status = 'failed' AND error_code = 'PROVIDER_UNAVAILABLE'`,
      [versionId, id],
    );
    return (r.rowCount ?? 0) > 0;
  });
  if (!ok) throw notFound("Retryable version");
  await enqueueIngest({ userId, documentId: id, versionId });
  res.status(202).json({ ok: true });
});

/**
 * Stream the original file of the CURRENT version (for "open at page" in the UI).
 * Served through the API after the ownership check — never from a public static path.
 */
documentsRouter.get("/:id/file", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const version = await withUser(userId, (tx) => repo.getCurrentVersionRow(tx, id));
  if (!version) throw notFound("Document");

  const stream = await storage.read(version.storage_key);
  res.setHeader("Content-Type", version.mime_type);
  res.setHeader("Content-Length", String(version.size_bytes));
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${version.filename.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(version.filename)}`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // A document must never be able to run script in our origin (e.g. an HTML-ish text file).
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  stream.on("error", (err) => {
    logger.error({ err: err.message, documentId: id }, "file stream failed");
    res.destroy();
  });
  stream.pipe(res);
});
