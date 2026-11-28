import type { AgentEvent } from "./events.js";

/** One readable line per event, for the terminal trace. */
export function formatEvent(e: AgentEvent): string {
  switch (e.type) {
    case "step":
      return `  step: finish=${e.finish} tokens=${e.usage.inputTokens}+${e.usage.outputTokens} ${e.ms} ms`;
    case "tool":
      return `  tool ${e.name}(${JSON.stringify(e.input)}) -> ${e.outcome} ${e.ms} ms`;
    case "guard":
      return `  number guard ${e.blocked ? "BLOCKED" : "warning"} (${e.provider}): not in tool output: ${e.unverified.join(", ")}`;
    case "skip":
      return `model ${e.provider}:${e.model}: skipped, resting after a 429`;
    case "attempt":
      return `model ${e.provider}:${e.model}: ${e.outcome} in ${e.ms} ms, ${e.tokens} tokens${e.detail ? ` (${e.detail})` : ""}`;
  }
}
