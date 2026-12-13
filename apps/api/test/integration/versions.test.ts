/**
 * R3 "A new version replaces the old one": the moment v2 is ready, answers come from v2 only,
 * v1's passages are gone from the index, and old answers are marked as citing an outdated version.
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

import { ask, closeAll, count, get, getDocument, newConversation, newUser, upload, type TestUser } from "./helpers";

const v1 = `# Leave policy\n\nFull-time employees receive 24 days of paid annual leave per year.\n\nUnused leave may not be carried over.`;
const v2 = `# Leave policy\n\nFull-time employees receive 26 days of paid annual leave per year.\n\nUp to 5 unused days may be carried over.`;

let user: TestUser;
let docId: string;
let conv: string;

beforeAll(async () => {
  user = await newUser("versions");
  const up = await upload(user, "Leave policy.md", v1);
  expect(up.status).toBe(201);
  docId = up.body.document!.id;
  conv = await newConversation(user);
});

afterAll(closeAll);

describe("uploading a new version", () => {
  let oldAnswerId: string;

  it("v1 answers with 24 days", async () => {
    const a = await ask(user, conv, "How many days of annual leave do employees get?");
    expect(a.status).toBe("answered");
    expect(a.content).toContain("24 days");
    expect(a.citations[0]!.versionNumber).toBe(1);
    oldAnswerId = a.id;
  });

  it("replaces it: answers now come from v2 only", async () => {
    const up = await upload(user, "Leave policy (2026).md", v2, { documentId: docId });
    expect(up.status).toBe(201);
    const doc = await getDocument(user, docId);
    expect(doc.currentVersion?.versionNumber).toBe(2);
    expect(doc.pendingVersion).toBeNull();

    const a = await ask(user, conv, "How many days of annual leave do employees get?");
    expect(a.status).toBe("answered");
    expect(a.content).toContain("26 days");
    expect(a.content).not.toContain("24 days");
    expect(a.citations.every((c) => c.versionNumber === 2 && !c.superseded)).toBe(true);
  });

  it("removes v1's passages from the index in the same swap", async () => {
    const current = await count(`SELECT 1 FROM chunks WHERE document_id = $1 AND version_id IN (SELECT current_version_id FROM documents WHERE id = $1)`, [docId]);
    const stale = await count(`SELECT 1 FROM chunks c JOIN documents d ON d.id = c.document_id WHERE d.id = $1 AND c.version_id <> d.current_version_id`, [docId]);
    expect(current).toBeGreaterThan(0);
    expect(stale).toBe(0);
  });

  it("keeps the old answer in history, but marks its citation as outdated", async () => {
    const res = await get(user, `/api/conversations/${conv}`);
    const old = res.body.messages.find((m: { id: string }) => m.id === oldAnswerId);
    expect(old.content).toContain("24 days");
    expect(old.citations[0].superseded).toBe(true);
  });

  it("refuses an identical re-upload instead of creating a pointless version", async () => {
    const up = await upload(user, "Leave policy.md", v2, { documentId: docId });
    expect(up.status).toBe(409);
    expect(up.body.error?.code).toBe("IDENTICAL_VERSION");
  });

  it("asks instead of guessing when a new upload has the same name as an existing document", async () => {
    const up = await upload(user, "Leave policy.md", "# Leave policy\n\nSomething else entirely.");
    expect(up.status).toBe(409);
    expect((up.body as { possibleDuplicateOf?: { id: string } }).possibleDuplicateOf?.id).toBe(docId);

    const both = await upload(user, "Leave policy.md", "# Leave policy\n\nSomething else entirely.", { confirmNew: "true" });
    expect(both.status).toBe(201);
    expect(both.body.document!.id).not.toBe(docId);
  });
});
