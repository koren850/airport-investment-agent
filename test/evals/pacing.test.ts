import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { MAX_CALL_RETRIES, Pacer } from "../../evals/rateLimit.js";
import { runCases, type Env } from "../../evals/run.js";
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
    const daily = new LlmError("rate_limit", "HTTP 429 Rate limit reached on tokens per day (TPD)", 429, 1_000);
    await expect(pacer.call("m", () => Promise.reject(daily))).rejects.toBe(daily);
    const server = new LlmError("server", "HTTP 500", 500);
    await expect(pacer.call("m", () => Promise.reject(server))).rejects.toBe(server);
    expect(time.sleeps).toEqual([]);
  });
});

describe("eval runner with a paced model", () => {
  const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
  const envOf = (provider: LlmProvider, pacer: Pacer): Env => ({
    model: "fake",
    waitMs: 0,
    pacer,
    deps: { providers: [provider], tools: airportTools(), data },
  });

  it("a 429 in the middle of a question is waited out on that call: the question is not asked again and the wait is not latency", async () => {
    const time = fakeTime();
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        if (++calls === 1) throw perMinute(30_000);
        return says("hello after the wait");
      },
    };
    const pacer = new Pacer(0, time.clock, time.sleep, () => {});
    const [row] = await runCases(envOf(provider, pacer), [CASES.find((c) => c.id === "sm-5")!]);
    expect(calls).toBe(2);
    expect(time.sleeps).toEqual([31_000]);
    expect(row).toMatchObject({ answeredBy: "fake:fake-1", pass: true, tokens: 5 });
    expect(row!.latencyMs).toBeLessThan(5_000); // the 31 s were a fake sleep, and a real one would be taken off the clock the same way
  });

  it("the waits are taken off the clock: slept time longer than the 45 s deadline does not time the question out", async () => {
    const pacer = new Pacer(
      0,
      Date.now,
      async () => {},
      () => {},
    );
    pacer.sleptMs = 10 * 60_000; // ten minutes of waiting so far in this run
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete(req) {
        calls++;
        expect(req.timeoutMs).toBeGreaterThan(0);
        expect(req.timeoutMs).toBeLessThanOrEqual(REQUEST_TIMEOUT_MS); // each call still gets no more than the real deadline has left
        return says("ok");
      },
    };
    const [row] = await runCases(envOf(provider, pacer), [CASES.find((c) => c.id === "sm-5")!]);
    expect(calls).toBe(1);
    expect(row).toMatchObject({ answeredBy: "fake:fake-1" });
  });

  it("the model's own time still counts: once 45 s of it are used, the next call is a timeout", async () => {
    const pacer = new Pacer(
      0,
      Date.now,
      async () => {},
      () => {},
    );
    // The runner's clock is Date.now() - sleptMs, so taking 50 s off the total before a call is the model having used 50 s of its own time.
    const inTurn = pacer.call.bind(pacer);
    pacer.call = (label, send) => {
      pacer.sleptMs -= 50_000;
      return inTurn(label, send);
    };
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        calls++;
        return says("too late");
      },
    };
    const [row] = await runCases(envOf(provider, pacer), [CASES.find((c) => c.id === "sm-5")!]);
    expect(calls).toBe(0);
    expect(row).toMatchObject({ answeredBy: "none" });
    expect(row!.modelFailures?.join(" ")).toMatch(/timeout/);
  });
});
