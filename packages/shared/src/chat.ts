import { z } from "zod";

export const MAX_QUESTION_LENGTH = 2000;

export const createConversationSchema = z.object({
  /** Restrict answers to these documents. Omit / empty = all of the user's documents. */
  documentIds: z.array(z.string().uuid()).max(50).optional(),
});

export const askQuestionSchema = z.object({
  question: z.string().trim().min(1, "Ask a question").max(MAX_QUESTION_LENGTH),
});

/**
 * answered  – fully supported by cited sources
 * partial   – some of the question is answered, the rest is not in the documents
 * not_found – the documents do not contain the answer (no guessing)
 * conflict  – sources disagree; both sides are shown with citations
 * redacted  – the answer was removed because a source document was deleted
 * ungrounded – the model answered but no citation could be attached (shown with a warning)
 */
export type AnswerStatus = "answered" | "partial" | "not_found" | "conflict" | "redacted" | "ungrounded";

export interface CitationDto {
  /** 1-based number shown in the answer as [n]. */
  index: number;
  documentId: string;
  documentTitle: string;
  versionNumber: number;
  page: number | null;
  section: string | null;
  citedText: string;
  /** True when the cited version has since been replaced by a newer upload. */
  superseded: boolean;
  /** True when the passage came from a vision transcription of a scanned/complex page. */
  transcribed: boolean;
}

export interface MessageDto {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: AnswerStatus | null;
  citations: CitationDto[];
  createdAt: string;
}

export interface ConversationDto {
  id: string;
  title: string;
  documentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/** Server-Sent Events emitted while an answer streams. */
export type ChatStreamEvent =
  | { type: "status"; status: AnswerStatus }
  | { type: "delta"; text: string }
  | { type: "citations"; citations: CitationDto[] }
  | { type: "done"; message: MessageDto }
  | { type: "error"; code: string; message: string };
