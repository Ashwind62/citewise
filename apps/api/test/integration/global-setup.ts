/**
 * Creates a fresh `citewise_test` database for the integration suite, never the dev database:
 *   1. drop + create it as the Postgres superuser (MIGRATION_DATABASE_URL from .env, db name swapped)
 *   2. run the real migration runner against it (same SQL as production)
 *   3. grant the least-privilege app role exactly what the Docker init script grants
 * The tests then connect as `app_user`, so Row-Level Security is really enforced.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const API_DIR = path.resolve(import.meta.dirname, "../..");
const TEST_DB = "citewise_test";

function readDotEnv(): Record<string, string> {
  const file = path.resolve(API_DIR, "../../.env");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}

function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export default async function setup() {
  const dotenv = readDotEnv();
  // The config already points TEST_ADMIN_DATABASE_URL at citewise_test; only the server matters here.
  const adminUrl = process.env.TEST_ADMIN_DATABASE_URL || process.env.MIGRATION_DATABASE_URL || dotenv.MIGRATION_DATABASE_URL;
  if (!adminUrl) {
    throw new Error("Integration tests need a Postgres superuser URL: set MIGRATION_DATABASE_URL in .env (see .env.example).");
  }

  const admin = new pg.Client({ connectionString: withDatabase(adminUrl, "postgres") });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    const role = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'app_user'`);
    if (role.rowCount === 0) throw new Error("Role app_user is missing: start the database with docker compose (or the setup script) first.");
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${TEST_DB} TO app_user`);
  } finally {
    await admin.end();
  }

  // The real migration runner, as a child process (it runs on import and exits on failure).
  execFileSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], {
    cwd: API_DIR,
    env: { ...process.env, MIGRATION_DATABASE_URL: withDatabase(adminUrl, TEST_DB) },
    stdio: "pipe",
  });

  rmSync(path.resolve(API_DIR, "data/test-uploads"), { recursive: true, force: true });
}
