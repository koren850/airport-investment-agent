// The pure half of the audit replay: the types of a pulled audit row and compareRow, which audit-pull.ts calls for each row.
import { checkAnswer, collectNumbers, collectRunways, collectUrls, dataOnly } from "../src/core/agent/numberGuard.js";

// The check behind `npm run audit:pull -- --replay`: was the tool data behind a logged answer right?
// A logged question is asked again on the local CLI with the mock model. Only the TOOL output of that run is used, never the
// mock's text: every number in the logged answer must be in the local tool output (the number guard's own check, run again
// on this machine's data). The audit row keeps tool names, not tool inputs, so the check is only as good as the overlap:
// when the mock did not call every tool the live model called, the row is "not_comparable", not a failure.

/** An audit row as pulled from D1. Rows from before migration 0002 have null in the answer fields. */
export interface PulledRow {
  id: number;
  ts: string;
  email: string;
  question: string;
  tools: string | null; // tool names, comma separated
  answer: string | null;
  answered_by: string | null;
  history_len: number | null;
  [column: string]: unknown;
}

/** What `airport ask --json` prints. */
export interface CliAnswer {
  toolCalls: { name: string; outcome: string }[];
  toolResults: { name: string; input: unknown; result: Record<string, unknown> }[];
}

/** The verdict on one audit row. Only "differs" is a failure: "not_comparable" and "skipped" mean the row could not be checked. */
export interface ReplayResult {
  id: number;
  ts: string;
  email: string;
  question: string;
  status: "match" | "differs" | "not_comparable" | "skipped";
  note: string;
  liveTools: string[];
  replayTools: string[];
  notInToolOutput: string[]; // numbers of the logged answer that the local tool output does not hold
}

/** The names without repeats, sorted. */
const names = (list: string[]): string[] => [...new Set(list)].sort();

/** Compares one logged row with the tool output of its local replay (`replay` is undefined when the CLI gave no JSON). */
export function compareRow(row: PulledRow, replay: CliAnswer | undefined): ReplayResult {
  const liveTools = names((row.tools ?? "").split(",").filter(Boolean));
  const base = { id: row.id, ts: row.ts, email: row.email, question: row.question, liveTools, replayTools: [], notInToolOutput: [] };
  if (row.answer === null || row.answer === undefined)
    return { ...base, status: "skipped", note: "no answer stored (a row from before migration 0002)" };
  if (row.history_len)
    return { ...base, status: "skipped", note: `a follow-up with ${row.history_len} earlier turns; their text is not stored` };
  if (!replay) return { ...base, status: "skipped", note: "the local CLI gave no result" };

  // The same evidence the agent builds: tool values without `full` and without prose fields, plus the question itself.
  const forModel = replay.toolResults.map(({ result: { full: _full, ...rest } }) => rest);
  const known = collectNumbers([row.question, ...forModel.flatMap(dataOnly)]);
  const urls = collectUrls([row.question, ...forModel]);
  const { unverified } = checkAnswer(row.answer, known, urls, collectRunways(forModel));
  const replayTools = names(replay.toolResults.map((t) => t.name));
  const notRun = liveTools.filter((t) => !replayTools.includes(t));
  const out = { ...base, replayTools, notInToolOutput: [...new Set(unverified)] };
  if (!unverified.length) return { ...out, status: "match", note: "every number in the logged answer is in the local tool output" };
  if (notRun.length) return { ...out, status: "not_comparable", note: `the mock model did not call: ${notRun.join(", ")}` };
  return { ...out, status: "differs", note: "the same tools ran here, and these numbers are not in their output" };
}
