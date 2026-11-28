import { ask, formatEvent, type AskDeps } from "../../core/index.js";

type Answer = Awaited<ReturnType<typeof ask>>;
/** The line under an answer: who answered and what it cost. */
export const costLine = (r: Answer): string =>
  `[${r.provider}] ${r.steps} step(s), ${r.toolCalls.length} tool call(s), ${r.usage.inputTokens + r.usage.outputTokens} tokens, finish=${r.finish}, ${r.latencyMs} ms`;

/** airport ask "<question>" [--trace]: one question, one answer, then the numbers behind it. */
export async function askCommand(deps: AskDeps, message: string, trace: boolean): Promise<void> {
  const r = await ask(deps, { message }, (e) => trace && console.error(formatEvent(e)));
  console.log(r.reply);
  console.error(`\n${costLine(r)}`);
  if (r.stoppedBy) process.exitCode = 1;
}
