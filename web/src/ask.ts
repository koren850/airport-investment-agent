// The plain logic of asking a question, with no React: the limits on the text, the history that is sent, reading the streamed
// answer, and the words for each way a request can fail. App.tsx uses it around its call to /api/ask.
import { HISTORY_TURN_CHARS, HISTORY_TURNS, MAX_MESSAGE_CHARS, REQUEST_TIMEOUT_MS } from "../../src/limits.js";
import type { Turn } from "./types.js";

/** The terminal line in three pieces: the question is shown as text of its own direction, so a Hebrew question keeps its "?" at its end. */
export const cliParts = (q: string): [before: string, question: string, after: string] => [
  "npm run airport -- ask '",
  q.replaceAll("'", "'\\''"),
  "' --trace",
];

/** The terminal line for a question. Single quotes: the shell expands nothing inside them; a quote becomes '\'' (close, escaped quote, reopen). */
export const cliLine = (q: string) => cliParts(q).join("");

/**
 * The steps shown while the agent works, after one more line. A line is listed once: the same line again (the server says
 * "Working on the answer" after every round of tools) is not added twice, it becomes the newest step.
 */
export const addStep = (steps: string[], line: string): string[] =>
  steps.at(-1) === line ? steps : [...steps.filter((s) => s !== line), line];

/** What the page sends as history: the last few turns, each cut to the cap the server enforces too (on code points, so an emoji is never split). */
export const clientHistory = (turns: Turn[]): Turn[] =>
  turns.slice(-HISTORY_TURNS).map((t) => ({ ...t, content: Array.from(t.content).slice(0, HISTORY_TURN_CHARS).join("") }));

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

/** How long the page waits for /api/ask: the server's own limit plus room for the network. */
export const CLIENT_TIMEOUT_MS = REQUEST_TIMEOUT_MS + 10_000;

/** The text for a request that threw. fetch throws a TimeoutError when the signal's time is up and a TypeError when the network is down; anything else carries its own message. */
export function requestError(e: unknown): string {
  const name = e instanceof Error ? e.name : "";
  if (name === "TimeoutError" || name === "AbortError") return `No answer after ${CLIENT_TIMEOUT_MS / 1000} seconds. Try again.`;
  if (e instanceof TypeError) return "Could not reach the server. Check your connection and try again.";
  return e instanceof Error && e.message ? e.message : "Something went wrong";
}

/** What went wrong with a request, for the card that says so: each kind has its own title and icon. */
export type FailureKind = "rate" | "auth" | "network" | "timeout" | "other";
/** `status` is the HTTP status when the server did answer (0 when the request threw before that). */
export function failureKind(e: unknown, status = 0): FailureKind {
  if (status === 429) return "rate";
  if (status === 401 || status === 403) return "auth";
  const name = e instanceof Error ? e.name : "";
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  if (e instanceof TypeError) return "network";
  return "other";
}

/** Enter sends; Shift+Enter makes a new line. While an input method is composing (Hebrew or CJK candidates) Enter confirms the candidate: Safari reports that only as keyCode 229. */
export const isSendKey = (e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }) =>
  e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

/** A signal that aborts with a TimeoutError after `ms`. Browsers without AbortSignal.timeout (Safari before 16) get the same from a timer; call clear() when the request is over so that timer does not linger. */
export function timeoutSignal(ms: number, native = typeof AbortSignal.timeout === "function"): { signal: AbortSignal; clear: () => void } {
  if (native) return { signal: AbortSignal.timeout(ms), clear: () => {} };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException("The request timed out.", "TimeoutError")), ms);
  return { signal: ctl.signal, clear: () => clearTimeout(timer) };
}

/** What the page sends so that /api/ask streams: status lines first, the answer last. */
export const STREAM_HEADERS = { "content-type": "application/json", accept: "application/x-ndjson" };

/** Shown when the stream stopped before the answer came (the server failed, or the connection closed early): asking again is the fix. */
export const UNFINISHED = "Could not finish the answer. Try again.";

/**
 * Reads the answer of /api/ask. A streamed answer is one JSON object per line: `{status}` lines go to onStatus as they arrive, and the
 * `{answer}` line is returned; a stream that ends without one throws UNFINISHED. Any other body (an error, a server that does not stream) is read as plain JSON.
 */
export async function readAnswer<T>(res: Response, onStatus: (line: string) => void): Promise<T> {
  if (!res.body || !res.headers.get("content-type")?.includes("ndjson")) return (await res.json()) as T;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let answer: T | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    text += decoder.decode(value, { stream: !done });
    const lines = text.split("\n");
    text = done ? "" : lines.pop()!; // the last piece may be half a line: keep it for the next read
    for (const line of lines.filter(Boolean)) {
      const event = JSON.parse(line) as { status?: unknown; answer?: T };
      if (typeof event.status === "string") onStatus(event.status);
      else if (event.answer !== undefined) answer = event.answer;
    }
    if (!done) continue;
    if (answer === undefined) throw new Error(UNFINISHED);
    return answer;
  }
}
