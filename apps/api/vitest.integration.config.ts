import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Integration suite: the real Express app, real Postgres (as the RLS-bound app role), real
 * parsers/chunker, offline AI stand-ins. Needs the database running; see README "Tests".
 * Connection settings come from the repo's .env with the database name swapped to
 * `citewise_test`, so the suite never touches development data.
 */
function dotEnv(): Record<string, string> {
  const file = path.resolve(import.meta.dirname, "../../.env");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}

const fromEnv = (key: string) => process.env[key] ?? dotEnv()[key];
const toTestDb = (url: string | undefined) => {
  if (!url) return undefined;
  const u = new URL(url);
  u.pathname = "/citewise_test";
  return u.toString();
};

export default defineConfig({
  test: {
    include: ["test/integration/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/integration/global-setup.ts"],
    env: {
      NODE_ENV: "test",
      AI_MODE: "offline",
      LOG_LEVEL: "silent",
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        toTestDb(fromEnv("DATABASE_URL")) ??
        "postgres://app_user:app_dev_password@localhost:5432/citewise_test",
      // Superuser connection, used only by assertions that must see past RLS ("is it really gone?").
      TEST_ADMIN_DATABASE_URL: toTestDb(fromEnv("TEST_ADMIN_DATABASE_URL") ?? fromEnv("MIGRATION_DATABASE_URL")) ?? "",
      STORAGE_DIR: "./data/test-uploads",
      WEB_ORIGIN: "http://localhost:3000",
    },
    // One database, shared: run files one after another.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
