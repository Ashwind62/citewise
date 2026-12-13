/**
 * Answer generation with verifiable citations (R1).
 *
 * The model receives retrieved passages as `search_result` blocks with citations enabled.
 * The API then returns, for each piece of answer text, structured citations pointing at the
 * exact search result and text block it used. We never parse "[3]" out of free text and never
 * let the model name its own sources — a citation can only reference a passage we retrieved.
 *
 * Streaming: text deltas pass through a MarkerParser (detects [[NOT_FOUND]] etc. at the start),
 * and after each cited text block we append the citation numbers, e.g. "...30 days. [1]".
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { AnswerStatus } from "@citewise/shared";
import { env } from "../config/env";
import { anthropic, FALLBACK_BETA, ModelRefusalError, supportsServerFallback } from "../providers/claude";
import { ANSWER_SYSTEM, buildUserTurn, MarkerParser, withTableHeader } from "./prompt";
import type { RetrievedChunk } from "./retrieve";

export interface CitationDraft {
  index: number;
  chunk: RetrievedChunk;
  citedText: string;
}

export interface AnswerResult {
  content: string;
  status: AnswerStatus;
  citations: CitationDraft[];
  usage: { inputTokens: number; outputTokens: number } | null;
  truncated: boolean;
}

export const NOT_FOUND_TEXT =
  "I couldn't find this in your documents. Try rephrasing, or check that the document containing the answer has been uploaded and finished processing.";

/** Tracks citations across the streamed answer and numbers them by first appearance. */
export class CitationCollector {
  private readonly byKey = new Map<string, CitationDraft>();
  private pending: number[] = [];

  constructor(private readonly chunks: RetrievedChunk[]) {}

  /** Register one citation from the stream; returns its display number (or null if unmappable). */
  add(searchResultIndex: number, citedText: string): number | null {
    const chunk = this.chunks[searchResultIndex];
    if (!chunk) return null; // can't happen with search_result citations; never trust blindly
    const text = withTableHeader(chunk.content, citedText).trim();
    const key = `${chunk.chunkId}\u0000${text}`;
    let c = this.byKey.get(key);
    if (!c) {
      c = { index: this.byKey.size + 1, chunk, citedText: text };
      this.byKey.set(key, c);
    }
    if (!this.pending.includes(c.index)) this.pending.push(c.index);
    return c.index;
  }

  /** Citation markers for the text block that just ended, e.g. " [1][3]". */
  takeMarkers(): string {
    const markers = this.pending.sort((a, b) => a - b).map((n) => `[${n}]`).join("");
    this.pending = [];
    return markers ? ` ${markers}` : "";
  }

  all(): CitationDraft[] {
    return [...this.byKey.values()].sort((a, b) => a.index - b.index);
  }
}

export function finalStatus(markerStatus: AnswerStatus, citationCount: number): AnswerStatus {
  // A substantive answer with no citation can't be verified by the user: never present it as trusted.
  if (citationCount === 0 && (markerStatus === "answered" || markerStatus === "partial" || markerStatus === "conflict")) {
    return "ungrounded";
  }
  return markerStatus;
}

export async function generateAnswer(opts: {
  chunks: RetrievedChunk[];
  question: string;
  previousQuestions: string[];
  signal: AbortSignal;
  onStatus: (status: AnswerStatus) => void;
  onDelta: (text: string) => void;
}): Promise<AnswerResult> {
  const { chunks, question, previousQuestions, signal, onStatus, onDelta } = opts;

  const parser = new MarkerParser();
  const collector = new CitationCollector(chunks);
  let content = "";
  let statusAnnounced = false;

  const emit = (text: string) => {
    if (!text) return;
    if (!statusAnnounced) {
      statusAnnounced = true;
      onStatus(parser.status);
    }
    content += text;
    onDelta(text);
  };

  const model = env.ANSWER_MODEL;
  const params: Anthropic.Beta.MessageCreateParamsStreaming = {
    model,
    max_tokens: 4000,
    system: ANSWER_SYSTEM,
    messages: [{ role: "user", content: buildUserTurn(chunks, question, previousQuestions) }],
    output_config: { effort: "low" },
    stream: true,
    ...(supportsServerFallback(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  };

  const stream = anthropic.beta.messages.stream(params, { signal });
  let inTextBlock = false;

  for await (const event of stream) {
    switch (event.type) {
      case "content_block_start":
        inTextBlock = event.content_block.type === "text";
        break;
      case "content_block_delta":
        if (event.delta.type === "text_delta") {
          emit(parser.push(event.delta.text));
        } else if (event.delta.type === "citations_delta" && event.delta.citation.type === "search_result_location") {
          collector.add(event.delta.citation.search_result_index, event.delta.citation.cited_text);
        }
        break;
      case "content_block_stop":
        if (inTextBlock) emit(parser.push(collector.takeMarkers()));
        inTextBlock = false;
        break;
      default:
        break;
    }
  }
  emit(parser.flush());

  const final = await stream.finalMessage();
  if (final.stop_reason === "refusal") throw new ModelRefusalError();

  const truncated = final.stop_reason === "max_tokens";
  if (truncated) emit("\n\n(The answer was cut short. Ask a narrower question for the rest.)");

  const citations = collector.all();
  let status = finalStatus(parser.status, citations.length);
  if (!content.trim()) {
    content = NOT_FOUND_TEXT;
    status = "not_found";
  }
  if (!statusAnnounced) onStatus(status);

  return {
    content: content.trim(),
    status,
    citations,
    usage: { inputTokens: final.usage.input_tokens, outputTokens: final.usage.output_tokens },
    truncated,
  };
}
