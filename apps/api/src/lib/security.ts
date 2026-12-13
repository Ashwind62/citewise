import type { RequestHandler } from "express";
import { env } from "../config/env";
import { AppError } from "./errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defense, layer 2 (layer 1 is SameSite=Lax on the session cookie).
 * Every state-changing request must come from our web origin. Browsers always send Origin on
 * cross-site POST/PUT/PATCH/DELETE, so a forged request from another site is rejected here.
 * Requests with neither Origin nor Referer are rejected too: we have no non-browser clients.
 */
export const requireSameOrigin: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = req.get("origin");
  if (origin) {
    return origin === env.WEB_ORIGIN ? next() : next(new AppError("FORBIDDEN_ORIGIN", "Cross-origin request blocked"));
  }
  const referer = req.get("referer");
  if (referer) {
    try {
      if (new URL(referer).origin === env.WEB_ORIGIN) return next();
    } catch {
      /* fall through */
    }
  }
  next(new AppError("FORBIDDEN_ORIGIN", "Cross-origin request blocked"));
};
