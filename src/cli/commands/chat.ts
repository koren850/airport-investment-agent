import { ask, formatEvent, type AskDeps, type ChatTurn } from "../../core/index.js";
import { HISTORY_TURNS } from "../../limits.js";

/** airport chat: a REPL that keeps the conversation and sends it as `history`. One line per question, /exit to quit. */
export async function chatCommand(deps: AskDeps, lines: AsyncIterable<string>, trace: boolean, out: { reply(s: string): void; info(s: string): void } = { reply: console.log, info: console.error }): Promise<void> {
  const history: ChatTurn[] = [];
  out.info("Ask about US airports. /exit to quit.");
  for await (const raw of lines) {
    const message = raw.trim();
    if (!message) continue;
    if (message === "/exit" || message === "/quit") break;
    const r = await ask(deps, { message, history: [...history] }, (e) => trace && out.info(formatEvent(e)));
    out.reply(r.reply);
    out.info(`\n[${r.provider}] ${r.steps} step(s), ${r.toolCalls.length} tool call(s), ${r.usage.inputTokens + r.usage.outputTokens} tokens, finish=${r.finish}, ${r.latencyMs} ms\n`);
    history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
    history.splice(0, Math.max(0, history.length - HISTORY_TURNS));
  }
}
