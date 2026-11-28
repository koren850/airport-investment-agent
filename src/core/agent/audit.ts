// Append-only trace of every tool call: which tool, which input, how it ended. The evals read it.

export interface AuditEntry {
  ts: string;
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

  all(): AuditEntry[] {
    return [...this.entries];
  }
}
