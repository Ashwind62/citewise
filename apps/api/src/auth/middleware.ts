import type { RequestHandler } from "express";
import { withSystem } from "../db/pool";
import { AppError } from "../lib/errors";
import { findSession, SESSION_COOKIE, type SessionUser } from "./sessions";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: SessionUser;
    }
  }
}

/** Resolves the session cookie (if any) into req.auth. Never rejects. */
export const loadSession: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return next();
  try {
    req.auth = (await withSystem((tx) => findSession(tx, token))) ?? undefined;
    next();
  } catch (err) {
    next(err);
  }
};

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(new AppError("UNAUTHENTICATED", "Please log in"));
  next();
};

/** For handlers behind requireAuth. Throws (500) if used without it — a programming error. */
export function currentUser(req: Express.Request): SessionUser {
  if (!req.auth) throw new Error("currentUser() called on an unauthenticated route");
  return req.auth;
}
