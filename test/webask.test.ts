import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { HISTORY_TURN_CHARS, HISTORY_TURNS } from "../src/limits.js";
import { addStep, clientHistory, cliLine, cliParts, readAnswer, UNFINISHED } from "../web/src/ask.js";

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

/** A streamed body cut into the given pieces, to show that a line split across two reads is put back together. */
const streamed = (pieces: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of pieces) c.enqueue(new TextEncoder().encode(p));
        c.close();
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );

it("a streamed answer: status lines go to the page as they come, the answer is the last line", async () => {
  const seen: string[] = [];
  const body = '{"status":"Reading the question"}\n{"status":"בודק עיכובים ב-SFO"}\n{"answer":{"reply":"done"}}\n';
  const cut = [body.slice(0, 10), body.slice(10, 61), body.slice(61)]; // the second cut falls inside a Hebrew letter's line
  expect(await readAnswer(streamed(cut), (s) => seen.push(s))).toEqual({ reply: "done" });
  expect(seen).toEqual(["Reading the question", "בודק עיכובים ב-SFO"]);
});

it("a stream that ends without an answer, or with an error line, asks to try again; a plain JSON body is read as before", async () => {
  await expect(readAnswer(streamed(['{"status":"x"}\n{"error":"internal"}\n']), () => {})).rejects.toThrow(UNFINISHED);
  await expect(readAnswer(streamed(['{"status":"x"}\n']), () => {})).rejects.toThrow("Could not finish the answer. Try again.");
  expect(await readAnswer(Response.json({ reply: "plain" }), () => {})).toEqual({ reply: "plain" });
  await expect(readAnswer(new Response("<html>login</html>", { headers: { "content-type": "text/html" } }), () => {})).rejects.toThrow(
    SyntaxError,
  );
});

it("the CLI line in pieces is the same line, with the question as the middle piece", () => {
  for (const q of ["plain", "a'b", "מה הביקוש שלא נענה ב-SFO ולמה?"]) expect(cliParts(q).join("")).toBe(cliLine(q));
  expect(cliParts("מה הביקוש?")).toEqual(["npm run airport -- ask '", "מה הביקוש?", "' --trace"]);
});

it("a progress step is listed once: a repeat right away is dropped, a later repeat becomes the newest step", () => {
  const writing = "מכין את התשובה";
  let steps: string[] = [];
  for (const line of ["קורא את השאלה", "מאתר את SFO", writing, writing, "בודק סימני ביקוש ב-SFO", writing]) steps = addStep(steps, line);
  expect(steps).toEqual(["קורא את השאלה", "מאתר את SFO", "בודק סימני ביקוש ב-SFO", writing]);
  const same = ["a", "b"];
  expect(addStep(same, "b")).toBe(same); // nothing new: the same list, so the page does not draw again
});
