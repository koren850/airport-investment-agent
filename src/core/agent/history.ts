// Trims a conversation's history to the limits in src/limits.ts before it is sent to a model.

import { HISTORY_CHARS, HISTORY_TURN_CHARS, HISTORY_TURNS } from "../../limits.js";
import type { ChatTurn } from "./agent.js";

/** Characters are counted as code points, so a cut never splits an emoji (a lone surrogate would be invalid text for the model API). */
const cut = (s: string, n: number) => {
  const cp = Array.from(s);
  return cp.length <= n ? s : cp.slice(0, n).join("");
};
const size = (s: string) => Array.from(s).length;

/** Empty turns dropped, the last few kept, each cut to its cap, the oldest dropped until the text fits the budget; never starts with an assistant turn. */
export function trimHistory(history: ChatTurn[]): ChatTurn[] {
  const kept = history
    .filter((t) => t.content.trim() !== "")
    .slice(-HISTORY_TURNS)
    .map((t) => ({ role: t.role, content: cut(t.content, HISTORY_TURN_CHARS) }));
  while (kept.reduce((n, t) => n + size(t.content), 0) > HISTORY_CHARS) kept.shift();
  while (kept[0]?.role === "assistant") kept.shift();
  return kept;
}
