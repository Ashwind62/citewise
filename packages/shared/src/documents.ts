import { z } from "zod";

export const SUPPORTED_MIME_TYPES = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word (.docx)",
  "text/plain": "Text",
  "text/markdown": "Markdown",
} as const;
export type SupportedMimeType = keyof typeof SUPPORTED_MIME_TYPES;

export const SUPPORTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"] as const;

export type VersionStatus = "queued" | "processing" | "ready" | "failed" | "superseded";

export type IngestionStage = "queued" | "parsing" | "chunking" | "embedding" | "enriching" | "finalizing";

export interface IngestionProgress {
  stage: IngestionStage;
  /** Units done in the current stage (pages while parsing, chunks while embedding). */
  done: number;
  total: number;
}

export interface InjectionFlag {
  page: number | null;
  /** A short, safe excerpt of the suspicious text (truncated). */
  excerpt: string;
  reason: string;
}

export interface DocumentVersionDto {
  id: string;
  versionNumber: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  status: VersionStatus;
  progress: IngestionProgress | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Pages whose text was transcribed by the vision fallback (scanned / complex layout). */
  transcribedPages: number[];
  /** Pages that could not be read at all. */
  unreadablePages: number[];
  createdAt: string;
  readyAt: string | null;
}

export interface DocumentDto {
  id: string;
  title: string;
  /** The version retrieval answers from. Null until the first version is ready. */
  currentVersion: DocumentVersionDto | null;
  /** A newer version that is still processing or that failed (old one stays current). */
  pendingVersion: DocumentVersionDto | null;
  summary: string | null;
  topics: string[];
  suggestedQuestions: string[];
  injectionFlags: InjectionFlag[];
  createdAt: string;
  updatedAt: string;
}

export const uploadModeSchema = z.enum(["new", "new_version"]);
export type UploadMode = z.infer<typeof uploadModeSchema>;

export const renameDocumentSchema = z.object({
  title: z.string().trim().min(1).max(200),
});

export interface UploadResponse {
  document: DocumentDto;
  /** Set when a plain upload has the same filename as an existing document. */
  possibleDuplicateOf?: { id: string; title: string } | undefined;
}
