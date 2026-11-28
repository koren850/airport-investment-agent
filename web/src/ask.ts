import { HISTORY_TURN_CHARS, HISTORY_TURNS, MAX_MESSAGE_CHARS } from "../../src/limits.js";
import type { Turn } from "./types.js";

/** The terminal line for a question. Single quotes: the shell expands nothing inside them; a quote becomes '\'' (close, escaped quote, reopen). */
export const cliLine = (q: string) => `npm run airport -- ask '${q.replaceAll("'", "'\\''")}' --trace`;

/** What the page sends as history: the last few turns, each cut to the cap the server enforces too (on code points, so an emoji is never split). */
export const clientHistory = (turns: Turn[]): Turn[] => turns.slice(-HISTORY_TURNS).map((t) => ({ ...t, content: Array.from(t.content).slice(0, HISTORY_TURN_CHARS).join("") }));

/** Where the counter appears: the last stretch before the limit. */
export const COUNTER_FROM = Math.floor(MAX_MESSAGE_CHARS * 0.8);
/** Characters the way the server counts them (code points). */
export const charCount = (s: string) => Array.from(s).length;

/** The text for a failed request. A 400 for a message over the cap says so in plain words; the server's own text is the fallback. */
export function askError(status: number, message: string, serverMessage?: string): string {
  if (status === 400 && charCount(message) > MAX_MESSAGE_CHARS) return `Message is too long (max ${MAX_MESSAGE_CHARS} characters)`;
  return serverMessage ?? `Request failed (${status})`;
}

/** The text cut to the server's cap, on code points: maxLength counts UTF-16 units and would cut an emoji short. */
export const clampChars = (s: string, max = MAX_MESSAGE_CHARS) => (charCount(s) > max ? Array.from(s).slice(0, max).join("") : s);
