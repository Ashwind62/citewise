import { Router } from "express";
import {
  deleteAccountRequestSchema,
  loginRequestSchema,
  signupRequestSchema,
  type PublicUser,
} from "@citewise/shared";
import { withSystem } from "../db/pool";
import { purgeFiles } from "../jobs/queue";
import { AppError } from "../lib/errors";
import { loginLimiter, signupLimiter } from "../lib/rate-limit";
import { userPrefix } from "../storage/storage";
import { currentUser, requireAuth } from "./middleware";
import { burnEquivalentTime, hashPassword, verifyPassword } from "./passwords";
import { createSession, deleteSession, SESSION_COOKIE, sessionCookieOptions } from "./sessions";

const toPublicUser = (u: { id: string; email: string; created_at: Date }): PublicUser => ({
  id: u.id,
  email: u.email,
  createdAt: u.created_at.toISOString(),
});

const PG_UNIQUE_VIOLATION = "23505";

export const authRouter = Router();

authRouter.post("/signup", signupLimiter, async (req, res) => {
  const { email, password } = signupRequestSchema.parse(req.body);
  const passwordHash = await hashPassword(password);

  const { user, token } = await withSystem(async (tx) => {
    try {
      const { rows } = await tx.query<{ id: string; email: string; created_at: Date }>(
        `INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at`,
        [email, passwordHash],
      );
      const created = rows[0]!;
      return { user: created, token: await createSession(tx, created.id, req.get("user-agent")) };
    } catch (err) {
      // The unique constraint is the source of truth (no check-then-insert race).
      if ((err as { code?: string }).code === PG_UNIQUE_VIOLATION) {
        throw new AppError("EMAIL_TAKEN", "An account with this email already exists", {
          email: "An account with this email already exists",
        });
      }
      throw err;
    }
  });

  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  res.status(201).json({ user: toPublicUser(user) });
});

authRouter.post("/login", loginLimiter, async (req, res) => {
  const { email, password } = loginRequestSchema.parse(req.body);

  const user = await withSystem(async (tx) => {
    const { rows } = await tx.query<{ id: string; email: string; created_at: Date; password_hash: string }>(
      `SELECT id, email, created_at, password_hash FROM users WHERE email = $1`,
      [email],
    );
    return rows[0];
  });

  if (!user) {
    await burnEquivalentTime(password);
    throw new AppError("INVALID_CREDENTIALS", "Email or password is incorrect");
  }
  if (!(await verifyPassword(user.password_hash, password))) {
    throw new AppError("INVALID_CREDENTIALS", "Email or password is incorrect");
  }

  // Replace any session cookie the browser already had (session fixation defense).
  const oldToken: unknown = req.cookies?.[SESSION_COOKIE];
  const token = await withSystem(async (tx) => {
    if (typeof oldToken === "string") await deleteSession(tx, oldToken);
    return createSession(tx, user.id, req.get("user-agent"));
  });

  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  res.json({ user: toPublicUser(user) });
});

authRouter.post("/logout", async (req, res) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") await withSystem((tx) => deleteSession(tx, token));
  res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: undefined });
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  const u = currentUser(req);
  res.json({ user: { id: u.userId, email: u.email, createdAt: u.createdAt.toISOString() } satisfies PublicUser });
});

/**
 * Delete account: everything the user ever uploaded or that was derived from it goes —
 * documents, versions, chunks + embeddings, conversations, messages, citations, sessions
 * (FK cascades from users), then the files on disk (R6).
 */
authRouter.delete("/account", requireAuth, async (req, res) => {
  const { password } = deleteAccountRequestSchema.parse(req.body);
  const { userId } = currentUser(req);

  await withSystem(async (tx) => {
    const { rows } = await tx.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [
      userId,
    ]);
    const row = rows[0];
    if (!row || !(await verifyPassword(row.password_hash, password))) {
      throw new AppError("INVALID_CREDENTIALS", "Password is incorrect", { password: "Password is incorrect" });
    }
    await tx.query(`DELETE FROM users WHERE id = $1`, [userId]);
  });

  await purgeFiles(userPrefix(userId));
  res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: undefined });
  res.status(204).end();
});
