import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentEvent, type AskResult, detectLang, progressLine, progressStart } from "../src/core/index.js";
import { buildResponse } from "../src/worker/response.js";
import { QUESTIONS } from "./questions.js";

// Builds the answers the mock /api/ask serves (e2e/server.ts). No model is called: every number comes from the real tools, run the way
// a reader would run them (`npm run airport -- tool <name> '<json>'`), and the reply text is written here from those numbers.
// The answer object itself is made by the Worker's own buildResponse, so its shape is the real one.

const ROOT = join(import.meta.dirname, "..");
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- tool output, read loosely

function tool(name: string, input: Json): Json {
  const out = execFileSync(process.execPath, ["--import", "tsx", "src/cli/main.ts", "tool", name, JSON.stringify(input)], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(out) as Json;
}

interface Call {
  name: string;
  input: Json;
  codes: string[];
  rows?: number;
}

function answer(message: string, calls: Call[], reply: (results: Json[]) => string) {
  const lang = detectLang(message);
  const results = calls.map((c) => tool(c.name, c.input));
  const events: AgentEvent[] = [
    ...calls.map((c): AgentEvent => ({ type: "tool", name: c.name, input: c.input, outcome: "ok", ms: 12, codes: c.codes, rows: c.rows })),
    { type: "results", provider: "mock" },
    { type: "attempt", provider: "mock", model: "e2e-fixture", outcome: "ok", ms: 1840, tokens: 5210 },
  ];
  const result: AskResult = {
    reply: reply(results),
    provider: "mock",
    attempts: ["mock"],
    steps: 2,
    toolCalls: calls.map((c) => ({ name: c.name, outcome: "ok" })),
    toolResults: calls.map((c, i) => ({ name: c.name, input: c.input, result: results[i]! })),
    usage: { inputTokens: 4630, outputTokens: 580 },
    finish: "stop",
    latencyMs: 1840,
  };
  const statuses = [progressStart(lang), ...events.flatMap((e) => progressLine(e, lang) ?? [])];
  return { statuses, answer: buildResponse(message, result, events) };
}

const n = (x: number) => x.toLocaleString("en-US");
const newEngland = { name: "score_airports", input: { region: "new-england" }, codes: [], rows: 16 };
// The Hebrew answer is ordered by growth since 2019, so the page's note on a non-score order (and its "order by score" switch) is tested too.
const newEnglandByGrowth = { ...newEngland, input: { region: "new-england", sortBy: "growth2019" } };

const fixtures = {
  [QUESTIONS.ranking]: answer(QUESTIONS.ranking, [newEngland], ([r]) => {
    const strong = (r!.rows as Json[]).filter((x) => x.verdict === "Strong candidate");
    const bos = (r!.rows as Json[]).find((x) => x.iata === "BOS")!;
    return [
      `**${strong.length} of the ${r!.rows.length} New England airports are strong candidates** for terminal expansion:`,
      "",
      ...strong.map(
        (x) =>
          `- **${x.iata}** (${x.name}): score ${x.score}, ${n(x.boardings2025)} boardings in 2025, ${n(x.addedBoardingsTo2035)} more by 2035.`,
      ),
      "",
      `**BOS** scores ${bos.score}: ${bos.flags[0]}. The table below has every airport of the region, by hub class.`,
    ].join("\n");
  }),
  [QUESTIONS.delays]: answer(
    QUESTIONS.delays,
    [{ name: "get_delay_stats", input: { airports: ["LAX", "SNA"] }, codes: ["LAX", "SNA"] }],
    ([r]) => {
      const [lax, sna] = r!.airports as [Json, Json];
      return [
        `**LAX is the more congested of the two**: its congestion index is ${lax.congestion.indexOutOf100} out of 100 against ${sna.congestion.indexOutOf100} for SNA (${lax.window}).`,
        "",
        `1. **Departures 15+ minutes late:** ${lax.dep.del15Pct}% at LAX and ${sna.dep.del15Pct}% at SNA. That is a tie.`,
        `2. **Average taxi-out:** ${lax.dep.avgTaxiMin} minutes at LAX, ${sna.dep.avgTaxiMin} minutes at SNA.`,
        `3. **Arrivals 15+ minutes late:** ${lax.arr.del15Pct}% at LAX, ${sna.arr.del15Pct}% at SNA.`,
        "",
        "SNA runs under a passenger cap and a night curfew, so its limit is legal, not operational.",
      ].join("\n");
    },
  ),
  [QUESTIONS.routes]: answer(QUESTIONS.routes, [{ name: "get_route_mix", input: { airport: "ANC" }, codes: ["ANC"] }], ([r]) =>
    [
      `**${r!.sharePct}% of scheduled passenger departures from Anchorage (ANC) were long haul in ${r!.year}**: ${n(r!.longDepartures)} of ${n(r!.departures)} flights went ${n(r!.thresholdMi)} miles or more.`,
      "",
      ...(r!.sensitivity as Json[]).map((s) => `- At ${n(s.thresholdMi)}+ miles the share is ${s.sharePct}%.`),
      "",
      `Counting cargo and charter flights too, the share is ${r!.withCargoSharePct}%. The top long-haul destination is \`${r!.topDestinations[0].dest}\` (${n(r!.topDestinations[0].departures)} departures).`,
    ].join("\n"),
  ),
  [QUESTIONS.unmet]: answer(QUESTIONS.unmet, [{ name: "get_unmet_demand_proxies", input: { airport: "SFO" }, codes: ["SFO"] }], ([r]) =>
    [
      `**Unmet demand at SFO is ${r!.range}.** It is an estimate from proxies, not a measured figure.`,
      "",
      `- **Traffic:** ${n(r!.peerGap.enpl2025)} boardings in 2025 against ${n(r!.peerGap.enpl2019)} in 2019 (${r!.peerGap.growthPct}%); the median large hub grew ${r!.peerGap.classMedianGrowthPct}%.`,
      `- **Fullness:** the load factor is ${r!.fullness.loadFactorPct}% (class median ${r!.fullness.classMedianLoadFactorPct}%), with ${r!.fullness.monthsAtFull} of ${r!.fullness.monthsChecked} months at ${r!.fullness.fullThresholdPct}% or more.`,
      `- **Supply:** departures are ${r!.supply.departuresVs2019Pct}% and seats ${r!.supply.seatsVs2019Pct}% against 2019.`,
      `- **Delays:** ${r!.delay.arrDelayPct}% of arrivals were 15+ minutes late, but the window contains ${r!.delay.temporaryEvent.what}.`,
    ].join("\n"),
  ),
  [QUESTIONS.hebrew]: answer(QUESTIONS.hebrew, [newEnglandByGrowth], ([r]) => {
    const strong = (r!.rows as Json[]).filter((x) => x.verdict === "Strong candidate");
    const bos = (r!.rows as Json[]).find((x) => x.iata === "BOS")!;
    return [
      `**${strong.length} מתוך ${r!.rows.length} שדות התעופה בניו אינגלנד הם מועמדים חזקים** להרחבת טרמינל:`,
      "",
      ...strong.map(
        (x) =>
          `- **${x.iata}** (${x.name}): ציון ${x.score}, ${n(x.boardings2025)} עולים למטוס ב-2025, ועוד ${n(x.addedBoardingsTo2035)} עד 2035.`,
      ),
      "",
      `**BOS** מקבל ציון ${bos.score}: העיכובים בנחיתות מצביעים על המסלולים ולא על הטרמינל. הטבלה למטה מציגה את כל שדות התעופה באזור, לפי גודל.`,
    ].join("\n");
  }),
};

mkdirSync(join(ROOT, "e2e/.fixtures"), { recursive: true });
writeFileSync(join(ROOT, "e2e/.fixtures/answers.json"), JSON.stringify(fixtures));
console.log(`e2e fixtures: ${Object.keys(fixtures).length} answers from real tool output`);
