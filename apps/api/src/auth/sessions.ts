import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions } from "express";
import { env } from "../config/env";
import type { SystemTx } from "../db/pool";

export const SESSION_COOKIE = "cw_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days, sliding
const TOUCH_INTERVAL_MS = 60 * 60 * 1000; // extend at most once an hour (avoid a write per request)

/**
 * Opaque random tokens (not JWTs): revocable on logout / account deletion, and the database
 * stores only a SHA-256 of the token, so a DB leak does not hand out live sessions.
 */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_MS,
  };
}

export async function createSession(tx: SystemTx, userId: string, userAgent: string | undefined): Promise<string> {
  const token = newSessionToken();
  await tx.query(
    `INSERT INTO sessions (user_id, token_hash, user_agent, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
    [userId, hashToken(token), userAgent?.slice(0, 300) ?? null, SESSION_TTL_MS / 1000],
  );
  return token;
}

export interface SessionUser {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: Date;
}

export async function findSession(tx: SystemTx, token: string): Promise<SessionUser | null> {
  const { rows } = await tx.query<{
    session_id: string;
    user_id: string;
    email: string;
    created_at: Date;
    last_seen_at: Date;
  }>(
    `SELECT s.id AS session_id, u.id AS user_id, u.email, u.created_at, s.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return null;

  if (Date.now() - row.last_seen_at.getTime() > TOUCH_INTERVAL_MS) {
    await tx.query(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(secs => $2) WHERE id = $1`,
      [row.session_id, SESSION_TTL_MS / 1000],
    );
  }
  return { sessionId: row.session_id, userId: row.user_id, email: row.email, createdAt: row.created_at };
}

export async function deleteSession(tx: SystemTx, token: string): Promise<void> {
  await tx.query(`DELETE FROM sessions WHERE token_hash = $1`, [hashToken(token)]);
}

export async function purgeExpiredSessions(tx: SystemTx): Promise<number> {
  const { rowCount } = await tx.query(`DELETE FROM sessions WHERE expires_at <= now()`);
  return rowCount ?? 0;
}
