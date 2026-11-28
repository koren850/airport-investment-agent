// One way to wait out a 429, for the runner and the judge.

export const MAX_WAITS = 4;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A 429 for the day's quota ("tokens per day (TPD)", "requests per day") does not clear in a minute: waiting is pointless. */
export const isDailyQuota = (failure: string): boolean => /rate_limit/.test(failure) && /per day|\bTPD\b|\bRPD\b/i.test(failure);

/**
 * Runs `attempt` again after `waitMs` while it says it was rate limited, up to MAX_WAITS waits.
 * It stops at once on a daily-quota 429. The last attempt is returned, limited or not.
 */
export async function waitOn429<T extends { limited: boolean; failures: string[] }>(attempt: () => Promise<T>, waitMs: number, label: string): Promise<T> {
  for (let waits = 0; ; waits++) {
    const got = await attempt();
    if (!got.limited || got.failures.some(isDailyQuota) || waits === MAX_WAITS) return got;
    console.log(`  429 on ${label}: waiting ${waitMs / 1000}s, then the same model again`);
    await sleep(waitMs);
  }
}
