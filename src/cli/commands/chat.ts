import { ask, formatEvent, type AskDeps, trimHistory, type ChatTurn } from "../../core/index.js";
import { errorMessage } from "../../core/errorMessage.js";
import { MAX_MESSAGE_CHARS } from "../../limits.js";

/** airport chat: a REPL that keeps the conversation and sends it as `history`. One line per question, /exit to quit. */
export async function chatCommand(
  deps: AskDeps,
  lines: AsyncIterable<string>,
  trace: boolean,
  out: { reply(s: string): void; info(s: string): void; ready?(): void } = { reply: console.log, info: console.error },
): Promise<void> {
  const history: ChatTurn[] = [];
  out.info("Ask about US airports. /exit to quit.");
  out.ready?.();
  for await (const raw of lines) {
    const message = raw.trim();
    if (!message) {
      out.ready?.();
      continue;
    }
    if (message === "/exit" || message === "/quit") break;
    if (Array.from(message).length > MAX_MESSAGE_CHARS) {
      out.info(`Too long: keep a question under ${MAX_MESSAGE_CHARS} characters.`);
      out.ready?.();
      continue;
    }
    let r;
    try {
      r = await ask(deps, { message, history: trimHistory(history) }, (e) => trace && out.info(formatEvent(e)));
    } catch (err) {
      out.info(`Error: ${errorMessage(err)}`);
      out.ready?.();
      continue;
    } // one bad turn does not end the session
    out.reply(r.reply);
    out.info(
      `\n[${r.provider}] ${r.steps} step(s), ${r.toolCalls.length} tool call(s), ${r.usage.inputTokens + r.usage.outputTokens} tokens, finish=${r.finish}, ${r.latencyMs} ms\n`,
    );
    out.ready?.();
    history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
  }
}
