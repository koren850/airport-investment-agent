import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { MAX_429_WAIT_MS, MAX_CALL_RETRIES, Pacer } from "../../evals/rateLimit.js";
import { gapOf, makeEnv, runCases, type Env } from "../../evals/run.js";
import { airportTools } from "../../src/core/index.js";
import { LlmError, type LlmProvider, type ModelTurn } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { REQUEST_TIMEOUT_MS } from "../../src/limits.js";

// A clock the test moves: a sleep only adds to it, so nothing here waits for real.
function fakeTime() {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: () => t,
    pass: (ms: number) => void (t += ms),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
  };
}
const perMinute = (retryAfterMs?: number) =>
  new LlmError("rate_limit", "HTTP 429 Rate limit reached on tokens per minute (TPM): Limit 7000", 429, retryAfterMs);
const says = (text: string): ModelTurn => ({
  message: { role: "assistant", content: text },
  text,
  toolCalls: [],
  finish: "stop",
  usage: { inputTokens: 3, outputTokens: 2 },
});

describe("pacer: calls spaced for a tokens-per-minute limit", () => {
  it("the first call goes at once, the next one waits for the rest of the gap after the last call ended", async () => {
    const time = fakeTime();
    const pacer = new Pacer(65_000, time.clock, time.sleep, () => {});
    await pacer.call("m", async () => time.pass(2_000)); // the call itself takes 2 s
    expect(time.sleeps).toEqual([]);
    time.pass(5_000); // 5 s of tools and grading
    await pacer.call("m", async () => {});
    expect(time.sleeps).toEqual([60_000]);
    expect(pacer.sleptMs).toBe(60_000);
  });

  it("a per-minute 429 waits what the provider asked for plus a second, then sends the same call again", async () => {
    const time = fakeTime();
    const pacer = new Pacer(0, time.clock, time.sleep, () => {});
    let calls = 0;
    const got = await pacer.call("m", async () => {
      if (++calls === 1) throw perMinute(25_700);
      return "answer";
    });
    expect(got).toBe("answer");
    expect(calls).toBe(2);
    expect(time.sleeps).toEqual([26_700]);
  });

  it("a 429 with no time in it waits the gap (a minute when there is no gap); the gap is not added on top", async () => {
    for (const [gapMs, wait] of [
      [65_000, 66_000],
      [0, 61_000],
    ] as const) {
      const time = fakeTime();
      const pacer = new Pacer(gapMs, time.clock, time.sleep, () => {});
      let calls = 0;
      await pacer.call("m", async () => {
        if (++calls === 1) throw perMinute();
      });
      expect(time.sleeps).toEqual([wait]);
    }
  });

  it("gives up after MAX_CALL_RETRIES waits, and never waits on a daily quota or on another failure", async () => {
    const time = fakeTime();
    const pacer = new Pacer(0, time.clock, time.sleep, () => {});
    let calls = 0;
    await expect(
      pacer.call("m", async () => {
        calls++;
        throw perMinute(1_000);
      }),
    ).rejects.toMatchObject({ kind: "rate_limit" });
    expect(calls).toBe(MAX_CALL_RETRIES + 1);

    time.sleeps.length = 0;
    const tooLong = perMinute(MAX_429_WAIT_MS + 1); // over two minutes is no per-minute limit: thrown as a daily quota
    await expect(pacer.call("m", () => Promise.reject(tooLong))).rejects.toMatchObject({
      kind: "rate_limit",
      message: expect.stringMatching(/\[daily quota\]$/),
    });
    const atCap = perMinute(MAX_429_WAIT_MS);
    let tries = 0;
    await pacer.call("m", async () => {
      if (++tries === 1) throw atCap;
    });
    expect(time.sleeps).toEqual([MAX_429_WAIT_MS + 1_000]);
    time.sleeps.length = 0;
    let nan = 0;
    await pacer.call("m", async () => {
      if (++nan === 1) throw perMinute(NaN);
    });
    expect(time.sleeps).toEqual([61_000]); // a wait that is not a number is treated as missing
    time.sleeps.length = 0;
    const daily = new LlmError("rate_limit", "HTTP 429 Rate limit reached on tokens per day (TPD)", 429, 1_000);
    await expect(pacer.call("m", () => Promise.reject(daily))).rejects.toBe(daily);
    const server = new LlmError("server", "HTTP 500", 500);
    await expect(pacer.call("m", () => Promise.reject(server))).rejects.toBe(server);
    expect(time.sleeps).toEqual([]);
  });
});

