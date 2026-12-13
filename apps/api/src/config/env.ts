import { z } from "zod";

/**
 * All configuration is read once, validated, and frozen at startup.
 * A missing or malformed variable stops the process with a message naming it —
 * never a confusing failure on the first request.
 */
const boolFromString = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  COOKIE_SECURE: boolFromString,
  STORAGE_DIR: z.string().min(1).default("./data/uploads"),

  DATABASE_URL: z.string().url(),
  MIGRATION_DATABASE_URL: z.string().url().optional(),

  /**
   * live    – Claude + Voyage; both keys required.
   * gemini  – Google Gemini for embeddings and answers (has a free tier). See README: on the
   *           free tier Google may use prompts to improve its products, so use sample documents.
   * offline – local keyword stand-ins, for demos without keys. Clearly labelled in the UI.
   * auto    – live when the Claude + Voyage keys are set, else gemini when its key is set, else offline.
   */
  AI_MODE: z.enum(["auto", "live", "gemini", "offline"]).default("auto"),
  GEMINI_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
  // Measured on a free key (2026-12): flash-lite answers in 2-7 s; "flash" took 45-55 s and
  // often returned 503 (overloaded). Citations are verified either way.
  GEMINI_ANSWER_MODEL: z.string().default("gemini-flash-lite-latest"),
  GEMINI_FAST_MODEL: z.string().default("gemini-flash-lite-latest"),
  GEMINI_EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  ANTHROPIC_API_KEY: z.string().trim().optional().transform((v) => v || undefined),
  VOYAGE_API_KEY: z.string().trim().optional().transform((v) => v || undefined),

  ANSWER_MODEL: z.string().default("claude-opus-5-5"),
  FAST_MODEL: z.string().default("claude-haiku-5-5"),
  EMBEDDING_MODEL: z.string().default("voyage-3.5"),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(1024),
  RERANK_MODEL: z.string().default("rerank-2.5"),

  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PAGES: z.coerce.number().int().positive().default(500),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(50),
  MAX_VISION_PAGES_PER_DOC: z.coerce.number().int().nonnegative().default(40),
  RETRIEVAL_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.3),
});

export type Env = z.infer<typeof envSchema> & {
  /** True when AI calls are replaced by the local stand-ins in providers/offline.ts. */
  offlineDemo: boolean;
  /** Which provider serves embeddings and answers. */
  aiProvider: "claude" | "gemini" | "offline";
};

function loadEnv(): Env {
  // Tests inject fake provider keys so the suite never needs (or leaks) real ones.
  const source =
    process.env.NODE_ENV === "test"
      ? { ANTHROPIC_API_KEY: "test", VOYAGE_API_KEY: "test", ...process.env }
      : process.env;

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    // eslint-disable-next-line no-console
    console.error(`\nInvalid configuration. Fix these environment variables:\n${problems}\n`);
    process.exit(1);
  }
  const cfg = parsed.data;
  const haveKeys = !!cfg.ANTHROPIC_API_KEY && !!cfg.VOYAGE_API_KEY;
  if (cfg.AI_MODE === "live" && !haveKeys) {
    // eslint-disable-next-line no-console
    console.error("\nAI_MODE=live needs ANTHROPIC_API_KEY and VOYAGE_API_KEY (see .env.example).\n");
    process.exit(1);
  }
  if (cfg.AI_MODE === "gemini" && !cfg.GEMINI_API_KEY) {
    // eslint-disable-next-line no-console
    console.error("\nAI_MODE=gemini needs GEMINI_API_KEY (see .env.example).\n");
    process.exit(1);
  }
  const aiProvider: Env["aiProvider"] =
    cfg.AI_MODE === "live" || (cfg.AI_MODE === "auto" && haveKeys)
      ? "claude"
      : cfg.AI_MODE === "gemini" || (cfg.AI_MODE === "auto" && cfg.GEMINI_API_KEY)
        ? "gemini"
        : "offline";
  return Object.freeze({ ...cfg, offlineDemo: aiProvider === "offline", aiProvider });
}

export const env = loadEnv();
