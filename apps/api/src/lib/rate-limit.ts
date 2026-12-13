import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { ApiErrorBody } from "@citewise/shared";

/**
 * In-memory limits: correct for the single API instance this v1 runs as. Scaling out means
 * moving to a shared store (Postgres/Redis) — noted in the README as a known limit.
 */
function limiter(windowMs: number, limit: number, key: (req: Request) => string) {
  const body: ApiErrorBody = {
    error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a moment and try again." },
  };
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: key,
    message: body,
  });
}

// IPv6 users control a whole /64, so keying on the raw address lets one client rotate addresses
// and dodge the limit. ipKeyGenerator collapses IPv6 to its /56 subnet.
const ip = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");
const emailOf = (req: Request) =>
  typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 254) : "";

/** Brute-force protection: per IP+email, so one attacker can't lock out a victim from elsewhere. */
export const loginLimiter = limiter(15 * 60_000, 10, (req) => `${ip(req)}|${emailOf(req)}`);
export const signupLimiter = limiter(60 * 60_000, 10, ip);
/** Cost protection on the expensive endpoints. */
export const uploadLimiter = limiter(60 * 60_000, 60, (req) => req.auth?.userId ?? ip(req));
export const chatLimiter = limiter(60_000, 20, (req) => req.auth?.userId ?? ip(req));
