import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import type { ApiErrorBody, ErrorCode } from "@citewise/shared";
import { logger } from "./logger";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  EMAIL_TAKEN: 409,
  IDENTICAL_VERSION: 409,
  INVALID_CREDENTIALS: 401,
  UNSUPPORTED_TYPE: 415,
  TOO_LARGE: 413,
  TOO_MANY_PAGES: 413,
  QUOTA_EXCEEDED: 429,
  RATE_LIMITED: 429,
  PDF_ENCRYPTED: 422,
  PDF_CORRUPT: 422,
  NO_TEXT_FOUND: 422,
  PROVIDER_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** An expected, user-facing failure. Anything else is treated as a bug and returns a generic 500. */
export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS_BY_CODE[code];
  }
}

/**
 * Not-owned and not-existing resources are indistinguishable on purpose (R2):
 * a 403 would confirm that another user's document ID exists.
 */
export const notFound = (what = "Resource") => new AppError("NOT_FOUND", `${what} not found`);

export function zodFields(err: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "_";
    fields[key] ??= issue.message;
  }
  return fields;
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ApiErrorBody = { error: { code: "NOT_FOUND", message: "Route not found" } };
  res.status(404).json(body);
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) return;

  if (err instanceof AppError) {
    const body: ApiErrorBody = { error: { code: err.code, message: err.message, fields: err.fields } };
    res.status(err.status).json(body);
    return;
  }
  if (err instanceof ZodError) {
    const body: ApiErrorBody = {
      error: { code: "VALIDATION_FAILED", message: "Some fields are invalid", fields: zodFields(err) },
    };
    res.status(400).json(body);
    return;
  }
  // express.json() parse failures and body-size limits
  if (typeof err === "object" && err && "type" in err) {
    if (err.type === "entity.too.large") {
      res.status(413).json({ error: { code: "TOO_LARGE", message: "Request body too large" } });
      return;
    }
    if (err.type === "entity.parse.failed") {
      res.status(400).json({ error: { code: "VALIDATION_FAILED", message: "Malformed JSON" } });
      return;
    }
  }

  // Unexpected: log the stack (never the request body), return a generic message.
  logger.error({ err, reqId: req.id, path: req.path }, "unhandled error");
  const body: ApiErrorBody = { error: { code: "INTERNAL", message: "Something went wrong. Please try again." } };
  res.status(500).json(body);
};
