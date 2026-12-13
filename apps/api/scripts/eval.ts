/**
 * Answer-quality evaluation: `pnpm eval`
 *
 * Talks to a RUNNING Citewise over HTTP (local dev, Docker, live or offline mode), exactly like a
 * user would: signs up a throwaway account, uploads the eval document, waits for it to be ready,
 * asks every question, scores the answers, writes a JSON report to evals/results/, and deletes the
 * account (which deletes everything it created).
 *
 * Scores, per case and overall:
 *   status   the answer state is one the case accepts (answered / partial / not_found ...)
 *   content  for answered cases, the expected fact appears in the answer
 *   page     a citation points at the expected page
 *   grounded every answered/partial answer has at least one citation
 * "Abstention" = the not-found cases; a wrong answer there is the worst failure (R1).
 *
 *   EVAL_BASE_URL   default http://localhost:3000   (the web origin; /api is proxied)
 *   EVAL_SET        default evals/handbook.json
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface Case {
  id: string;
  question: string;
  accept: string[];
  mustContain?: string[];
  page?: number;
  followUp?: boolean;
}
interface EvalSet {
  document: string;
  cases: Case[];
}
interface Citation {
  page: number | null;
  citedText: string;
}
interface Message {
  status: string;
  content: string;
  citations: Citation[];
}

const ROOT = path.resolve(import.meta.dirname, "../../..");
const BASE = (process.env.EVAL_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SET_PATH = path.resolve(ROOT, process.env.EVAL_SET ?? "evals/handbook.json");

let cookie = "";
async function api(method: string, url: string, body?: unknown, raw = false): Promise<Response> {
  const headers: Record<string, string> = { Origin: BASE };
  if (cookie) headers.Cookie = cookie;
  let payload: FormData | string | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${url}`, { method, headers, body: payload });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0]!;
  if (!raw && !res.ok && res.status !== 204) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
  return res;
}

async function ask(conversationId: string, question: string): Promise<Message> {
  let res = await api("POST", `/api/conversations/${conversationId}/messages`, { question }, true);
  // The chat endpoint is rate limited per user (cost protection). Wait as told, then retry.
  for (let attempt = 0; res.status === 429 && attempt < 5; attempt++) {
    const wait = Number(res.headers.get("retry-after") ?? "15");
    process.stdout.write(`  (rate limited, waiting ${wait} s)\n`);
    await sleep(wait * 1000);
    waitedMs += wait * 1000;
    res = await api("POST", `/api/conversations/${conversationId}/messages`, { question }, true);
  }
  if (!res.ok) throw new Error(`ask -> ${res.status} ${await res.text()}`);
  const text = await res.text();
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const ev = JSON.parse(line.slice(6)) as { type: string; message?: Message; message_?: string; code?: string };
    if (ev.type === "done" && ev.message) return ev.message;
    if (ev.type === "error") throw new Error(`answer error: ${ev.code}`);
  }
  throw new Error("answer stream ended without a result");
}

/** Time spent waiting out rate limits; excluded from latency. */
let waitedMs = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const set = JSON.parse(readFileSync(SET_PATH, "utf8")) as EvalSet;
  const health = (await (await api("GET", "/api/health")).json()) as { aiMode?: string };
  console.log(`Citewise eval · ${set.cases.length} cases · ${BASE} · AI mode: ${health.aiMode ?? "unknown"}\n`);

  const password = `eval-${randomBytes(12).toString("hex")}`;
  const email = `eval-${randomBytes(4).toString("hex")}@citewise.test`;
  await api("POST", "/api/auth/signup", { email, password });

  try {
    // ---- upload + wait for ingestion
    const file = readFileSync(path.resolve(ROOT, set.document));
    const form = new FormData();
    form.append("file", new Blob([file], { type: "application/pdf" }), path.basename(set.document));
    const up = (await (await api("POST", "/api/documents", form)).json()) as { document: { id: string } };
    const started = Date.now();
    for (;;) {
      const { document } = (await (await api("GET", `/api/documents/${up.document.id}`)).json()) as {
        document: { currentVersion: unknown; pendingVersion: { status: string; errorMessage: string | null } | null };
      };
      if (document.currentVersion) break;
      if (document.pendingVersion?.status === "failed") throw new Error(`ingestion failed: ${document.pendingVersion.errorMessage}`);
      if (Date.now() - started > 300_000) throw new Error("ingestion did not finish within 5 minutes (is the worker running?)");
      await sleep(1000);
    }
    console.log(`document ready in ${((Date.now() - started) / 1000).toFixed(1)} s\n`);

    // ---- ask
    const results = [];
    let conversation = "";
    for (const c of set.cases) {
      if (!c.followUp || !conversation) {
        conversation = ((await (await api("POST", "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
      }
      const t0 = Date.now();
      waitedMs = 0;
      const m = await ask(conversation, c.question);
      const ms = Date.now() - t0 - waitedMs;

      const statusOk = c.accept.includes(m.status);
      const contentOk =
        m.status !== "answered" || !c.mustContain ? null : c.mustContain.every((s) => m.content.includes(s));
      const pageOk = c.page === undefined || m.citations.length === 0 ? null : m.citations.some((x) => x.page === c.page);
      const groundedOk = ["answered", "partial", "conflict"].includes(m.status) ? m.citations.length > 0 : null;
      const pass = statusOk && contentOk !== false && pageOk !== false && groundedOk !== false;
      results.push({ ...c, status: m.status, citations: m.citations.length, statusOk, contentOk, pageOk, groundedOk, pass, ms });

      const mark = (v: boolean | null) => (v === null ? "  -" : v ? " ok" : " NO");
      console.log(
        `${pass ? "PASS" : "FAIL"}  ${c.id.padEnd(18)} ${m.status.padEnd(10)}` +
          ` status${mark(statusOk)}  fact${mark(contentOk)}  page${mark(pageOk)}  cited${mark(groundedOk)}  ${ms} ms`,
      );
    }

    // ---- summary
    const rate = (xs: (boolean | null)[]) => {
      const v = xs.filter((x): x is boolean => x !== null);
      return v.length ? `${v.filter(Boolean).length}/${v.length} (${Math.round((100 * v.filter(Boolean).length) / v.length)}%)` : "n/a";
    };
    const answerable = results.filter((r) => !r.accept.includes("not_found"));
    const absent = results.filter((r) => r.accept.includes("not_found"));
    const summary = {
      aiMode: health.aiMode,
      cases: results.length,
      passed: rate(results.map((r) => r.pass)),
      answerableAnswered: rate(answerable.map((r) => r.status === "answered")),
      factCorrectWhenAnswered: rate(results.map((r) => r.contentOk)),
      citationOnExpectedPage: rate(results.map((r) => r.pageOk)),
      everyAnswerCited: rate(results.map((r) => r.groundedOk)),
      abstainedWhenAbsent: rate(absent.map((r) => r.status === "not_found")),
      wrongAnswersToAbsentQuestions: absent.filter((r) => r.status === "answered").length,
      medianLatencyMs: [...results.map((r) => r.ms)].sort((a, b) => a - b)[Math.floor(results.length / 2)],
    };
    console.log("\n" + Object.entries(summary).map(([k, v]) => `${k.padEnd(30)} ${v}`).join("\n"));

    const outDir = path.resolve(ROOT, "evals/results");
    mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${health.aiMode}.json`);
    writeFileSync(out, JSON.stringify({ summary, results }, null, 2));
    console.log(`\nreport: ${path.relative(ROOT, out)}`);
    if (summary.wrongAnswersToAbsentQuestions > 0) process.exitCode = 1;
  } finally {
    // Deleting the account deletes the document, chunks, conversations and files it created.
    await api("DELETE", "/api/auth/account", { password }, true).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
