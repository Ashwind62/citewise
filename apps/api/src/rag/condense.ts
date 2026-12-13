import { env } from "../config/env";
import { logger } from "../lib/logger";
import { complete } from "../providers/claude";
import { condenseOffline } from "../providers/offline";

const SYSTEM = `You rewrite a follow-up question into a standalone search query.

Given the user's earlier questions and their latest question, output ONE self-contained question that
includes any names, documents, sections or subjects the latest question refers to implicitly
("it", "that clause", "and for contractors?"). Keep the user's wording where possible.
Output only the rewritten question. If the latest question is already standalone, output it unchanged.`;

/**
 * Follow-ups like "and for part-time staff?" retrieve nothing on their own.
 *
 * Only the user's PREVIOUS QUESTIONS are used — never earlier answers. Earlier answers may quote
 * a document version that has since been replaced (R3) or deleted (R6); feeding them back in
 * would let old content leak into new answers.
 */
export async function condenseQuestion(previousQuestions: string[], question: string): Promise<string> {
  if (previousQuestions.length === 0) return question;
  if (env.offlineDemo) return condenseOffline(previousQuestions, question);
  try {
    const history = previousQuestions.slice(-4).map((q, i) => `${i + 1}. ${q}`).join("\n");
    const rewritten = await complete({
      model: env.FAST_MODEL,
      system: SYSTEM,
      maxTokens: 300,
      effort: "low",
      content: `Earlier questions:\n${history}\n\nLatest question: ${question}`,
    });
    const clean = rewritten.replace(/^["'\s]+|["'\s]+$/g, "");
    return clean.length > 0 && clean.length <= 1000 ? clean : question;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "condense failed; using raw question");
    return question;
  }
}
