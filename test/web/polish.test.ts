import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/index.js";
import { FLAGS, WEIGHTS } from "../../src/core/scoring/config.js";
import { BASE, forReader, NOTES } from "../../src/core/tools/baseNotes.js";
import { MAX_MESSAGE_CHARS, REQUEST_TIMEOUT_MS } from "../../src/limits.js";
import { askError, charCount, clampChars, CLIENT_TIMEOUT_MS, isSendKey, requestError, timeoutSignal } from "../../web/src/ask.js";
import { viewOf } from "../../web/src/view.js";
import { assumptionsIn, dirFor, flagText, type Labels, labelsFor } from "../../web/src/labels.js";
import { createLock } from "../../web/src/lock.js";
import { hasSummary, weightNote } from "../../web/src/rerank.js";
import type { RankedRow } from "../../web/src/types.js";
import { FULL_BOX, locate, MAP_HEIGHT, MAP_WIDTH, zoomBox } from "../../web/src/usProjection.js";

const at = (lat: number, lon: number) => locate(lat, lon)!;

describe("zoomBox", () => {
  const newEngland = [at(42.36, -71.01), at(41.73, -71.43), at(44.8, -68.8), at(43.64, -70.3), at(41.94, -72.68)];
  it("zooms to a small area, keeps the page's aspect ratio, and holds every point inside", () => {
    const box = zoomBox(newEngland);
    expect(box).not.toBe(FULL_BOX);
    expect(box.w).toBeLessThan(MAP_WIDTH / 2);
    expect(box.w / box.h).toBeCloseTo(MAP_WIDTH / MAP_HEIGHT, 5);
    for (const [x, y] of newEngland) {
      expect(x).toBeGreaterThanOrEqual(box.x);
      expect(x).toBeLessThanOrEqual(box.x + box.w);
      expect(y).toBeGreaterThanOrEqual(box.y);
      expect(y).toBeLessThanOrEqual(box.y + box.h);
    }
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.w).toBeLessThanOrEqual(MAP_WIDTH);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.h).toBeLessThanOrEqual(MAP_HEIGHT);
  });
  it("one airport does not fill the screen", () => expect(zoomBox([at(42.36, -71.01)]).w).toBeGreaterThanOrEqual(220));
  it("a spread-out answer, or no points, shows the whole map", () => {
    expect(zoomBox([at(42.36, -71.01), at(34.05, -118.4)])).toBe(FULL_BOX);
    expect(zoomBox([])).toBe(FULL_BOX);
  });
  it("a point at the page edge stays inside the page", () => {
    const box = zoomBox([
      [2, 3],
      [10, 20],
    ]);
    expect(box.x).toBe(0);
    expect(box.y).toBe(0);
  });
});

describe("submit lock", () => {
  it("lets one of two same-tick submits through, and the next after release", () => {
    const lock = createLock();
    expect([lock.acquire(), lock.acquire()]).toEqual([true, false]);
    lock.release();
    expect(lock.acquire()).toBe(true);
  });
});

