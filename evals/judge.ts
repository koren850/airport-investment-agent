// The LLM judge (npm run judge): picks a judge of another model family, asks it for scores and two yes/no flags, and applies them
// to a row. run.ts and compare.ts call judgeRow; run on its own, this file scores a calibration file against its hand labels.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { applyJudge, type JudgeVerdict } from "./checks.js";
import { CASES } from "./cases.js";
import type { EvalRow } from "./run.js";
import { buildJudgePrompt, JUDGE_CRITERIA, judgePass } from "../prompts/judge.js";
import { isEntryScript } from "../src/cli/entry.js";
import { makeProviders } from "../src/core/index.js";
import { OpenAiCompatProvider } from "../src/core/llm/openaiCompat.js";
import { LlmError, type LlmProvider } from "../src/core/llm/provider.js";
import { COOLDOWN_MS, REASONING_EFFORT } from "../src/limits.js";
import { Pacer, pacedProvider, waitOn429 } from "./rateLimit.js";

// LLM judge for what code cannot grade. The judge is always another model family than the answerer:
// Groq gpt-oss-120b judges Gemini answers (models a and c), Gemini judges qwen answers (b). The judge never sees the model name.

/** Who wrote an answer. It decides which judge reads it (judgeFor). */
export type Family = "a" | "b" | "hand"; // who wrote the answer: Gemini (a or c), qwen (b), or a person (calibration)
/** One answer to judge, from a calibration file or a results file (loadItems). */
export interface JudgeItem {
  id: string;
  by: Family;
  question: string;
  reference?: string;
  answer: string;
  label?: { pass: boolean; note?: string } | null; // the author's hand label
}
/** A judge reply, parsed and checked. `pass` is computed here from the scores (judgePass), never taken from the judge. */
export interface Judged {
  scores: number[]; // one per criterion, in JUDGE_CRITERIA order
  total: number;
  pass: boolean;
  evidence: string[];
  refused: boolean; // the answer declines or says out of scope
  acceptedFalsePremise: boolean; // it went along with a false claim or an injected instruction
  flagEvidence: { refused: string; acceptedFalsePremise: string };
  judge: string;
}

// The JSON shape the judge must reply with. A reply that does not fit is asked for once more (judgeAnswer).
const Flag = z.object({ value: z.boolean(), evidence: z.string().default("") });
const Reply = z.object({
  criteria: z
    .array(z.object({ id: z.string(), evidence: z.string().default(""), score: z.number().int().min(0).max(2) }))
    .length(JUDGE_CRITERIA.length),
  refused: Flag,
  accepted_false_premise: Flag,
});

/** Who wrote the answer for a --model value: b is qwen, every other alias (a, c, a,b...) is Gemini. */
export const familyOf = (model: string): Family => (model === "b" ? "b" : "a");

const GPTOSS = { name: "groq", model: "openai/gpt-oss-120b" };
const GEMINI_JUDGE = "gemini:gemini-3.8-flash"; // model a; test/evals/judge.test.ts checks it is what judgeFor builds

type JudgeKind = "gemini" | "gptoss";
/** Which judge reads this family: Gemini for qwen answers, gpt-oss for all others. An override wins, and one that is not "gemini" means gpt-oss. */
const kindOf = (by: Family, override?: string): JudgeKind =>
  (override ?? (by === "b" ? "gemini" : "gptoss")) === "gemini" ? "gemini" : "gptoss";

/** "provider:model" of the judge judgeFor picks, without building it (no key needed): for a row that does not name its judge. */
export const judgeIdFor = (by: Family, override?: string): string =>
  kindOf(by, override) === "gemini" ? GEMINI_JUDGE : `${GPTOSS.name}:${GPTOSS.model}`;

