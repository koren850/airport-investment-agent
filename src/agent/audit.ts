// Append-only trace of every tool call: what the agent looked up, with which input, how long it took.
// Shown in the UI as the "reasoning trace" (research/03 §6) and used by the evals.

export interface AuditEntry {
  ts: string;
  sessionId: string;
  tool: string;
  input: unknown;
  outcome: "ok" | "error";
  detail?: string;
  ms: number;
}

export class AuditLog {
  private entries: AuditEntry[] = [];

  add(e: Omit<AuditEntry, "ts">): void {
    this.entries.push({ ...e, ts: new Date().toISOString() });
  }

  forSession(sessionId: string): AuditEntry[] {
    return this.entries.filter((e) => e.sessionId === sessionId);
  }

  all(): AuditEntry[] {
    return [...this.entries];
  }
}
