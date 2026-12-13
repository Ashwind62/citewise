import type { ErrorCode } from "@citewise/shared";

/**
 * A failure of a specific document that the user can understand and act on
 * (wrong format, encrypted, no text…). Retrying will not help, so the job is not retried.
 */
export class IngestionError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "IngestionError";
  }
}
