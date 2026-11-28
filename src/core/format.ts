import type { AgentEvent } from "./events.js";

/** One readable line per event, for the terminal trace. */
export function formatEvent(e: AgentEvent): string {
  switch (e.type) {
    case "attempt":
      return `model ${e.provider}`;
    case "step":
      return `  step: finish=${e.finish} tokens=${e.usage.inputTokens}+${e.usage.outputTokens} ${e.ms} ms`;
    case "tool":
      return `  tool ${e.name}(${JSON.stringify(e.input)}) -> ${e.outcome} ${e.ms} ms`;
    case "fallback":
      return `  fallback from ${e.from}: ${e.reason}`;
  }
}
