// Provider smoke test: a 2-step tool loop and one Hebrew question for each candidate model, and one JSON reply from the judge. It calls the real APIs.
import { errorMessage } from "../src/core/errorMessage.js";
// Risk check before any real work: can each model do a 2-step tool loop through their OpenAI-compatible endpoint?
// Self-contained on purpose (plain fetch, no imports from src), so a failure here is the provider's, not ours.
// Run: npx tsx --env-file=.env scripts/smoke-tools.ts      Needs GEMINI_API_KEY and GROQ_API_KEY.

type Msg = Record<string, any>;
/** One endpoint to test. `key` is the NAME of the env variable that holds the API key. `stripReasoning`: leave the reasoning field out of messages sent back. */
interface Model {
  label: string;
  url: string;
  key: string;
  model: string;
  effort: string;
  stripReasoning?: boolean;
}

// The three candidate models (A and C on Gemini, B on Groq), then the judge model.
const MODELS: Model[] = [
  {
    label: "A",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    key: "GEMINI_API_KEY",
    model: "gemini-3.8-flash",
    effort: "low",
  },
  {
    label: "C",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    key: "GEMINI_API_KEY",
    model: "gemini-3.5-flash-lite",
    effort: "low",
  },
  {
    label: "B",
    url: "https://api.groq.com/openai/v1/chat/completions",
    key: "GROQ_API_KEY",
    model: "qwen/qwen3.8-27b",
    effort: "none",
    stripReasoning: true,
  },
];
const JUDGE: Model = {
  label: "judge",
  url: MODELS[2]!.url,
  key: "GROQ_API_KEY",
  model: "openai/gpt-oss-120b",
  effort: "low",
  stripReasoning: true,
};

// One tool and a canned result for it: the check is about the protocol, not the data.
const TOOLS = [
  {
    type: "function",
    function: {
      name: "lookup_airport",
      description: "Find a US airport by IATA code or name",
      parameters: {
        type: "object",
        properties: { query: { type: "string", minLength: 2, maxLength: 60 } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
];
const FAKE_RESULT = JSON.stringify({
  matches: [{ iata: "SFO", name: "San Francisco International Airport", state: "CA", enpl_2025: 26251850 }],
});

/** One chat completion. Throws on a status that is not 2xx, with the first 300 characters of the body; gives up after 30 s. */
async function chat(m: Model, messages: Msg[], extra: Msg = {}) {
  const sent = m.stripReasoning ? messages.map(({ reasoning, ...rest }) => rest) : messages;
  const t0 = Date.now();
  const res = await fetch(m.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env[m.key]}` },
    body: JSON.stringify({ model: m.model, messages: sent, reasoning_effort: m.effort, max_tokens: 2500, ...extra }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  return {
    message: json.choices[0].message as Msg,
    finish: json.choices[0].finish_reason as string,
    usage: json.usage,
    ms: Date.now() - t0,
  };
}

/** The checks for one model, as one table row. An error is written into the row and not thrown, so the other models still run. */
async function smoke(m: Model) {
  const row: Record<string, unknown> = { model: m.label + " " + m.model };
  try {
    // Step 1: the model should ask for the tool.
    const messages: Msg[] = [{ role: "user", content: "Tell me about SFO airport. Use the tool." }];
    const first = await chat(m, messages, { tools: TOOLS });
    const call = first.message.tool_calls?.[0];
    row["tool call"] = call ? "Y" : "N";
    row["step 1 ms"] = first.ms;
    if (!call) return row;

    // Step 2: send the assistant message back unchanged (extra_content and all) plus a fake tool result.
    messages.push(first.message, { role: "tool", tool_call_id: call.id, content: FAKE_RESULT });
    const second = await chat(m, messages, { tools: TOOLS });
    row["second step"] = second.message.content ? "Y" : "N";
    row["finish_reason"] = second.finish;
    row["step 2 ms"] = second.ms;
    row["tokens in/out"] = `${second.usage?.prompt_tokens}/${second.usage?.completion_tokens}`;
    row["usage"] = JSON.stringify(second.usage);

    // Hebrew: one plain question, answer should contain Hebrew letters.
    const he = await chat(m, [{ role: "user", content: "כמה זה שתיים ועוד שתיים? ענה במשפט אחד בעברית." }]);
    row["hebrew"] = /[֐-׿]/.test(String(he.message.content)) ? "Y" : "N";
    row["hebrew sample"] = String(he.message.content).slice(0, 60);
  } catch (err) {
    row["error"] = errorMessage(err);
  }
  return row;
}

const rows = [];
for (const m of MODELS) rows.push(await smoke(m));
console.table(rows);

// The judge needs no tools: one plain JSON reply.
try {
  const j = await chat(JUDGE, [{ role: "user", content: 'Reply with only this JSON: {"ok": true}' }], {
    response_format: { type: "json_object" },
  });
  console.log(`judge ${JUDGE.model}: ${j.ms} ms, finish=${j.finish}, reply=${String(j.message.content).slice(0, 80)}`);
} catch (err) {
  console.log(`judge ${JUDGE.model}: ${errorMessage(err)}`);
}
