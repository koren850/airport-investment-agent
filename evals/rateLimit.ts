// Rate-limit handling shared by the eval runner and the judge: waitOn429 asks a whole question again, Pacer spaces and retries single model calls.
import { LlmError, type LlmProvider } from "../src/core/llm/provider.js";

// One way to wait out a 429, for the runner and the judge.

/** How many times waitOn429 waits before it gives up and returns the limited attempt. */
export const MAX_WAITS = 4;
/** Resolves after `ms` milliseconds. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A 429 for the day's quota does not clear in a minute: waiting is pointless. Groq says "tokens per day (TPD)" or "requests per day";
 * Gemini names it in details[].quotaId ("...PerDay..."), which can be cut from the message, so the adapter appends "[daily quota]"
 * after reading the raw body. (The Gemini wording is from Google's documented error shape, not from a live 429 here.)
 */
export const isDailyQuota = (failure: string): boolean =>
  /rate_limit/.test(failure) && /per ?day|\bTPD\b|\bRPD\b|\[daily quota\]/i.test(failure);

/**
 * Runs `attempt` again after `waitMs` while it says it was rate limited, up to MAX_WAITS waits.
 * It stops at once on a daily-quota 429. The last attempt is returned, limited or not.
 */
export async function waitOn429<T extends { limited: boolean; failures: string[] }>(
  attempt: () => Promise<T>,
  waitMs: number,
  label: string,
): Promise<T> {
  for (let waits = 0; ; waits++) {
    const got = await attempt();
    if (!got.limited || got.failures.some(isDailyQuota) || waits === MAX_WAITS) return got;
    console.log(`  429 on ${label}: waiting ${waitMs / 1000}s, then the same model again`);
    await sleep(waitMs);
  }
}

/**
 * Model calls spaced for a tokens-per-minute limit that one call nearly fills (Groq's free tier: a call here is 4-5k input tokens).
 * Two calls of one question would otherwise meet a 429 every time, and asking the whole question again meets it again.
 * - `gapMs`: a call starts no sooner than this after the last one ended (0 = no spacing, only the 429 wait below).
 * - a per-minute 429 waits what the provider asked for (retry-after), or `gapMs`, or a minute, plus a second, and sends the same call again,
 *   up to MAX_CALL_RETRIES times. A daily-quota 429 is thrown at once, and so is one that asks for more than MAX_429_WAIT_MS:
 *   a per-minute limit never needs that long, so it is marked "[daily quota]" and the runner stops the model.
 * `sleptMs` is all the time spent waiting: the runner takes it off the clock, so latency and the 45 s deadline count only the model's own time.
 */
export const MAX_CALL_RETRIES = 5;
const RETRY_MARGIN_MS = 1_000;
const DEFAULT_429_WAIT_MS = 60_000;
/** A 429 that asks for a longer wait than this is treated as a daily quota (see above). */
export const MAX_429_WAIT_MS = 120_000;

/** The pacer described above. One instance keeps one timeline: it remembers when its last call ended and adds up the time it slept. */
export class Pacer {
  sleptMs = 0;
  private lastEnd = -Infinity;
  constructor(
    readonly gapMs: number,
    private clock: () => number = Date.now,
    private sleepFn: (ms: number) => Promise<unknown> = sleep,
    private log: (line: string) => void = console.log,
  ) {}

  private async wait(ms: number) {
    if (ms <= 0) return;
    await this.sleepFn(ms);
    this.sleptMs += ms;
  }

  /** Runs one model call in its turn. */
  async call<T>(label: string, send: () => Promise<T>): Promise<T> {
    await this.wait(this.lastEnd + this.gapMs - this.clock());
    for (let retries = 0; ; retries++) {
      try {
        return await send();
      } catch (err) {
        const perMinute = err instanceof LlmError && err.kind === "rate_limit" && !isDailyQuota(err.message);
        if (!perMinute || retries === MAX_CALL_RETRIES) throw err;
        const asked = Number.isFinite(err.retryAfterMs) ? err.retryAfterMs! : undefined; // a wait that is not a number is no wait given
        if (asked !== undefined && asked > MAX_429_WAIT_MS) {
          const detail = `${err.message.replace(/^rate_limit: /, "")} (asked to wait ${Math.round(asked / 1000)} s, more than ${MAX_429_WAIT_MS / 1000} s) [daily quota]`;
          throw new LlmError("rate_limit", detail, err.status, asked);
        }
        const waitMs = (asked ?? (this.gapMs || DEFAULT_429_WAIT_MS)) + RETRY_MARGIN_MS;
        this.log(`  429 on ${label}: waiting ${(waitMs / 1000).toFixed(1)}s, then the same call again`);
        await this.wait(waitMs); // this is the whole wait: the gap is not added on top
      } finally {
        this.lastEnd = this.clock();
      }
    }
  }
}

/** A provider whose every call goes through the pacer (the judge on Groq: no deadline to keep, only the 429 wait). */
export const pacedProvider = (p: LlmProvider, pacer: Pacer): LlmProvider => ({
  name: p.name,
  model: p.model,
  complete: (req) => pacer.call(`${p.name}:${p.model}`, () => p.complete(req)),
});