describe("eval runner with a paced model", () => {
  const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
  const sm5 = [CASES.find((c) => c.id === "sm-5")!];
  // The question is timed with the same fake clock the pacer sleeps on, so the latency below is exact.
  const setup = (
    complete: (time: ReturnType<typeof fakeTime>, req: Parameters<LlmProvider["complete"]>[0]) => Promise<ModelTurn>,
    gapMs = 0,
  ) => {
    const time = fakeTime();
    const provider: LlmProvider = { name: "fake", model: "fake-1", complete: (req) => complete(time, req) };
    const pacer = new Pacer(gapMs, time.clock, time.sleep, () => {});
    const env: Env = { model: "fake", waitMs: 0, pacer, now: time.clock, deps: { providers: [provider], tools: airportTools(), data } };
    return { time, pacer, env };
  };

  it("a 429 in the middle of a question is waited out on that call: the question is not asked again and the wait is not latency", async () => {
    let calls = 0;
    const { time, env } = setup(async (t) => {
      if (++calls === 1) {
        t.pass(1_000); // the refused call took 1 s
        throw perMinute(30_000);
      }
      t.pass(2_000); // the answer took 2 s
      return says("hello after the wait");
    });
    const [row] = await runCases(env, sm5);
    expect(calls).toBe(2);
    expect(time.sleeps).toEqual([31_000]);
    expect(row).toMatchObject({ answeredBy: "fake:fake-1", pass: true, tokens: 5, latencyMs: 3_000 }); // 1 s + 2 s; the 31 s wait is not in it
  });

  it("the gap before a call is not latency either, and waits longer than the 45 s deadline do not time the question out", async () => {
    const { time, pacer, env } = setup(async (t, req) => {
      expect(req.timeoutMs).toBeGreaterThan(0);
      expect(req.timeoutMs).toBeLessThanOrEqual(REQUEST_TIMEOUT_MS); // each call still gets no more than the real deadline has left
      t.pass(2_000);
      return says("ok");
    }, 65_000);
    const rows = await runCases(env, [...sm5, ...sm5]);
    expect(time.sleeps).toEqual([65_000]); // before the second question's call
    expect(pacer.sleptMs).toBe(65_000);
    expect(rows.map((r) => r.latencyMs)).toEqual([2_000, 2_000]);
    expect(rows.every((r) => r.answeredBy === "fake:fake-1")).toBe(true);
  });

  it("the model's own time still counts: once 45 s of it are used, the next call is a timeout", async () => {
    let calls = 0;
    const { env } = setup(async (t) => {
      calls++;
      t.pass(50_000); // the model itself took 50 s and then failed; the agent asks it once more
      throw new LlmError("server", "HTTP 500", 500);
    });
    const [row] = await runCases(env, sm5);
    expect(calls).toBe(1);
    expect(row).toMatchObject({ answeredBy: "none" });
    expect(row!.modelFailures?.join(" ")).toMatch(/timeout/);
  });

  it("a 429 that asks for more than two minutes stops the model like a daily quota", async () => {
    let calls = 0;
    const { time, env } = setup(async () => {
      calls++;
      throw perMinute(MAX_429_WAIT_MS + 1);
    });
    const rows = await runCases(env, [...sm5, ...sm5]);
    expect(calls).toBe(1);
    expect(time.sleeps).toEqual([]);
    expect(rows).toHaveLength(1); // the second case is not run
    expect(rows[0]!.modelFailures?.join(" ")).toMatch(/\[daily quota\]/);
  });
});

describe("--gap", () => {
  it("is a number of seconds, 0 included; anything else is a usage error", () => {
    expect(gapOf(undefined)).toBeUndefined();
    expect(gapOf("0")).toBe(0);
    expect(gapOf("12.5")).toBe(12.5);
    for (const bad of ["abc", "", "-1", "NaN", "Infinity"]) expect(() => gapOf(bad)).toThrow(/usage: --gap/);
  });

  it("--gap 0 keeps the 429 wait: the model still has a pacer, with no spacing", () => {
    process.env.GROQ_API_KEY ??= "test-key";
    process.env.GEMINI_API_KEY ??= "test-key";
    expect(makeEnv("b").pacer?.gapMs).toBe(65_000);
    expect(makeEnv("b", 0).pacer?.gapMs).toBe(0);
    expect(makeEnv("a").pacer).toBeUndefined();
    expect(makeEnv("a", 0).pacer?.gapMs).toBe(0);
  });
});
