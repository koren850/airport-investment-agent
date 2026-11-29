// Text helpers for output: thousands separators for an answer, and one line per agent event for the terminal trace.

import type { AgentEvent } from "./events.js";

/**
 * Counts in an answer get thousands separators: "30792806 boardings" becomes "30,792,806 boardings". The model copies tool numbers as
 * they are, and the number guard reads both forms as the same number. Left alone: years (1900-2099), decimals, and digits that are
 * part of a code, a link or an id (next to a letter, "/", "=", "#" or ":"; after "UA-"; a phone-like 555-123-4567), a leading zero
 * (a zip code) and anything over 15 digits. The digits are regrouped as text, never parsed, so none can change.
 */
export function groupDigits(text: string): string {
  return text.replace(/(?<![\w.,/=#:]|[A-Za-z\d]-)[1-9]\d{3,14}(?![\w/=]|[.,:]\d|-\d)/g, (digits) =>
    /^(19|20)\d\d$/.test(digits) ? digits : digits.replace(/\B(?=(\d{3})+$)/g, ","),
  );
}

/** One readable line per event, for the terminal trace. */
export function formatEvent(e: AgentEvent): string {
  switch (e.type) {
    case "step":
      return `  step: finish=${e.finish} tokens=${e.usage.inputTokens}+${e.usage.outputTokens} ${e.ms} ms`;
    case "tool":
      return `  tool ${e.name}(${JSON.stringify(e.input)}) -> ${e.outcome} ${e.ms} ms`;
    case "results":
      return `  tool results sent to ${e.provider}`;
    case "guard":
      return e.blocked
        ? `  number guard BLOCKED (${e.provider}): not in tool output: ${e.unverified.join(", ")}`
        : `  number guard watch (${e.provider}): next to another airport than its own: ${e.unverified.join(", ")}`;
    case "retry":
      return `  retry ${e.provider}:${e.model} once after: ${e.after}`;
    case "skip":
      return `model ${e.provider}:${e.model}: skipped, resting after a 429`;
    case "attempt":
      return `model ${e.provider}:${e.model}: ${e.outcome} in ${e.ms} ms, ${e.tokens} tokens${e.detail ? ` (${e.detail})` : ""}`;
  }
}
