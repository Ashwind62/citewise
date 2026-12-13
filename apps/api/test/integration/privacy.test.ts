/**
 * R2 "My documents are private": nothing Alice uploaded, or derived from it, is visible to Bob,
 * through any endpoint, and Postgres itself refuses to return her rows to his context.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../src/jobs/queue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/jobs/queue")>();
  return {
    ...actual,
    enqueueIngest: async (job: import("../../src/jobs/queue").IngestJob) => {
      const { runIngestion } = await import("../../src/ingestion/pipeline");
      await runIngestion(job);
    },
  };
});

import request from "supertest";
import { withSystem, withUser } from "../../src/db/pool";
import { ORIGIN, ask, closeAll, del, get, getApp, newConversation, newUser, patch, post, upload, type TestUser } from "./helpers";

const SECRET = "Project Bluefin launches on 14 March with a budget of 2.4 million euros.";

let alice: TestUser;
let bob: TestUser;
let docId: string;
let versionId: string;
let aliceConversation: string;

beforeAll(async () => {
  alice = await newUser("alice");
  bob = await newUser("bob");
  const up = await upload(alice, "Bluefin plan.md", `# Bluefin\n\n${SECRET}\n\nThe sponsor is the CFO.`);
  expect(up.status).toBe(201);
  docId = up.body.document!.id;
  versionId = (up.body.document!.currentVersion ?? up.body.document!.pendingVersion)!.id;
  aliceConversation = await newConversation(alice);
  const answer = await ask(alice, aliceConversation, "When does Project Bluefin launch?");
  expect(answer.status).toBe("answered"); // sanity: the data really is there for its owner
});

afterAll(closeAll);

describe("another user cannot see or touch a document", () => {
  it("does not list it", async () => {
    const res = await get(bob, "/api/documents");
    expect(res.status).toBe(200);
    expect(res.body.documents).toEqual([]);
  });

  it.each([
    ["GET", `/api/documents/:id`],
    ["GET", `/api/documents/:id/file`],
    ["PATCH", `/api/documents/:id`],
    ["DELETE", `/api/documents/:id`],
    ["POST", `/api/documents/:id/versions/:v/retry`],
  ])("%s %s is 404 (not 403: existence is not revealed)", async (method, path) => {
    const url = path.replace(":id", docId).replace(":v", versionId);
    const res =
      method === "GET"
        ? await get(bob, url)
        : method === "PATCH"
          ? await patch(bob, url).send({ title: "pwned" })
          : method === "DELETE"
            ? await del(bob, url)
            : await post(bob, url);
    expect(res.status).toBe(404);
  });

  it("returns the same 404 for a document id that never existed", async () => {
    const res = await get(bob, "/api/documents/00000000-0000-4000-8000-000000000000");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe((await get(bob, `/api/documents/${docId}`)).body.error.code);
  });

  it("cannot upload a 'new version' into it", async () => {
    const res = await upload(bob, "Bluefin plan.md", "# Bluefin\n\nReplaced by Bob.", { documentId: docId });
    expect(res.status).toBe(404);
  });

  it("cannot scope a conversation to it", async () => {
    const res = await post(bob, "/api/conversations").send({ documentIds: [docId] });
    expect(res.status).toBe(404);
  });

  it("its content never reaches another user's answers", async () => {
    const conv = await newConversation(bob);
    const answer = await ask(bob, conv, "When does Project Bluefin launch and what is its budget?");
    expect(answer.status).toBe("not_found");
    expect(answer.citations).toEqual([]);
    expect(answer.content).not.toContain("March");
  });

  it("the owner's document is unchanged after all of that", async () => {
    const res = await get(alice, `/api/documents/${docId}`);
    expect(res.status).toBe(200);
    expect(res.body.document.title).toBe("Bluefin plan");
  });
});

describe("another user cannot see or touch a conversation", () => {
  it("does not list it, cannot read it, post to it or delete it", async () => {
    expect((await get(bob, "/api/conversations")).body.conversations.map((c: { id: string }) => c.id)).not.toContain(aliceConversation);
    expect((await get(bob, `/api/conversations/${aliceConversation}`)).status).toBe(404);
    expect((await post(bob, `/api/conversations/${aliceConversation}/messages`).send({ question: "hi" })).status).toBe(404);
    expect((await del(bob, `/api/conversations/${aliceConversation}`)).status).toBe(404);
    expect((await get(alice, `/api/conversations/${aliceConversation}`)).status).toBe(200);
  });
});

describe("the database enforces it, not just the routes (RLS)", () => {
  it("in Bob's context every user table returns zero of Alice's rows", async () => {
    const rows = await withUser(bob.id, async (tx) => {
      const out: Record<string, number> = {};
      for (const t of ["documents", "document_versions", "chunks", "conversations", "messages", "citations"]) {
        out[t] = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t} WHERE user_id = $1`, [alice.id])).rows[0]!.n);
      }
      return out;
    });
    expect(rows).toEqual({ documents: 0, document_versions: 0, chunks: 0, conversations: 0, messages: 0, citations: 0 });
  });

  it("with no user context at all (a forgotten withUser) user tables are empty", async () => {
    const n = await withSystem(async (tx) => Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM chunks`)).rows[0]!.n));
    expect(n).toBe(0);
  });

  it("Bob's context cannot write a row that claims to be Alice's", async () => {
    await expect(
      withUser(bob.id, (tx) => tx.query(`INSERT INTO documents (user_id, title) VALUES ($1, 'forged')`, [alice.id])),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("requests without a session or from another site", () => {
  it("are rejected", async () => {
    const anon = request(getApp());
    expect((await anon.get("/api/documents")).status).toBe(401);
    expect((await anon.get(`/api/documents/${docId}`)).status).toBe(401);
    // A logged-in browser tricked by another site: the Origin check stops it.
    const csrf = await alice.agent.delete(`/api/documents/${docId}`).set("Origin", "https://evil.example").set("X-Forwarded-For", alice.ip);
    expect(csrf.status).toBe(403);
    expect((await get(alice, `/api/documents/${docId}`)).status).toBe(200);
    expect(ORIGIN).toBe("http://localhost:3000");
  });
});
