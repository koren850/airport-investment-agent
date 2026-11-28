import { HISTORY_TURN_CHARS, HISTORY_TURNS } from "../../src/limits.js";
import type { Turn } from "./types.js";

/** The terminal line for a question. Single quotes: the shell expands nothing inside them; a quote becomes '\'' (close, escaped quote, reopen). */
export const cliLine = (q: string) => `npm run airport -- ask '${q.replaceAll("'", "'\\''")}' --trace`;

/** What the page sends as history: the last few turns, each cut to the cap the server enforces too (on code points, so an emoji is never split). */
export const clientHistory = (turns: Turn[]): Turn[] => turns.slice(-HISTORY_TURNS).map((t) => ({ ...t, content: Array.from(t.content).slice(0, HISTORY_TURN_CHARS).join("") }));
