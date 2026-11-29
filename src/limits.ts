// Every limit in one file. The core, the Worker and the tests import these constants; nobody types the number twice.

export const MAX_MESSAGE_CHARS = 1_000; // one user message
// Request body. Worst case: (12,000 history + 1,000 message) code points x 4 bytes (emoji) = 52 KB, so 64 KB. Hebrew is 2 bytes a character, about 26 KB.
export const MAX_BODY_BYTES = 64 * 1024;
export const HISTORY_TURNS = 8; // history kept by the server (and sent by the page)
export const HISTORY_TURN_CHARS = 1_500; // one history turn; longer turns are cut, not rejected
export const HISTORY_CHARS = 12_000; // all kept history together

export const AUDIT_QUESTION_CHARS = 1_000; // question text stored in the audit log
export const AUDIT_ANSWER_CHARS = 8_000; // answer text stored in the audit log; a longer answer is cut
export const AUDIT_GUARD_NUMBERS = 50; // flagged numbers kept in the audit row's guard field
export const AUDIT_ROWS = 200; // rows the admin page reads
export const AUDIT_COUNT_DAYS = 7; // the per-person counts cover this many days

export const MAX_STEPS = 5; // model calls per model attempt (a tool round trip is one step); the last one is sent without tools, so it must be text. 5 = look up, add, share, one spare, answer
export const MAX_MODEL_CALLS = 8; // model calls per user turn, all attempts together
export const MAX_TOOL_CALLS_PER_TURN = 6; // tool calls the model may make in one reply; the rest get an error result
export const MODEL_TIMEOUT_MS = 20_000; // one model call: a long ranking answer takes up to about 14 s
// The first call of an attempt only picks the tools (measured on Gemini: about 2 s, slow tail 8 s), and about 1 in 25 of these calls
// stalls with no reply at all. Waiting the full 20 s for it only delays the retry or the next model.
export const FIRST_CALL_TIMEOUT_MS = 8_000;
export const REQUEST_TIMEOUT_MS = 45_000; // the whole question: every model call and tool call together
export const MIN_CALL_MS = 3_000; // with less than this left of the 45 s, no new model, retry or rewrite is started: it could not answer in time
export const LOOKUP_GRACE_MS = 1_500; // when no model answered: time past the deadline for the code's own airport lookups (database reads only)
export const COOLDOWN_MS = 60_000; // a model that answered 429 is skipped for this long

export const ANSWER_TARGET_TOKENS = 400; // used in prompt rule R5 (900 in the eval run of 28 Nov; cut on 29 Nov: answers were ~2,000 characters)
export const MAX_TOKENS = 2_500; // request cap; thinking tokens count against it

// Per verified Access email. wrangler.jsonc "ratelimits" must say the same: test/worker/limits.test.ts checks it.
export const RATE_LIMIT = { requests: 20, perSeconds: 60 };

// Per model family. Gemini 3.8 cannot turn thinking off, the others can be told how much to think.
export const REASONING_EFFORT = { gemini: "low", gptoss: "low", qwen: "none" } as const;
