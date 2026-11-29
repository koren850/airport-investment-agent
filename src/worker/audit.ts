// The audit log of the live site: one D1 row per question, written after the answer is built and read by the admin page.

import type { AgentEvent } from "../core/index.js";
import { AUDIT_ANSWER_CHARS, AUDIT_COUNT_DAYS, AUDIT_GUARD_NUMBERS, AUDIT_QUESTION_CHARS, AUDIT_ROWS } from "../limits.js";

// The audit log of reviewer questions and answers (D1 table `audit`, migrations/0001_audit.sql and 0002_audit_answers.sql).
/** One question and its answer, as stored. The columns from `answer` on were added by migration 0002. */
export interface AuditRow {
  ts: string;
  email: string;
  question: string;
  lang: string;
  // the provider that answered ("gemini"), or "none" when no model did
  model: string;
  latency_ms: number;
  // how the turn ended: the finish reason, "data_mode", or "error" when ask() threw
  outcome: string;
  // model calls in the answering attempt
  steps: number;
  // the names of the tools called, in order, joined by commas
  tools: string;
  answer: string; // the final text the reader saw
  answered_by: string; // "provider:model", "data" or "none": see answeredBy
  guard: string; // JSON: see guardSummary
  attempts: string; // JSON: the attempts list of the response
  history_len: number; // earlier turns sent with the question; their text is not stored
}

/** Cut by code points, so an emoji is never left as half a pair. */
const cut = (text: string, max: number): string => (text.length <= max ? text : Array.from(text).slice(0, max).join(""));

/**
 * Who wrote the answer the reader saw: the model of the attempt that ended "ok" ("gemini:gemini-3.8-flash"),
 * "data" when no model answered and the reply is the tool data, "none" when it is only a fixed line (an error, nothing to show).
 */
export function answeredBy(body: { model: string; attempts: { model: string; outcome: string }[]; toolResults: unknown[] }): string {
  if (body.model !== "none") return body.attempts.find((a) => a.outcome === "ok")?.model ?? body.model;
  return body.toolResults.length ? "data" : "none";
}

/**
 * The number guard for this question, as JSON. `result` is "passed" when a model's answer was shown (it is only shown after the
 * guard), "blocked" when the guard stopped an answer and no model answer was shown, "not_run" when no answer reached the guard.
 * `flagged` lists the numbers the guard stopped, also for a draft that was rewritten and then passed. `misplaced` (only when
 * there are any) lists what the attribution check flagged in watch mode: numbers next to another airport than their own, which
 * did not block anything.
 */
export function guardSummary(events: AgentEvent[], modelAnswered: boolean): string {
  const all = events.flatMap((e) => (e.type === "guard" && e.blocked ? e.unverified : []));
  const flagged = [...new Set(all)].slice(0, AUDIT_GUARD_NUMBERS).map((n) => cut(n, 40));
  // Numbers the attribution check (watch mode, never blocks) would have flagged in the answer that was sent: kept for review.
  const misplaced = [...new Set(events.flatMap((e) => (e.type === "guard" && !e.blocked ? e.unverified : [])))]
    .slice(0, AUDIT_GUARD_NUMBERS)
    .map((n) => cut(n, 40));
  return JSON.stringify({
    result: modelAnswered ? "passed" : flagged.length ? "blocked" : "not_run",
    flagged,
    ...(misplaced.length ? { misplaced } : {}),
  });
}

const COLUMNS = "ts, email, question, lang, model, latency_ms, outcome, steps, tools";
const ANSWER_COLUMNS = "answer, answered_by, guard, attempts, history_len";

/**
 * Writes one row; `ts` defaults to now. The question and the answer are cut to their caps (src/limits.ts).
 * If the insert with the answer columns fails, the row is written again with the question columns only.
 */
export async function writeAudit(db: D1Database, row: Omit<AuditRow, "ts"> & { ts?: string }): Promise<void> {
  const base = [
    row.ts ?? new Date().toISOString(),
    row.email,
    cut(row.question, AUDIT_QUESTION_CHARS),
    row.lang,
    row.model,
    row.latency_ms,
    row.outcome,
    row.steps,
    row.tools,
  ];
  try {
    await db
      .prepare(`INSERT INTO audit (${COLUMNS}, ${ANSWER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...base, cut(row.answer, AUDIT_ANSWER_CHARS), row.answered_by, row.guard, row.attempts, row.history_len)
      .run();
  } catch (e) {
    // A Worker deployed before migration 0002 was applied has no answer columns yet: keep the question row and say so in the log.
    console.error("audit write with the answer failed, writing the question only:", e instanceof Error ? e.message : "error");
    await db
      .prepare(`INSERT INTO audit (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...base)
      .run();
  }
}

/** The last rows (all of them, or one person's) and the per-person counts. The counts are never filtered: the page picks an email from them. */
export async function readAudit(db: D1Database, email?: string) {
  const select = `SELECT id, ${COLUMNS}, ${ANSWER_COLUMNS} FROM audit`;
  const rows = (
    await (
      email
        ? db.prepare(`${select} WHERE email = ? ORDER BY id DESC LIMIT ?`).bind(email, AUDIT_ROWS)
        : db.prepare(`${select} ORDER BY id DESC LIMIT ?`).bind(AUDIT_ROWS)
    ).all()
  ).results;
  const counts = (
    await db
      .prepare("SELECT email, COUNT(*) AS n, MAX(ts) AS last FROM audit WHERE ts >= ? GROUP BY email ORDER BY n DESC")
      .bind(new Date(Date.now() - AUDIT_COUNT_DAYS * 86_400_000).toISOString())
      .all()
  ).results;
  return { rows, counts };
}
