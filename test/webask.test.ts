import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { HISTORY_TURN_CHARS, HISTORY_TURNS } from "../src/limits.js";
import { clientHistory, cliLine } from "../web/src/ask.js";

it("the page sends only the last HISTORY_TURNS turns, each cut to the cap", () => {
  const turns = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
    content: `${i}`.padEnd(HISTORY_TURN_CHARS + 500, "x"),
  }));
  const out = clientHistory(turns);
  expect(out).toHaveLength(HISTORY_TURNS);
  expect(out.every((t) => t.content.length === HISTORY_TURN_CHARS)).toBe(true);
  expect(out.at(-1)!.content.startsWith("29")).toBe(true);
  expect(out[0]!.role).toBe("user");
});

it("the copy-paste CLI line is shell-safe: the shell hands the question back unchanged", () => {
  for (const q of ["plain", `it's "quoted"`, "$(touch /tmp/pwned) `id` $HOME ; rm -rf /", "a'b'c", "line\nbreak", "עברית ' מרכאה"]) {
    const line = cliLine(q).replace("npm run airport -- ask ", "printf %s ").replace(" --trace", "");
    expect(execFileSync("sh", ["-c", line], { encoding: "utf8" })).toBe(q);
  }
  expect(cliLine("it's")).toBe(`npm run airport -- ask 'it'\\''s' --trace`);
});

import { loadSummary, MISSING } from "../web/src/loadSummary.js";

it("a missing summary.json (HTML from the SPA fallback) gives the friendly message", async () => {
  const html = async () => new Response("<!doctype html><html></html>", { status: 200, headers: { "content-type": "text/html" } });
  await expect(loadSummary(html as typeof fetch)).rejects.toThrow(MISSING);
  await expect(loadSummary((async () => new Response("no", { status: 404 })) as typeof fetch)).rejects.toThrow(MISSING);
  const ok = async () => Response.json({ tag: "t" });
  await expect(loadSummary(ok as typeof fetch)).resolves.toMatchObject({ tag: "t" });
});
