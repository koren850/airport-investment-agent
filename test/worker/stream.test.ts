import { describe, expect, it, vi } from "vitest";
import { MockProvider } from "../../src/core/llm/mock.js";
import type { LlmProvider } from "../../src/core/llm/provider.js";
import { handle } from "../../src/worker/index.js";

// /api/ask with "Accept: application/x-ndjson": status lines while the agent works, then the answer as the last line.
function makeEnv(over: Record<string, unknown> = {}) {
  const writes: unknown[][] = [];
  const stmt = (params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(p),
    first: async () => ({}),
    all: async () => ({ results: [] }),
    run: async () => (writes.push(params), { success: true }),
  });
  const env = {
    DEMO_ENABLED: "true",
    COMMIT: "t",
    ACCESS_DISABLED: "true",
    CHAT_LIMITER: { limit: async () => ({ success: true }) },
    DB: { prepare: () => stmt() },
    ...over,
  } as unknown as Env;
  return { env, writes };
}
const ctxOf = () => {
  const p: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (x: Promise<unknown>) => void p.push(x) }, done: () => Promise.all(p) };
};
const ask = (message: string, accept?: string) =>
  new Request("https://localhost/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", ...(accept ? { accept } : {}) },
    body: JSON.stringify({ message }),
  });
const NDJSON = "application/x-ndjson";
// First call: add the two numbers of the question (calculate needs no database). Second call: answer.
const scripted: LlmProvider = {
  name: "scripted",
  model: "scripted",
  async complete({ messages }) {
    const usage = { inputTokens: 0, outputTokens: 0 };
    if (messages.at(-1)!.role === "tool")
      return { message: { role: "assistant", content: "120" }, text: "120", finish: "stop", toolCalls: [], usage };
    const toolCalls = [{ id: "1", name: "calculate", input: { a: 100, op: "add", b: 20 } }];
    return { message: { role: "assistant", content: null }, text: "", finish: "tool_calls", toolCalls, usage };
  },
};
const deps = { providers: (): LlmProvider[] => [scripted] };
const QUESTION = "What is 100 plus 20?";
const linesOf = async (res: Response) =>
  (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { status?: string; answer?: Record<string, unknown>; error?: string });

describe("/api/ask as a stream", () => {
  it("sends status lines, then the same answer the JSON path gives, and writes one audit row", async () => {
    const { env, writes } = makeEnv();
    const { ctx, done } = ctxOf();
    const res = await handle(ask(QUESTION, NDJSON), env, ctx, deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(NDJSON);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const lines = await linesOf(res);
    await done();

    expect(writes).toHaveLength(1); // one audit row for the streamed question
    expect(lines.slice(0, -1).map((l) => l.status)).toEqual(["Reading the question", "Calculating", "Working on the answer"]);
    const answer = lines.at(-1)!.answer!;
    expect(answer).toMatchObject({ reply: "120", model: "scripted", finish: "stop" });

    const plain = (await (await handle(ask(QUESTION), env, ctxOf().ctx, deps)).json()) as Record<string, unknown>;
    expect(answer.reply).toBe(plain.reply);
    expect(Object.keys(answer).sort()).toEqual(Object.keys(plain).sort());
  });

  it("without the Accept header the answer is one JSON body, as before", async () => {
    const { env } = makeEnv();
    const res = await handle(ask("hello there"), env, ctxOf().ctx, { providers: () => [new MockProvider()] });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject({ reply: expect.any(String), model: "mock" });
  });

  it("the gate answers before any stream starts: plain JSON errors with their status", async () => {
    const off = await handle(ask("hi", NDJSON), makeEnv({ DEMO_ENABLED: "false" }).env, ctxOf().ctx, deps);
    expect([off.status, off.headers.get("content-type")]).toEqual([503, expect.stringContaining("application/json")]);
    const limited = makeEnv({ CHAT_LIMITER: { limit: async () => ({ success: false }) } }).env;
    expect((await handle(ask("hi", NDJSON), limited, ctxOf().ctx, deps)).status).toBe(429);
    const noAccess = await handle(ask("hi", NDJSON), makeEnv({ ACCESS_DISABLED: "" }).env, ctxOf().ctx, deps);
    expect(noAccess.status).toBe(403);
  });

  it("a Hebrew question gets Hebrew status lines", async () => {
    const res = await handle(ask("מה העיכובים ב-SFO?", NDJSON), makeEnv().env, ctxOf().ctx, deps);
    expect((await linesOf(res))[0]!.status).toBe("קורא את השאלה");
  });

  it("when every model fails the stream still ends with an answer, never with the provider's error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken: LlmProvider = {
      name: "x",
      model: "x",
      complete: async () => {
        throw new Error("secret upstream detail");
      },
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, done } = ctxOf();
    const res = await handle(ask("hello", NDJSON), makeEnv().env, ctx, { providers: () => [broken] });
    const text = await res.text();
    await done();
    expect(text).not.toContain("secret upstream detail");
    const last = JSON.parse(text.trim().split("\n").at(-1)!) as { answer: { reply: string; finish: string } };
    expect(last.answer).toMatchObject({ finish: "error", reply: "Something went wrong on my side. Please try again in a minute." });
    warn.mockRestore();
    err.mockRestore();
  });
});
