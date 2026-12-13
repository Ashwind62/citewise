import type { DocumentDto, DocumentVersionDto, InjectionFlag, IngestionProgress, VersionStatus } from "@citewise/shared";
import type { UserTx } from "../db/pool";

interface VersionRow {
  id: string;
  document_id: string;
  version_number: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  page_count: number | null;
  status: VersionStatus;
  progress: IngestionProgress | null;
  error_code: string | null;
  error_message: string | null;
  summary: string | null;
  topics: string[];
  suggested_questions: string[];
  injection_flags: InjectionFlag[];
  transcribed_pages: number[];
  unreadable_pages: number[];
  sha256: string;
  storage_key: string;
  created_at: Date;
  ready_at: Date | null;
}

interface DocumentRow {
  id: string;
  title: string;
  current_version_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const toVersionDto = (v: VersionRow): DocumentVersionDto => ({
  id: v.id,
  versionNumber: v.version_number,
  filename: v.filename,
  mimeType: v.mime_type,
  sizeBytes: v.size_bytes,
  pageCount: v.page_count,
  status: v.status,
  progress: v.progress,
  errorCode: v.error_code,
  errorMessage: v.error_message,
  transcribedPages: v.transcribed_pages,
  unreadablePages: v.unreadable_pages,
  createdAt: v.created_at.toISOString(),
  readyAt: v.ready_at?.toISOString() ?? null,
});

function toDocumentDto(d: DocumentRow, versions: VersionRow[]): DocumentDto {
  const current = versions.find((v) => v.id === d.current_version_id) ?? null;
  // The newest version that is not current and not superseded: still processing, or failed.
  const pending =
    versions
      .filter((v) => v.id !== d.current_version_id && v.status !== "superseded")
      .sort((a, b) => b.version_number - a.version_number)[0] ?? null;
  return {
    id: d.id,
    title: d.title,
    currentVersion: current ? toVersionDto(current) : null,
    pendingVersion: pending ? toVersionDto(pending) : null,
    summary: current?.summary ?? null,
    topics: current?.topics ?? [],
    suggestedQuestions: current?.suggested_questions ?? [],
    injectionFlags: current?.injection_flags ?? [],
    createdAt: d.created_at.toISOString(),
    updatedAt: d.updated_at.toISOString(),
  };
}

const VERSION_COLUMNS = `id, document_id, version_number, filename, mime_type, size_bytes, page_count, status, progress,
  error_code, error_message, summary, topics, suggested_questions, injection_flags, transcribed_pages,
  unreadable_pages, sha256, storage_key, created_at, ready_at`;

/** All queries run inside withUser(): RLS already restricts rows to the caller. */
export async function listDocuments(tx: UserTx): Promise<DocumentDto[]> {
  const docs = (await tx.query<DocumentRow>(`SELECT * FROM documents ORDER BY updated_at DESC`)).rows;
  if (docs.length === 0) return [];
  const versions = (
    await tx.query<VersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM document_versions WHERE document_id = ANY($1) AND status <> 'superseded'`,
      [docs.map((d) => d.id)],
    )
  ).rows;
  return docs.map((d) => toDocumentDto(d, versions.filter((v) => v.document_id === d.id)));
}

export async function getDocument(tx: UserTx, id: string): Promise<DocumentDto | null> {
  const doc = (await tx.query<DocumentRow>(`SELECT * FROM documents WHERE id = $1`, [id])).rows[0];
  if (!doc) return null;
  const versions = (
    await tx.query<VersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM document_versions WHERE document_id = $1 AND status <> 'superseded'`,
      [id],
    )
  ).rows;
  return toDocumentDto(doc, versions);
}

export async function getVersionRow(tx: UserTx, documentId: string, versionId: string): Promise<VersionRow | null> {
  return (
    (
      await tx.query<VersionRow>(`SELECT ${VERSION_COLUMNS} FROM document_versions WHERE id = $1 AND document_id = $2`, [
        versionId,
        documentId,
      ])
    ).rows[0] ?? null
  );
}

export async function getCurrentVersionRow(tx: UserTx, documentId: string): Promise<VersionRow | null> {
  return (
    (
      await tx.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS.split(", ").map((c) => `v.${c.trim()}`).join(", ")}
           FROM documents d JOIN document_versions v ON v.id = d.current_version_id
          WHERE d.id = $1`,
        [documentId],
      )
    ).rows[0] ?? null
  );
}

export async function countDocuments(tx: UserTx): Promise<number> {
  return (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM documents`)).rows[0]!.n;
}

export async function findByTitle(tx: UserTx, title: string): Promise<{ id: string; title: string } | null> {
  return (
    (await tx.query<{ id: string; title: string }>(`SELECT id, title FROM documents WHERE lower(title) = lower($1) LIMIT 1`, [title]))
      .rows[0] ?? null
  );
}

/**
 * Delete a document and EVERYTHING derived from it (R6), in one transaction:
 *  - answers that quoted it are redacted (the answer text is derived content);
 *  - conversations scoped to it lose it from their scope — an empty scope means "no documents",
 *    it must never silently widen to "all documents";
 *  - the document row cascades to versions, chunks + embeddings, and citations.
 * Returns false if the document doesn't exist (or isn't the caller's — indistinguishable).
 */
export async function deleteDocument(tx: UserTx, id: string): Promise<boolean> {
  const locked = await tx.query(`SELECT id FROM documents WHERE id = $1 FOR UPDATE`, [id]);
  if (locked.rowCount === 0) return false;

  await tx.query(
    `UPDATE messages
        SET content = 'This answer was removed because a document it used was deleted.',
            answer_status = 'redacted', trace = NULL
      WHERE id IN (SELECT message_id FROM citations WHERE document_id = $1)`,
    [id],
  );
  await tx.query(
    `UPDATE conversations SET document_ids = array_remove(document_ids, $1::uuid)
      WHERE document_ids IS NOT NULL AND $1::uuid = ANY(document_ids)`,
    [id],
  );
  await tx.query(`DELETE FROM documents WHERE id = $1`, [id]);
  return true;
}
