import { describe, expect, it } from "vitest";
import { OpenAiCompatProvider, retryAfterMs } from "../../src/core/llm/openaiCompat.js";
import { makeProviders } from "../../src/core/llm/makeProviders.js";
import { LlmError, type Message } from "../../src/core/llm/provider.js";

// A fake fetch: no network. It records every request and returns what the test gives it.
type Sent = { url: string; headers: Record<string, string>; body: any };
function fake(...replies: (Response | (() => Promise<Response>))[]) {
  const sent: Sent[] = [];
  let i = 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    const r = replies[Math.min(i++, replies.length - 1)]!;
    if (typeof r === "function") return r();
    return r.clone();
  }) as unknown as typeof fetch;
  return { fetchFn, sent };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const completion = (message: object, finish = "stop") =>
  json({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const text = (content: string) => completion({ role: "assistant", content });

const user: Message[] = [{ role: "user", content: "Tell me about SFO" }];
const tools = [{ name: "lookup_airport", description: "d", inputSchema: { type: "object" } }];
const make = (fetchFn: typeof fetch, extra: object = {}) =>
  new OpenAiCompatProvider({
    name: "gemini",
    model: "m1",
    url: "https://example.test/v1/chat/completions",
    apiKey: "KEY",
    effort: "low",
    fetch: fetchFn,
    ...extra,
  });
const failure = (p: OpenAiCompatProvider) =>
  p.complete({ messages: user, tools }).then(
    () => undefined,
    (e: unknown) => e as LlmError,
  );

describe("request", () => {
  it("sends model, effort, max_tokens, tools and the key", async () => {
    const { fetchFn, sent } = fake(text("hi"));
    await make(fetchFn).complete({ messages: user, tools });
    expect(sent[0]!.url).toBe("https://example.test/v1/chat/completions");
    expect(sent[0]!.headers.authorization).toBe("Bearer KEY");
    expect(sent[0]!.body).toMatchObject({ model: "m1", reasoning_effort: "low", max_tokens: 2500, messages: user });
    expect(sent[0]!.body.tools[0]).toEqual({
      type: "function",
      function: { name: "lookup_airport", description: "d", parameters: { type: "object" } },
    });
  });

  it("sends no tools field when there are no tools", async () => {
    const { fetchFn, sent } = fake(text("hi"));
    await make(fetchFn).complete({ messages: user, tools: [] });
    expect(sent[0]!.body.tools).toBeUndefined();
  });
});

describe("replies", () => {
  it("text reply", async () => {
    const turn = await make(fake(text("Hello")).fetchFn).complete({ messages: user, tools });
    expect(turn).toMatchObject({ text: "Hello", finish: "stop", toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 } });
  });

  it("tool call: the JSON string of arguments becomes an object", async () => {
    const msg = {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "lookup_airport", arguments: '{"query":"SFO"}' } }],
    };
    const turn = await make(fake(completion(msg, "tool_calls")).fetchFn).complete({ messages: user, tools });
    expect(turn.toolCalls).toEqual([{ id: "c1", name: "lookup_airport", input: { query: "SFO" } }]);
    expect(turn.message).toEqual(msg);
  });

  it("arguments that are not JSON reach the agent as undefined input, so zod rejects them", async () => {
    const msg = {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "lookup_airport", arguments: "{oops" } }],
    };
    const turn = await make(fake(completion(msg, "tool_calls")).fetchFn).complete({ messages: user, tools });
    expect(turn.toolCalls[0]!.input).toBeUndefined();
  });

  it("truncated reply keeps finish=length for the agent to see", async () => {
    const turn = await make(fake(completion({ role: "assistant", content: "cut" }, "length")).fetchFn).complete({ messages: user, tools });
    expect(turn.finish).toBe("length");
  });
});

