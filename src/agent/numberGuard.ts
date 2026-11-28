// TODO SATURDAY: code-level guard against invented numbers (research/03 §5.5). ~60 lines, strong talking point.
//
// 1. Collect every number in this turn's tool outputs into a set. Normalise: strip commas, accept rounding
//    (12.04 ~ 12.0 ~ 12), % vs fraction (0.12 ~ 12%), and M/K forms (21.0M ~ 21,021,153).
// 2. After the final answer, regex-extract numbers from the text.
// 3. Allow-list: years (1990-2060), small counts/ranks (1..20), the user's own numbers, thresholds in the prompt.
// 4. Anything else not found -> flagged. The agent then does ONE automatic retry:
//    "These numbers are not in the tool results: [...]. Rewrite using only tool data, or say unknown."
//    Still failing -> append a visible "unverified figures" warning to the reply.

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // numbers as written in the answer
}

/** All numbers found in tool outputs (JSON strings) for this turn, normalised. */
export function collectNumbers(_toolOutputs: string[]): Set<number> {
  throw new Error("TODO");
}

export function checkAnswer(_answer: string, _known: Set<number>, _allow: { userText?: string } = {}): GuardResult {
  throw new Error("TODO");
}
