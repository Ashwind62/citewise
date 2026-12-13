/**
 * Helpers for the integration suite. Every test file must also mock the job queue so ingestion
 * runs inline (see `inlineIngestionMock` usage at the top of each file): no worker, no pg-boss,
 * deterministic results.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { DocumentDto, MessageDto } from "@citewise/shared";
import pg from "pg";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../../src/app";

export const ORIGIN = "http://localhost:3000";
export const PASSWORD = `it-${randomBytes(8).toString("hex")}-Aa1!`;

let app: Express | undefined;
export const getApp = () => (app ??= createApp());

/** A signed-in user: a cookie-keeping agent that always sends our Origin and its own IP. */
export interface TestUser {
  id: string;
  email: string;
  agent: ReturnType<typeof request.agent>;
  /** Per-user fake client IP, so per-IP rate limits never couple unrelated tests. */
  ip: string;
}

export async function newUser(label = "user"): Promise<TestUser> {
  const agent = request.agent(getApp());
  const ip = `10.${rand255()}.${rand255()}.${rand255()}`;
  const email = `${label}-${randomUUID().slice(0, 8)}@citewise.test`;
  const res = await agent.post("/api/auth/signup").set("Origin", ORIGIN).set("X-Forwarded-For", ip).send({ email, password: PASSWORD });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id as string, email, agent, ip };
}

const rand255 = () => Math.floor(Math.random() * 254) + 1;

export function post(u: TestUser, url: string) {
  return u.agent.post(url).set("Origin", ORIGIN).set("X-Forwarded-For", u.ip);
}
export function patch(u: TestUser, url: string) {
  return u.agent.patch(url).set("Origin", ORIGIN).set("X-Forwarded-For", u.ip);
}
export function del(u: TestUser, url: string) {
  return u.agent.delete(url).set("Origin", ORIGIN).set("X-Forwarded-For", u.ip);
}
export function get(u: TestUser, url: string) {
  return u.agent.get(url).set("X-Forwarded-For", u.ip);
}

/** Uploads a file; ingestion runs inline (mocked queue), so the result is already processed. */
export async function upload(
  u: TestUser,
  filename: string,
  content: string | Buffer,
  fields: Record<string, string> = {},
): Promise<{ status: number; body: { document?: DocumentDto; error?: { code: string } } }> {
  let req = post(u, "/api/documents");
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  const res = await req.attach("file", Buffer.isBuffer(content) ? content : Buffer.from(content), filename);
  return { status: res.status, body: res.body };
}

export async function getDocument(u: TestUser, id: string): Promise<DocumentDto> {
  const res = await get(u, `/api/documents/${id}`);
  if (res.status !== 200) throw new Error(`get document: ${res.status}`);
  return res.body.document as DocumentDto;
}

export async function newConversation(u: TestUser, documentIds?: string[]): Promise<string> {
  const res = await post(u, "/api/conversations").send(documentIds ? { documentIds } : {});
  if (res.status !== 201) throw new Error(`create conversation: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.conversation.id as string;
}

/** Asks a question over the SSE endpoint and returns the final stored assistant message. */
export async function ask(u: TestUser, conversationId: string, question: string): Promise<MessageDto> {
  const res = await post(u, `/api/conversations/${conversationId}/messages`)
    .send({ question })
    .buffer(true)
    .parse((r, cb) => {
      let data = "";
      r.setEncoding("utf8");
      r.on("data", (c: string) => (data += c));
      r.on("end", () => cb(null, data));
    });
  if (res.status !== 200) throw new Error(`ask: ${res.status} ${String(res.body)}`);
  const done = String(res.body)
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as { type: string; message?: MessageDto; code?: string })
    .find((e) => e.type === "done" || e.type === "error");
  if (!done || done.type !== "done" || !done.message) throw new Error(`ask: no answer (${JSON.stringify(done)})`);
  return done.message;
}

/**
 * Superuser connection to the test database. It sees past RLS, which is exactly what a
 * "is it really gone?" assertion needs. Never used to act on behalf of a user.
 */
let admin: pg.Pool | undefined;
export function adminDb(): pg.Pool {
  const url = process.env.TEST_ADMIN_DATABASE_URL;
  if (!url) throw new Error("TEST_ADMIN_DATABASE_URL is not set (see vitest.integration.config.ts)");
  return (admin ??= new pg.Pool({ connectionString: url, max: 2 }));
}

export async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await adminDb().query<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, params);
  return Number(rows[0]!.n);
}

export async function closeAll() {
  await admin?.end();
  admin = undefined;
  const { pool } = await import("../../src/db/pool");
  await pool.end().catch(() => undefined);
}
