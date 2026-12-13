/**
 * R6 "Delete means gone": the file, every version, every chunk/embedding, every citation, and
 * the text of answers that quoted it. Including when ingestion is still running.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** Lets a test hold ingestion back, or act in the middle of it. */
const hooks = vi.hoisted(() => ({
  hold: false,
  held: [] as import("../../src/jobs/queue").IngestJob[],
  duringEmbedding: null as null | (() => Promise<void>),
}));

vi.mock("../../src/jobs/queue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/jobs/queue")>();
  return {
    ...actual,
    enqueueIngest: async (job: import("../../src/jobs/queue").IngestJob) => {
      if (hooks.hold) {
        hooks.held.push(job);
        return;
      }
      const { runIngestion } = await import("../../src/ingestion/pipeline");
      await runIngestion(job);
    },
  };
});

vi.mock("../../src/providers/voyage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/providers/voyage")>();
  return {
    ...actual,
    embed: async (...args: Parameters<typeof actual.embed>) => {
      const hook = hooks.duringEmbedding;
      if (hook && args[1] === "document") {
        hooks.duringEmbedding = null;
        await hook();
      }
      return actual.embed(...args);
    },
  };
});

import { runIngestion } from "../../src/ingestion/pipeline";
import { PASSWORD, ask, closeAll, count, del, get, newConversation, newUser, upload, type TestUser } from "./helpers";

const STORAGE_ROOT = path.resolve(import.meta.dirname, "../../data/test-uploads");
const POLICY = `# Expenses\n\nHotel stays are reimbursed up to 180 euros per night.\n\nMeals are reimbursed up to 45 euros per day.`;

let user: TestUser;

beforeAll(async () => {
  user = await newUser("delete");
});

afterAll(closeAll);

const rowsFor = async (docId: string) => ({
  documents: await count(`SELECT 1 FROM documents WHERE id = $1`, [docId]),
  versions: await count(`SELECT 1 FROM document_versions WHERE document_id = $1`, [docId]),
  chunks: await count(`SELECT 1 FROM chunks WHERE document_id = $1`, [docId]),
  citations: await count(`SELECT 1 FROM citations WHERE document_id = $1`, [docId]),
});

describe("deleting a document", () => {
  it("removes the file, versions, chunks and citations, and redacts answers that quoted it", async () => {
    const up = await upload(user, "Expenses.md", POLICY);
    const docId = up.body.document!.id;
    const conv = await newConversation(user);
    const quoted = await ask(user, conv, "What is the hotel limit per night?");
    const unrelated = await ask(user, conv, "What is the capital of France?");
    expect(quoted.status).toBe("answered");
    expect(unrelated.status).toBe("not_found");
    expect(await rowsFor(docId)).toMatchObject({ documents: 1, versions: 1 });
    expect(existsSync(path.join(STORAGE_ROOT, user.id, docId))).toBe(true);

    expect((await del(user, `/api/documents/${docId}`)).status).toBe(204);

    expect(await rowsFor(docId)).toEqual({ documents: 0, versions: 0, chunks: 0, citations: 0 });
    expect(existsSync(path.join(STORAGE_ROOT, user.id, docId))).toBe(false);
    expect((await get(user, `/api/documents/${docId}`)).status).toBe(404);

    const { messages } = (await get(user, `/api/conversations/${conv}`)).body as {
      messages: { id: string; status: string; content: string; citations: unknown[] }[];
    };
    const redacted = messages.find((m) => m.id === quoted.id)!;
    expect(redacted.status).toBe("redacted");
    expect(redacted.content).not.toContain("180");
    expect(redacted.citations).toEqual([]);
    // Answers that never used the document are left alone.
    expect(messages.find((m) => m.id === unrelated.id)!.status).toBe("not_found");
    // The derived text is gone from the database too, not just hidden by the API.
    expect(await count(`SELECT 1 FROM messages WHERE id = $1 AND content LIKE '%180%'`, [quoted.id])).toBe(0);
  });

  it("an ingestion job for a document deleted before it ran does nothing", async () => {
    hooks.hold = true;
    const up = await upload(user, "Queued.md", POLICY.replace("180", "190"));
    hooks.hold = false;
    const job = hooks.held.pop()!;
    expect((await del(user, `/api/documents/${job.documentId}`)).status).toBe(204);

    expect(await runIngestion(job)).toBe("skipped");
    expect(await rowsFor(up.body.document!.id)).toEqual({ documents: 0, versions: 0, chunks: 0, citations: 0 });
  });

  it("a document deleted WHILE it is being ingested leaves no chunks behind", async () => {
    let docId = "";
    hooks.hold = true;
    const up = await upload(user, "Racing.md", POLICY.replace("180", "200"));
    hooks.hold = false;
    docId = up.body.document!.id;
    const job = hooks.held.pop()!;

    // Parsing and chunking are done; delete the document just before the embeddings are written.
    hooks.duringEmbedding = async () => {
      expect((await del(user, `/api/documents/${docId}`)).status).toBe(204);
    };
    const outcome = await runIngestion(job);

    expect(outcome).toBe("discarded");
    expect(await rowsFor(docId)).toEqual({ documents: 0, versions: 0, chunks: 0, citations: 0 });
    expect(existsSync(path.join(STORAGE_ROOT, user.id, docId))).toBe(false);
  });
});

describe("deleting the account", () => {
  it("removes every row the user owned and all their files", async () => {
    const victim = await newUser("leaver");
    const up = await upload(victim, "Mine.md", POLICY);
    const conv = await newConversation(victim);
    await ask(victim, conv, "What is the meal limit per day?");

    const res = await victim.agent
      .delete("/api/auth/account")
      .set("Origin", "http://localhost:3000")
      .set("X-Forwarded-For", victim.ip)
      .send({ password: PASSWORD });
    expect(res.status).toBe(204);

    for (const t of ["users", "sessions", "documents", "document_versions", "chunks", "conversations", "messages", "citations"]) {
      const col = t === "users" ? "id" : "user_id";
      expect({ table: t, rows: await count(`SELECT 1 FROM ${t} WHERE ${col} = $1`, [victim.id]) }).toEqual({ table: t, rows: 0 });
    }
    expect(existsSync(path.join(STORAGE_ROOT, victim.id))).toBe(false);
    expect(up.status).toBe(201);
    expect((await get(victim, "/api/documents")).status).toBe(401);
  });
});
