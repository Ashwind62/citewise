import { Router, type Response } from "express";
import { z } from "zod";
import { askQuestionSchema, createConversationSchema, type AnswerStatus, type ChatStreamEvent } from "@citewise/shared";
import { currentUser, requireAuth } from "../auth/middleware";
import { env } from "../config/env";
import { withUser } from "../db/pool";
import { AppError, notFound } from "../lib/errors";
import { logger } from "../lib/logger";
import { chatLimiter } from "../lib/rate-limit";
import { ModelRefusalError } from "../providers/claude";
import { generateAnswer, NOT_FOUND_TEXT, type AnswerResult } from "../rag/answer";
import { generateAnswerOffline } from "../rag/answer-offline";
import { generateAnswerGemini } from "../rag/answer-gemini";
import { condenseQuestion } from "../rag/condense";
import { retrieve } from "../rag/retrieve";
import * as repo from "./repository";

const parseId = (v: unknown) => {
  const r = z.string().uuid().safeParse(v);
  if (!r.success) throw notFound("Conversation");
  return r.data;
};

export const chatRouter = Router();
chatRouter.use(requireAuth);

chatRouter.get("/", async (req, res) => {
  const { userId } = currentUser(req);
  res.json({ conversations: await withUser(userId, repo.listConversations) });
});

chatRouter.post("/", async (req, res) => {
  const { userId } = currentUser(req);
  const { documentIds } = createConversationSchema.parse(req.body ?? {});
  const conversation = await withUser(userId, async (tx) => {
    let scope: string[] | null = null;
    if (documentIds && documentIds.length > 0) {
      const owned = await repo.ownedDocumentIds(tx, documentIds);
      if (owned.length !== new Set(documentIds).size) throw notFound("Document");
      scope = owned;
    }
    return repo.createConversation(tx, scope);
  });
  res.status(201).json({ conversation });
});

chatRouter.get("/:id", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const result = await withUser(userId, async (tx) => {
    const conversation = await repo.getConversation(tx, id);
    return conversation ? { conversation, messages: await repo.listMessages(tx, id) } : null;
  });
  if (!result) throw notFound("Conversation");
  res.json(result);
});

chatRouter.delete("/:id", async (req, res) => {
  const { userId } = currentUser(req);
  const id = parseId(req.params.id);
  const deleted = await withUser(userId, async (tx) => (await tx.query(`DELETE FROM conversations WHERE id = $1`, [id])).rowCount);
  if (!deleted) throw notFound("Conversation");
  res.status(204).end();
});

function openEventStream(res: Response) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // tell proxies not to buffer
  res.flushHeaders();
  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  return {
    send: (event: ChatStreamEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`),
    close: () => {
      clearInterval(heartbeat);
      res.end();
    },
  };
}

/**
 * Ask a question; the answer streams back as Server-Sent Events.
 *   status -> delta* -> done   (or error)
 */
chatRouter.post("/:id/messages", chatLimiter, async (req, res) => {
  const { userId } = currentUser(req);
  const conversationId = parseId(req.params.id);
  const { question } = askQuestionSchema.parse(req.body);

  // Validate and record the question BEFORE opening the stream, so errors are normal JSON.
  const setup = await withUser(userId, async (tx) => {
    const conversation = await repo.getConversation(tx, conversationId);
    if (!conversation) throw notFound("Conversation");
    const readyCount = await repo.countReadyDocuments(tx);
    const history = await repo.previousQuestions(tx, conversationId);
    const userMessageId = await repo.insertUserMessage(tx, conversationId, question);
    return { conversation, readyCount, history, userMessageId };
  });

  const abort = new AbortController();
  // `close` on the response fires when the client goes away before we finished.
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  const sse = openEventStream(res);
  const started = Date.now();
  try {
    let answer: AnswerResult;
    let trace: Record<string, unknown>;

    if (setup.readyCount === 0) {
      answer = {
        content: "You don't have any processed documents yet. Upload a document and wait until it shows as ready, then ask again.",
        status: "not_found",
        citations: [],
        usage: null,
        truncated: false,
      };
      trace = { reason: "no_ready_documents" };
      sse.send({ type: "status", status: answer.status });
      sse.send({ type: "delta", text: answer.content });
    } else {
      const searchQuery = await condenseQuestion(setup.history, question);
      const retrieval = await withUser(userId, (tx) => retrieve(tx, searchQuery, setup.conversation.documentIds));
      trace = {
        // IDs and numbers only — never question or passage text (R2).
        condensed: searchQuery !== question,
        candidates: retrieval.candidateCount,
        topRelevance: Number(retrieval.topRelevance.toFixed(4)),
        gated: retrieval.gated,
        chunks: retrieval.chunks.map((c) => ({ id: c.chunkId, relevance: Number(c.relevance.toFixed(4)) })),
      };

      if (retrieval.gated || retrieval.chunks.length === 0) {
        // R1: not enough evidence — answer honestly WITHOUT calling the model.
        answer = { content: NOT_FOUND_TEXT, status: "not_found", citations: [], usage: null, truncated: false };
        sse.send({ type: "status", status: "not_found" });
        sse.send({ type: "delta", text: NOT_FOUND_TEXT });
      } else {
        const streamTo = {
          onStatus: (status: AnswerStatus) => sse.send({ type: "status", status }),
          onDelta: (text: string) => sse.send({ type: "delta", text }),
        };
        answer = env.offlineDemo
          ? await generateAnswerOffline({ chunks: retrieval.chunks, question: searchQuery, signal: abort.signal, ...streamTo })
          : env.aiProvider === "gemini"
            ? await generateAnswerGemini({
                chunks: retrieval.chunks,
                question: searchQuery,
                previousQuestions: setup.history,
                signal: abort.signal,
                ...streamTo,
              })
            : await generateAnswer({
              chunks: retrieval.chunks,
              question: searchQuery,
              previousQuestions: setup.history,
              signal: abort.signal,
              ...streamTo,
            });
        trace.model = env.offlineDemo
          ? "offline-extractive"
          : env.aiProvider === "gemini"
            ? env.GEMINI_ANSWER_MODEL
            : env.ANSWER_MODEL;
        trace.usage = answer.usage;
        trace.truncated = answer.truncated;
      }
    }
    trace.latencyMs = Date.now() - started;

    if (abort.signal.aborted) throw new Error("client disconnected");

    const message = await withUser(userId, (tx) =>
      repo.insertAssistantMessage(tx, conversationId, { ...answer, trace }),
    );
    sse.send({ type: "citations", citations: message.citations });
    sse.send({ type: "done", message });
    logger.info({ conversationId, status: message.status, citations: message.citations.length, ms: trace.latencyMs }, "answered");
  } catch (err) {
    if (abort.signal.aborted) {
      // The user navigated away: drop the unanswered question so history stays consistent.
      await withUser(userId, (tx) => tx.query(`DELETE FROM messages WHERE id = $1`, [setup.userMessageId])).catch(() => undefined);
      logger.info({ conversationId }, "client aborted answer");
    } else {
      const refused = err instanceof ModelRefusalError;
      logger.error({ err: err instanceof Error ? err.message : String(err), conversationId }, "answer failed");
      sse.send({
        type: "error",
        code: refused ? "REFUSED" : err instanceof AppError ? err.code : "PROVIDER_UNAVAILABLE",
        message: refused
          ? "The AI model declined to answer this question."
          : "Something went wrong while answering. Please try again.",
      });
      await withUser(userId, (tx) => tx.query(`DELETE FROM messages WHERE id = $1`, [setup.userMessageId])).catch(() => undefined);
    }
  } finally {
    sse.close();
  }
});
