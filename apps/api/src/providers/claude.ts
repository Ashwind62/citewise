import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config/env";
import { geminiGenerate } from "./gemini";

/**
 * One Anthropic client for the process. The SDK retries 429/5xx itself (maxRetries).
 *
 * Model roles (configured in env, never hard-coded at call sites):
 *  - ANSWER_MODEL: user-facing answers and vision transcription of scanned pages — accuracy matters.
 *  - FAST_MODEL:   summaries, suggested questions, query condensing, injection triage — cheap & fast.
 */
// In offline demo mode the client is never called; the placeholder only keeps the constructor happy.
export const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY ?? "offline-demo-unused", maxRetries: 3 });

/** Server-side refusal fallback (beta). Only the Opus/Sonnet 5.x family supports it. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
export const supportsServerFallback = (model: string) => /^claude-(opus|sonnet|fable)-5/.test(model);

export class ModelRefusalError extends Error {
  constructor() {
    super("The model declined this request");
    this.name = "ModelRefusalError";
  }
}

/** Text of all text blocks in a response. */
export function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** Simple non-streaming completion for short internal tasks. */
export async function complete(opts: {
  model: string;
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[] | string;
  maxTokens: number;
  effort?: "low" | "medium" | "high";
}): Promise<string> {
  if (env.aiProvider === "gemini") {
    // Internal tasks (condense, overview) are text-only; vision is disabled in gemini mode.
    const text =
      typeof opts.content === "string"
        ? opts.content
        : opts.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    const res = await geminiGenerate({ model: env.GEMINI_FAST_MODEL, system: opts.system, text, maxTokens: Math.max(opts.maxTokens, 4000) });
    return res.text;
  }
  const fallback = supportsServerFallback(opts.model);
  const res = await anthropic.beta.messages.create({
    model: opts.model,
    max_tokens: opts.maxTokens,
    system: opts.system,
    messages: [{ role: "user", content: opts.content }],
    output_config: { effort: opts.effort ?? "low" },
    ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  });
  if (res.stop_reason === "refusal") throw new ModelRefusalError();
  return textOf(res.content);
}
