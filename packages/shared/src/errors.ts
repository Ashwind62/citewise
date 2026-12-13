/**
 * Every error the API returns has a stable machine-readable code plus a human message.
 * The UI switches on `code`; it never parses `message`.
 */
export const ERROR_CODES = [
  // generic
  "VALIDATION_FAILED",
  "UNAUTHENTICATED",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "FORBIDDEN_ORIGIN",
  "INTERNAL",
  // auth
  "EMAIL_TAKEN",
  "INVALID_CREDENTIALS",
  // upload / ingestion
  "UNSUPPORTED_TYPE",
  "TOO_LARGE",
  "TOO_MANY_PAGES",
  "QUOTA_EXCEEDED",
  "PDF_ENCRYPTED",
  "PDF_CORRUPT",
  "NO_TEXT_FOUND",
  "IDENTICAL_VERSION",
  "PROVIDER_UNAVAILABLE",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Field-level validation messages, keyed by field path. */
    fields?: Record<string, string>;
  };
}