describe("failures", () => {
  const cases: [string, Response, string, number | undefined][] = [
    ["429", json({ error: "slow down" }, 429), "rate_limit", 429],
    ["500", json({ error: "boom" }, 500), "server", 500],
    ["400", json({ error: "bad request" }, 400), "client", 400],
    ["401", json({ error: "bad key" }, 401), "auth", 401],
    ["empty reply", text(""), "empty", undefined],
    ["no choices", json({ choices: [] }), "empty", undefined],
    ["bad JSON", new Response("<html>gateway</html>", { status: 200 }), "bad_json", undefined],
  ];
  for (const [name, reply, kind, status] of cases) {
    it(name, async () => {
      const err = await failure(make(fake(reply).fetchFn));
      expect(err).toBeInstanceOf(LlmError);
      expect(err).toMatchObject({ kind, status });
    });
  }

  it("a 429 carries the wait the provider asked for: the retry-after header, or Groq's 'try again in' text", async () => {
    const withHeader = new Response(JSON.stringify({ error: "slow down" }), { status: 429, headers: { "retry-after": "25.7" } });
    expect(await failure(make(fake(withHeader).fetchFn))).toMatchObject({ kind: "rate_limit", retryAfterMs: 25_700 });
    const groq = {
      error: {
        message: "Rate limit reached on tokens per minute (TPM): Limit 7000, Used 5200, Requested 4800. Please try again in 1m5.3s.",
      },
    };
    expect(await failure(make(fake(json(groq, 429)).fetchFn))).toMatchObject({ kind: "rate_limit", retryAfterMs: 65_300 });
    expect(retryAfterMs(null, "Please try again in 870ms.")).toBe(870);
    expect(retryAfterMs(null, "Please try again in 12.5s.")).toBe(12_500);
    expect(retryAfterMs(null, "slow down")).toBeUndefined();
    expect(retryAfterMs(null, "Please try again in 1.2.3s.")).toBeUndefined(); // not a number: no wait given
    expect(retryAfterMs("soon", "Please try again in 5s.")).toBe(5_000);
    expect((await failure(make(fake(json({ error: "slow down" }, 429)).fetchFn)))!.retryAfterMs).toBeUndefined();
    expect((await failure(make(fake(json({ error: "try again in 5s" }, 500)).fetchFn)))!.retryAfterMs).toBeUndefined(); // only a 429
  });

  it("timeout: the request is aborted after timeoutMs", async () => {
    // A server that never answers: the promise only settles when the abort signal fires.
    const fetchFn = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const err = await failure(make(fetchFn, { timeoutMs: 20 }));
    expect(err).toMatchObject({ kind: "timeout" });
  });

  it("timeout while reading the body is a timeout too", async () => {
    const fetchFn = ((_url: string, init: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
      })) as unknown as typeof fetch;
    expect(await failure(make(fetchFn, { timeoutMs: 20 }))).toMatchObject({ kind: "timeout" });
  });

  it("a tool call without a function is a model failure, not a crash", async () => {
    const msg = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function" }] };
    expect(await failure(make(fake(completion(msg, "tool_calls")).fetchFn))).toMatchObject({ kind: "bad_json" });
  });

  it("a network error is a server-side failure the chain can survive", async () => {
    const fetchFn = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await failure(make(fetchFn))).toMatchObject({ kind: "server" });
  });
});

describe("the assistant message goes back unchanged", () => {
  const withSignature = {
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "c1",
        type: "function",
        function: { name: "lookup_airport", arguments: '{"query":"SFO"}' },
        extra_content: { google: { thought_signature: "SIG" } },
      },
    ],
  };
  const toolResult: Message = { role: "tool", tool_call_id: "c1", content: "{}" };

  it("keeps tool_calls[i].extra_content (the Gemini thought signature) in the second request", async () => {
    const { fetchFn, sent } = fake(completion(withSignature, "tool_calls"), text("done"));
    const p = make(fetchFn);
    const first = await p.complete({ messages: user, tools });
    await p.complete({ messages: [...user, first.message, toolResult], tools });
    expect(sent[1]!.body.messages[1]).toEqual(withSignature);
    expect(sent[1]!.body.messages[1].tool_calls[0].extra_content.google.thought_signature).toBe("SIG");
  });

  it("Groq: the reasoning field is stripped from the echoed message, the stored message is untouched", async () => {
    const msg = { role: "assistant", content: "x", reasoning: "thinking..." };
    const { fetchFn, sent } = fake(completion(msg), text("ok"));
    const p = make(fetchFn, { stripReasoning: true });
    const first = await p.complete({ messages: user, tools });
    expect(first.message.reasoning).toBe("thinking...");
    await p.complete({ messages: [...user, first.message], tools });
    expect(sent[1]!.body.messages[1]).toEqual({ role: "assistant", content: "x" });
  });

  it("without stripReasoning the message is sent as received", async () => {
    const msg = { role: "assistant", content: "x", reasoning: "thinking..." };
    const { fetchFn, sent } = fake(completion(msg), text("ok"));
    const p = make(fetchFn);
    const first = await p.complete({ messages: user, tools });
    await p.complete({ messages: [...user, first.message], tools });
    expect(sent[1]!.body.messages[1]).toEqual(msg);
  });
});

describe("the last step of a turn: no tools offered", () => {
  it("every real model gets a request with no tools field and its tool history kept, and the text comes back", async () => {
    const history: Message[] = [
      ...user,
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "lookup_airport", arguments: '{"query":"SFO"}' } }],
      },
      { role: "tool", tool_call_id: "c1", content: '{"matches":[]}' },
    ];
    const { fetchFn, sent } = fake(text("answer"));
    for (const p of makeProviders({ MODEL_CHAIN: "a,b,c", GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }, fetchFn)) {
      expect((await p.complete({ messages: history, tools: [] })).text).toBe("answer");
      expect(sent.at(-1)!.body).not.toHaveProperty("tools");
      expect(sent.at(-1)!.body.messages).toHaveLength(3);
    }
    expect(sent).toHaveLength(3);
  });
});
