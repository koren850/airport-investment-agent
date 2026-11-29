// The "ask" command: one question to the agent, printed with the line that says what it cost.

import { ask, formatEvent, type AskDeps } from "../../core/index.js";

type Answer = Awaited<ReturnType<typeof ask>>;
/** The line under an answer: who answered and what it cost. */
export const costLine = (r: Answer): string =>
  `[${r.provider}] ${r.steps} step(s), ${r.toolCalls.length} tool call(s), ${r.usage.inputTokens + r.usage.outputTokens} tokens, finish=${r.finish}, ${r.latencyMs} ms`;

/**
 * airport ask "<question>" [--trace] [--json]: one question, one answer, then the numbers behind it.
 * --json prints one JSON object instead of the reply text: the reply, who answered, and every tool call with its full result
 * (scripts/audit-pull.ts reads it to replay a logged question).
 */
export async function askCommand(deps: AskDeps, message: string, trace: boolean, asJson = false): Promise<void> {
  const r = await ask(deps, { message }, (e) => trace && console.error(formatEvent(e)));
  const { reply, provider, finish, stoppedBy, toolCalls, toolResults } = r;
  console.log(asJson ? JSON.stringify({ reply, provider, finish, stoppedBy, toolCalls, toolResults }) : reply);
  console.error(`\n${costLine(r)}`);
  if (r.stoppedBy) process.exitCode = 1;
}