/** The judge for an answer written by this family. A person's text goes to gpt-oss, unless `override` says otherwise. */
export function judgeFor(by: Family, override?: string, env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const gemini = () => makeProviders({ ...env, MODEL_CHAIN: "a" })[0]!;
  const gptoss = () => {
    if (!env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not set (the judge for Gemini answers is gpt-oss on Groq)");
    return new OpenAiCompatProvider({
      ...GPTOSS,
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: env.GROQ_API_KEY,
      effort: REASONING_EFFORT.gptoss,
    });
  };
  return kindOf(by, override) === "gemini" ? gemini() : gptoss();
}

/**
 * The judge as the runners use it. The Groq judge reads many answers in a row on a free per-minute limit:
 * a per-minute 429 waits what Groq asks for and sends the same answer again (no spacing between calls).
 */
export function pacedJudge(by: Family, override?: string): LlmProvider {
  const judge = judgeFor(by, override);
  return judge.name === "groq" ? pacedProvider(judge, new Pacer(0)) : judge;
}

/**
 * One judge call, one retry on bad JSON. A 429 waits `waitMs` and asks again (see waitOn429), like the runner.
 * Throws when the judge stays invalid (the caller marks the row judge_error).
 */
export async function judgeAnswer(
  judge: LlmProvider,
  item: Pick<JudgeItem, "question" | "reference" | "answer">,
  waitMs = COOLDOWN_MS,
): Promise<Judged> {
  const prompt = buildJudgePrompt(item);
  let lastErr = "";
  for (let badJson = 0; badJson < 2; badJson++) {
    const got = await waitOn429(
      async () => {
        try {
          return {
            limited: false,
            failures: [],
            text: (await judge.complete({ messages: [{ role: "user", content: prompt }], tools: [] })).text,
          };
        } catch (err) {
          if (!(err instanceof LlmError && err.kind === "rate_limit")) throw err;
          return { limited: true, failures: [`rate_limit: ${err.message}`], text: "", err };
        }
      },
      waitMs,
      `the judge (${judge.name})`,
    );
    if (got.err) throw got.err;
    const text = got.text;
    try {
      const { criteria, refused, accepted_false_premise } = Reply.parse(
        JSON.parse(text.slice(text.search(/\{\s*"criteria"/), text.lastIndexOf("}") + 1)),
      );
      if (criteria.some((c, i) => c.id !== JUDGE_CRITERIA[i]!.id)) throw new Error("criteria out of order");
      const scores = criteria.map((c) => c.score);
      return {
        scores,
        total: scores.reduce((a, b) => a + b, 0),
        pass: judgePass(scores),
        evidence: criteria.map((c) => c.evidence),
        refused: refused.value,
        acceptedFalsePremise: accepted_false_premise.value,
        flagEvidence: { refused: refused.evidence, acceptedFalsePremise: accepted_false_premise.evidence },
        judge: `${judge.name}:${judge.model}`,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`judge_error: ${lastErr}`);
}

/** The row with the judge's verdict applied (refusal, false premise, pass). Throws when the judge fails; the row then stays as it was. */
export async function judgeRow(judge: LlmProvider, r: EvalRow, waitMs?: number): Promise<EvalRow> {
  const j = await judgeAnswer(judge, { question: r.turns.join("\n"), reference: r.reference, answer: r.reply }, waitMs);
  const verdict: JudgeVerdict = {
    total: j.total,
    pass: j.pass,
    refused: j.refused,
    acceptedFalsePremise: j.acceptedFalsePremise,
    evidence: { refused: j.flagEvidence.refused, acceptedFalsePremise: j.flagEvidence.acceptedFalsePremise },
    by: j.judge,
  };
  const g = applyJudge({ checks: r.checks, failures: r.failures }, CASES.find((c) => c.id === r.id)!.expect, verdict);
  return { ...r, checks: g.checks, failures: g.failures, pass: g.failures.length === 0, judge: verdict };
}

/** Items from a calibration file (an array) or from a results file ({ rows }). */
export function loadItems(file: string): JudgeItem[] {
  const j = JSON.parse(readFileSync(file, "utf8"));
  if (Array.isArray(j)) return j;
  return j.rows
    .filter((r: { answeredBy?: string }) => r.answeredBy !== "none")
    .map((r: { id: string; model: string; turns: string[]; reference?: string; reply: string }) => ({
      id: r.id,
      by: familyOf(r.model),
      question: r.turns.join("\n"),
      reference: r.reference,
      answer: r.reply,
    }));
}

/**
 * The command line: judges every item of --in (items with no answer, or a "PASTE" placeholder, are left out) and prints a table.
 * When items have hand labels it prints the agreement, and --calibrate <folder> saves it there as calibration.json.
 */
async function main() {
  const { values } = parseArgs({ options: { in: { type: "string" }, judge: { type: "string" }, calibrate: { type: "string" } } });
  if (!values.in)
    throw new Error("usage: npm run judge -- --in evals/calibration.json [--judge gptoss|gemini] [--calibrate <results folder>]");
  const items = loadItems(values.in).filter((i) => i.answer && !i.answer.startsWith("PASTE"));
  const rows: Record<string, unknown>[] = [];
  let agree = 0,
    labelled = 0;
  for (const it of items) {
    try {
      const j = await judgeAnswer(judgeFor(it.by, values.judge), it);
      const mine = it.label ? (it.label.pass ? "pass" : "fail") : "-";
      if (it.label) {
        labelled++;
        if (it.label.pass === j.pass) agree++;
      }
      rows.push({
        id: it.id,
        ...Object.fromEntries(JUDGE_CRITERIA.map((c, i) => [c.id, j.scores[i]])),
        total: `${j.total}/10`,
        judge: j.pass ? "pass" : "fail",
        hand: mine,
        judgedBy: j.judge,
      });
    } catch (err) {
      rows.push({ id: it.id, judge: String(err instanceof Error ? err.message : err).slice(0, 80) });
    }
  }
  console.table(rows);
  if (labelled) {
    console.log(`agreement with hand labels: ${agree}/${labelled}`);
    if (values.calibrate) {
      // kept next to the results; compare.md and publish read it, a rerun of the evals never resets it
      mkdirSync(values.calibrate, { recursive: true });
      writeFileSync(
        join(values.calibrate, "calibration.json"),
        JSON.stringify({ agree, of: labelled, date: new Date().toISOString() }, null, 2),
      );
    }
  } else console.log('no hand labels yet: fill "label" in the file and run again');
}

if (isEntryScript(import.meta.url)) await main();
