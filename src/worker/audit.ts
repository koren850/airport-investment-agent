import { AUDIT_COUNT_DAYS, AUDIT_QUESTION_CHARS, AUDIT_ROWS } from "../limits.js";

// The audit log of reviewer questions (D1 table `audit`, migrations/0001_audit.sql).
export interface AuditRow {
  ts: string;
  email: string;
  question: string;
  lang: string;
  model: string;
  latency_ms: number;
  outcome: string;
  steps: number;
  tools: string;
}

export async function writeAudit(db: D1Database, row: Omit<AuditRow, "ts"> & { ts?: string }): Promise<void> {
  await db
    .prepare("INSERT INTO audit (ts, email, question, lang, model, latency_ms, outcome, steps, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(
      row.ts ?? new Date().toISOString(),
      row.email,
      Array.from(row.question).slice(0, AUDIT_QUESTION_CHARS).join(""),
      row.lang,
      row.model,
      row.latency_ms,
      row.outcome,
      row.steps,
      row.tools,
    )
    .run();
}

export async function readAudit(db: D1Database) {
  const rows = (
    await db
      .prepare("SELECT id, ts, email, question, lang, model, latency_ms, outcome, steps, tools FROM audit ORDER BY id DESC LIMIT ?")
      .bind(AUDIT_ROWS)
      .all()
  ).results;
  const counts = (
    await db
      .prepare("SELECT email, COUNT(*) AS n, MAX(ts) AS last FROM audit WHERE ts >= ? GROUP BY email ORDER BY n DESC")
      .bind(new Date(Date.now() - AUDIT_COUNT_DAYS * 86_400_000).toISOString())
      .all()
  ).results;
  return { rows, counts };
}
