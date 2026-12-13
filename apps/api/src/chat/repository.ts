import type { AnswerStatus, CitationDto, ConversationDto, MessageDto } from "@citewise/shared";
import type { UserTx } from "../db/pool";
import type { CitationDraft } from "../rag/answer";

interface ConversationRow {
  id: string;
  title: string;
  document_ids: string[] | null;
  created_at: Date;
  updated_at: Date;
}

const toConversationDto = (c: ConversationRow): ConversationDto => ({
  id: c.id,
  title: c.title,
  documentIds: c.document_ids,
  createdAt: c.created_at.toISOString(),
  updatedAt: c.updated_at.toISOString(),
});

export async function listConversations(tx: UserTx): Promise<ConversationDto[]> {
  const { rows } = await tx.query<ConversationRow>(`SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 200`);
  return rows.map(toConversationDto);
}

export async function getConversation(tx: UserTx, id: string): Promise<ConversationDto | null> {
  const row = (await tx.query<ConversationRow>(`SELECT * FROM conversations WHERE id = $1`, [id])).rows[0];
  return row ? toConversationDto(row) : null;
}

export async function createConversation(tx: UserTx, documentIds: string[] | null): Promise<ConversationDto> {
  const { rows } = await tx.query<ConversationRow>(
    `INSERT INTO conversations (user_id, document_ids) VALUES ($1, $2) RETURNING *`,
    [tx.userId, documentIds],
  );
  return toConversationDto(rows[0]!);
}

/** Of the given ids, those that exist and belong to the caller (RLS). */
export async function ownedDocumentIds(tx: UserTx, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM documents WHERE id = ANY($1::uuid[])`, [ids]);
  return rows.map((r) => r.id);
}

export async function countReadyDocuments(tx: UserTx): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM documents d JOIN document_versions v ON v.id = d.current_version_id WHERE v.status = 'ready'`,
  );
  return rows[0]!.n;
}

export async function previousQuestions(tx: UserTx, conversationId: string): Promise<string[]> {
  const { rows } = await tx.query<{ content: string }>(
    `SELECT content FROM messages WHERE conversation_id = $1 AND role = 'user' ORDER BY created_at DESC LIMIT 4`,
    [conversationId],
  );
  return rows.map((r) => r.content).reverse();
}

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  answer_status: AnswerStatus | null;
  created_at: Date;
}

interface CitationRow {
  message_id: string;
  ordinal: number;
  document_id: string;
  title: string;
  version_number: number;
  page: number | null;
  section: string | null;
  cited_text: string;
  superseded: boolean;
  transcribed: boolean;
}

const toCitationDto = (c: CitationRow): CitationDto => ({
  index: c.ordinal,
  documentId: c.document_id,
  documentTitle: c.title,
  versionNumber: c.version_number,
  page: c.page,
  section: c.section,
  citedText: c.cited_text,
  superseded: c.superseded,
  transcribed: c.transcribed,
});

async function citationsFor(tx: UserTx, messageIds: string[]): Promise<Map<string, CitationDto[]>> {
  const map = new Map<string, CitationDto[]>();
  if (messageIds.length === 0) return map;
  const { rows } = await tx.query<CitationRow>(
    `SELECT c.message_id, c.ordinal, c.document_id, d.title, v.version_number, c.page, c.section, c.cited_text,
            c.superseded, c.transcribed
       FROM citations c
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id
      WHERE c.message_id = ANY($1::uuid[])
      ORDER BY c.ordinal`,
    [messageIds],
  );
  for (const r of rows) {
    const list = map.get(r.message_id) ?? [];
    list.push(toCitationDto(r));
    map.set(r.message_id, list);
  }
  return map;
}

export async function listMessages(tx: UserTx, conversationId: string): Promise<MessageDto[]> {
  const { rows } = await tx.query<MessageRow>(
    `SELECT id, role, content, answer_status, created_at FROM messages WHERE conversation_id = $1 ORDER BY created_at, role DESC`,
    [conversationId],
  );
  const cites = await citationsFor(tx, rows.filter((r) => r.role === "assistant").map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    content: r.content,
    status: r.answer_status,
    citations: cites.get(r.id) ?? [],
    createdAt: r.created_at.toISOString(),
  }));
}

export async function insertUserMessage(tx: UserTx, conversationId: string, question: string): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3) RETURNING id`,
    [conversationId, tx.userId, question],
  );
  // First question names the conversation.
  await tx.query(
    `UPDATE conversations
        SET updated_at = now(),
            title = CASE WHEN title = 'New conversation' THEN left($2, 80) ELSE title END
      WHERE id = $1`,
    [conversationId, question.replace(/\s+/g, " ").trim()],
  );
  return rows[0]!.id;
}

/**
 * Persists the answer and its citations. If a cited document was deleted while the answer was
 * being generated, the answer is stored redacted instead (R6) — nothing derived from a deleted
 * document may be saved.
 */
export async function insertAssistantMessage(
  tx: UserTx,
  conversationId: string,
  answer: { content: string; status: AnswerStatus; citations: CitationDraft[]; trace: unknown },
): Promise<MessageDto> {
  const citedDocs = [...new Set(answer.citations.map((c) => c.chunk.documentId))];
  // Lock the cited documents so a concurrent delete waits for us (and then redacts this answer).
  const live = citedDocs.length
    ? (await tx.query<{ id: string }>(`SELECT id FROM documents WHERE id = ANY($1::uuid[]) FOR SHARE`, [citedDocs])).rows.map(
        (r) => r.id,
      )
    : [];
  const sourceDeleted = live.length !== citedDocs.length;

  const status: AnswerStatus = sourceDeleted ? "redacted" : answer.status;
  const content = sourceDeleted ? "This answer was removed because a document it used was deleted." : answer.content;

  const { rows } = await tx.query<{ id: string; created_at: Date }>(
    `INSERT INTO messages (conversation_id, user_id, role, content, answer_status, trace)
     VALUES ($1, $2, 'assistant', $3, $4, $5) RETURNING id, created_at`,
    [conversationId, tx.userId, content, status, JSON.stringify(answer.trace)],
  );
  const message = rows[0]!;

  if (!sourceDeleted) {
    for (const c of answer.citations) {
      await tx.query(
        // If a newer version became current while this answer streamed, the chunk is already gone:
        // keep the citation (its text snapshot) but mark it superseded rather than failing.
        `INSERT INTO citations (message_id, user_id, document_id, version_id, chunk_id, ordinal, page, section,
                                cited_text, transcribed, superseded)
         VALUES ($1, $2, $3, $4, (SELECT id FROM chunks WHERE id = $5), $6, $7, $8, $9, $10,
                 NOT EXISTS (SELECT 1 FROM documents WHERE id = $3 AND current_version_id = $4))`,
        [
          message.id,
          tx.userId,
          c.chunk.documentId,
          c.chunk.versionId,
          c.chunk.chunkId,
          c.index,
          c.chunk.pageStart,
          c.chunk.headingPath.length ? c.chunk.headingPath.join(" > ") : null,
          c.citedText,
          c.chunk.kind === "transcribed",
        ],
      );
    }
  }
  await tx.query(`UPDATE conversations SET updated_at = now() WHERE id = $1`, [conversationId]);

  const cites = sourceDeleted ? [] : (await citationsFor(tx, [message.id])).get(message.id) ?? [];
  return {
    id: message.id,
    role: "assistant",
    content,
    status,
    citations: cites,
    createdAt: message.created_at.toISOString(),
  };
}
