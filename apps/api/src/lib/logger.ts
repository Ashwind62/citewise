import pino from "pino";
import { env } from "../config/env";

/**
 * Privacy rule (R2): logs carry IDs, counts and timings — never document text, questions,
 * answers, prompts, passwords or cookies. Redaction below is a safety net, not the policy:
 * code must not pass content to the logger in the first place.
 */
export const logger = pino({
  level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
  base: { service: "citewise-api" },
  redact: {
    paths: [
      "req.headers.cookie",
      "req.headers.authorization",
      'res.headers["set-cookie"]',
      "password",
      "*.password",
      "question",
      "*.question",
      "content",
      "*.content",
      "text",
      "*.text",
    ],
    censor: "[redacted]",
  },
});

export type Logger = typeof logger;