describe("labels", () => {
  const en = labelsFor("en"),
    he = labelsFor("he");
  // Every text of a language, by key: plain strings, the values of a record, and what a template gives for sample arguments.
  const texts = (t: Labels): [string, string][] =>
    Object.entries(t).flatMap(([k, v]): [string, string][] =>
      typeof v === "string"
        ? [[k, v]]
        : typeof v === "function"
          ? [[k, (v as (...a: unknown[]) => string)(...Array.from({ length: v.length }, () => "7"))]]
          : Object.entries(v).map(([k2, v2]): [string, string] => [`${k}.${k2}`, v2]),
    );
  it("has the same keys in both languages, all filled", () => {
    expect(texts(he).map(([k]) => k)).toEqual(texts(en).map(([k]) => k));
    for (const [, v] of [...texts(he), ...texts(en)]) expect(v.length).toBeGreaterThan(0);
  });
  it("every Hebrew text is Hebrew, and no English text is", () => {
    const hebrew = /[\u0590-\u05FF]/;
    const same = ["verdict"]; // English keeps the text the scoring returned; Hebrew looks the rule up (next test)
    for (const [k, v] of texts(he)) if (!same.includes(k)) expect(v, k).toMatch(hebrew);
    for (const [k, v] of texts(en)) expect(v, k).not.toMatch(hebrew);
  });
  it("the verdict is in Hebrew for every rule of the scoring, and falls back to the scoring's text without a rule", () => {
    const rules = ["insufficient_data", "airside", "law", "recent_project", "not_now", "strong", "strong_dampened", "watch", "low"];
    for (const rule of rules) expect(he.verdict(rule, "Watchlist"), rule).toMatch(/[\u0590-\u05FF]/);
    expect(he.verdict(undefined, "Watchlist")).toBe("Watchlist");
    expect(en.verdict("strong", "Strong candidate")).toBe("Strong candidate");
  });
  it("a flag is shown in words in both languages, with the scoring's reason behind it; an unknown id is shown as it is", () => {
    for (const id of Object.keys(FLAGS)) {
      expect(flagText(en, id).label, id).not.toContain("_");
      expect(flagText(he, id).label, id).toMatch(/[\u0590-\u05FF]/);
    }
    expect(flagText(en, "cap_binds")).toEqual({ label: "Legal cap reached", why: FLAGS.cap_binds.reason });
    // the Hebrew reason carries the same thresholds as the scoring's own reason (config.ts): same numbers, in the same order
    const numbers = (s: string) => s.match(/\d[\d,.]*/g) ?? [];
    for (const id of Object.keys(FLAGS) as (keyof typeof FLAGS)[]) expect(numbers(he.flagWhy[id]), id).toEqual(numbers(FLAGS[id].reason));
    expect(flagText(he, "from_a_newer_server")).toEqual({ label: "from_a_newer_server", why: "from_a_newer_server" });
  });
  it("Hebrew has its own text for fixed assumption lines and a note for the rest; English has neither", () => {
    expect(assumptionsIn("en")).toBeUndefined();
    const local = assumptionsIn("he")!;
    expect(local.note).toMatch(/[\u0590-\u05FF]/);
    for (const [line, text] of Object.entries(local.lines)) {
      expect(line).not.toMatch(/[\u0590-\u05FF]/);
      expect(text, line).toMatch(/[\u0590-\u05FF]/);
    }
    expect(local.lines["a line no tool writes"]).toBeUndefined();
    // every key is still a line some tool writes: when a tool line changes, this fails and the Hebrew is redone
    const tools = ["airportTools.ts", "baseNotes.ts", "calculate.ts", "lookupAirport.ts"]
      .map((f) => readFileSync(join(import.meta.dirname, "../../src/core/tools", f), "utf8"))
      .join("\n");
    // (the lines of baseNotes.ts are keyed by the constant, so they are that text by construction)
    const fixed = new Set<string>([...BASE, ...Object.values(NOTES)]);
    for (const line of Object.keys(local.lines)) if (!fixed.has(line)) expect(tools, line).toContain(JSON.stringify(line));
    for (const line of [BASE[0]!, ...Object.values(NOTES)]) expect(local.lines[line], line).toMatch(/[\u0590-\u05FF]/);
  });
  it("words meant for the model are not shown to the reader; the model's line keeps them", () => {
    expect(NOTES.congestionIndex).toContain("(write it as 'N of 100')");
    expect(forReader(NOTES.congestionIndex)).toBe(
      "The congestion index is a value from 0 to 100, built from percentiles among the large and medium hubs. It is operational only (delays, flights per runway, load factor). Caps and curfews are listed next to it, never inside it.",
    );
    expect(forReader(NOTES.delayRate)).toBe(NOTES.delayRate);
  });
  it("no assumption line names a field of the tool result", async () => {
    const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
    const run = async (name: string, input: unknown) => {
      const tool = airportTools().find((t) => t.name === name)!;
      return ((await tool.run(tool.schema.parse(input) as never, { data })) as { assumptions: string[] }).assumptions;
    };
    const lines = [
      ...(await run("get_delay_stats", { airports: ["LAX", "SNA"] })),
      ...(await run("get_unmet_demand_proxies", { airport: "SFO" })), // SFO has a temporary event in the delay window
      ...(await run("get_route_mix", { airport: "ANC", year: 2024 })),
      ...(await run("score_airports", {})),
    ];
    expect(lines).toContain(NOTES.temporaryEvent);
    // a backtick, a dotted path or a camelCase word is a name from the code, not a word for a reader
    for (const line of lines) expect(line, line).not.toMatch(/`|\b[a-z]+\.[a-z]+[A-Z]|\b[a-z]+[A-Z][a-z]+[A-Z]?/);
  });
  it("sets the direction from the answer language", () => expect([dirFor("he"), dirFor("en")]).toEqual(["rtl", "ltr"]));
});

describe("message length", () => {
  it("a 400 for an over-long message gets the friendly text; other errors keep the server's", () => {
    expect(askError(400, "x".repeat(MAX_MESSAGE_CHARS + 1), "message must be 1-1000")).toBe(
      `Message is too long (max ${MAX_MESSAGE_CHARS} characters)`,
    );
    expect(askError(400, "short", "Body must be JSON.")).toBe("Body must be JSON.");
    expect(askError(500, "short")).toBe("Request failed (500)");
  });
  it("cuts on code points, never inside an emoji", () => {
    expect(clampChars("a😀b😀", 3)).toBe("a😀b");
    expect(clampChars("short", 10)).toBe("short");
    expect(charCount(clampChars("😀".repeat(MAX_MESSAGE_CHARS + 5)))).toBe(MAX_MESSAGE_CHARS);
  });
  it("counts code points like the server", () => expect(charCount("a😀")).toBe(2));
});

describe("weight note", () => {
  it("shows the production weight, or says the question changed it", () => {
    expect(weightNote("growth", WEIGHTS, WEIGHTS)).toBe(`default ${Math.round(WEIGHTS.growth * 100)}%`);
    expect(weightNote("growth", { ...WEIGHTS, growth: 0.4 }, WEIGHTS)).toMatch(/^from your question: 40% \(default \d+%\)$/);
    expect(weightNote("growth", { ...WEIGHTS, growth: 0.4 }, WEIGHTS, labelsFor("he"))).toMatch(/^מהשאלה שלכם: 40% \(ברירת מחדל \d+%\)$/);
  });
});

describe("summary tiles", () => {
  const row = (score: number | null) => ({ iata: "X", hub: "S", score, range: null, confidence: 1, verdict: "", flags: [] }) as RankedRow;
  it("need at least 3 ranked rows", () => {
    expect(hasSummary([row(50), row(40)])).toBe(false);
    expect(hasSummary([row(50), row(40), row(null)])).toBe(false);
    expect(hasSummary([row(50), row(40), row(30)])).toBe(true);
  });
});

describe("send key", () => {
  it("Enter sends, Shift+Enter does not", () => {
    expect(isSendKey({ key: "Enter", shiftKey: false })).toBe(true);
    expect(isSendKey({ key: "Enter", shiftKey: true })).toBe(false);
    expect(isSendKey({ key: "a", shiftKey: false })).toBe(false);
  });
  it("Enter that confirms an input-method candidate does not send (Safari reports it only as keyCode 229)", () => {
    expect(isSendKey({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 13 })).toBe(false);
    expect(isSendKey({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 })).toBe(false);
    expect(isSendKey({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 })).toBe(true);
  });
});

describe("request errors", () => {
  it("a timeout and an offline network get plain words; our own errors keep theirs", () => {
    expect(requestError(new DOMException("signal timed out", "TimeoutError"))).toBe(
      `No answer after ${CLIENT_TIMEOUT_MS / 1000} seconds. Try again.`,
    );
    expect(requestError(new TypeError("Failed to fetch"))).toMatch(/Could not reach the server/);
    expect(requestError(new Error("Message is too long (max 1000 characters)"))).toBe("Message is too long (max 1000 characters)");
    expect(requestError("boom")).toBe("Something went wrong");
  });
  it("the page waits longer than the server's own limit", () => expect(CLIENT_TIMEOUT_MS).toBeGreaterThan(REQUEST_TIMEOUT_MS));
});

describe("view from the hash", () => {
  it("only #/evals and #/admin leave the ask page", () => {
    expect([viewOf(""), viewOf("#/"), viewOf("#question"), viewOf("#/evals"), viewOf("#/admin?x=1")]).toEqual([
      "ask",
      "ask",
      "ask",
      "evals",
      "admin",
    ]);
  });
});

describe("timeout signal without AbortSignal.timeout", () => {
  it("aborts with a TimeoutError after the time, which reads as the timeout message", () => {
    vi.useFakeTimers();
    try {
      const t = timeoutSignal(1000, false);
      vi.advanceTimersByTime(999);
      expect(t.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(t.signal.aborted).toBe(true);
      expect((t.signal.reason as Error).name).toBe("TimeoutError");
      expect(requestError(t.signal.reason)).toMatch(/^No answer after/);
    } finally {
      vi.useRealTimers();
    }
  });
  it("clear() stops the timer: a finished request is never aborted later", () => {
    vi.useFakeTimers();
    try {
      const t = timeoutSignal(1000, false);
      t.clear();
      vi.advanceTimersByTime(5000);
      expect(t.signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses the native signal when there is one", () => expect(timeoutSignal(60_000).signal.aborted).toBe(false));
});
