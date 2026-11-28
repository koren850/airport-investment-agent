import { ask, formatEvent, type AskDeps } from "../../core/index.js";

/** airport ask "<question>" [--trace]: one question, one answer, then the numbers behind it. */
export async function askCommand(deps: AskDeps, message: string, trace: boolean): Promise<void> {
  const r = await ask(deps, { message }, (e) => trace && console.error(formatEvent(e)));
  console.log(r.reply);
  const tokens = r.usage.inputTokens + r.usage.outputTokens;
  console.error(
    `\n[${r.provider}] ${r.steps} step(s), ${r.toolCalls.length} tool call(s), ${tokens} tokens, finish=${r.finish}, ${r.latencyMs} ms`,
  );
  if (r.stoppedBy) process.exitCode = 1;
}
