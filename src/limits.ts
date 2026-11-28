// Every limit in one file. The core, the Worker and the tests import these constants; nobody types the number twice.

export const MAX_MESSAGE_CHARS = 1_000; // one user message
// Request body. Worst case: (12,000 history + 1,000 message) code points x 4 bytes (emoji) = 52 KB, so 64 KB. Hebrew is 2 bytes a character, about 26 KB.
export const MAX_BODY_BYTES = 64 * 1024;
export const HISTORY_TURNS = 8; // history kept by the server (and sent by the page)
export const HISTORY_TURN_CHARS = 1_500; // one history turn; longer turns are cut, not rejected
export const HISTORY_CHARS = 12_000; // all kept history together

export const AUDIT_QUESTION_CHARS = 1_000; // question text stored in the audit log
export const AUDIT_ROWS = 200; // rows the admin page reads
export const AUDIT_COUNT_DAYS = 7; // the per-person counts cover this many days

export const MAX_STEPS = 4; // model calls per model attempt (a tool round trip is one step)
export const MAX_MODEL_CALLS = 8; // model calls per user turn, all attempts together
export const MAX_TOOL_CALLS_PER_TURN = 6; // tool calls the model may make in one reply; the rest get an error result
export const MODEL_TIMEOUT_MS = 20_000; // one model call
export const REQUEST_TIMEOUT_MS = 45_000; // the whole question: every model call and tool call together
export const COOLDOWN_MS = 60_000; // a model that answered 429 is skipped for this long

export const ANSWER_TARGET_TOKENS = 900; // used in prompt rule R5
export const MAX_TOKENS = 2_500; // request cap; thinking tokens count against it

// Per verified Access email; the client address (IPv4, or IPv6 /64) is only the fallback when a request has no identity. wrangler.jsonc "ratelimits" must say the same: test/worker/limits.test.ts checks it.
export const RATE_LIMIT = { requests: 20, perSeconds: 60 };

// Per model family. Gemini 3.8 cannot turn thinking off, the others can be told how much to think.
export const REASONING_EFFORT = { gemini: "low", gptoss: "low", qwen: "none" } as const;

// "block": an answer with a number that is not in the tool results is dropped and the next model tries. "warn" only reports it (tests).
export const GUARD_MODE: "warn" | "block" = "block";
