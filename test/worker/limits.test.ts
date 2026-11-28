import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { RATE_LIMIT } from "../../src/limits.js";

it("wrangler.jsonc ratelimits say the same as RATE_LIMIT in src/limits.ts", () => {
  const text = readFileSync("wrangler.jsonc", "utf8")
    .split("\n")
    .map((l) => l.replace(/(^|\s)\/\/.*$/, ""))
    .join("\n");
  const cfg = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as {
    ratelimits: { name: string; simple: { limit: number; period: number } }[];
  };
  const chat = cfg.ratelimits.find((r) => r.name === "CHAT_LIMITER")!;
  expect(chat.simple).toEqual({ limit: RATE_LIMIT.requests, period: RATE_LIMIT.perSeconds });
});
