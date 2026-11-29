import { describe, expect, it, vi } from "vitest";
import { AUDIT_ANSWER_CHARS, AUDIT_GUARD_NUMBERS, AUDIT_QUESTION_CHARS, AUDIT_ROWS } from "../../src/limits.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import { handle } from "../../src/worker/index.js";
import { makeAccessVerifier } from "../../src/worker/access.js";
import { answeredBy, guardSummary, readAudit, writeAudit } from "../../src/worker/audit.js";
import type { AgentEvent } from "../../src/core/index.js";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// A D1 fake that records every statement and bound values.
function makeEnv(over: Record<string, string> = {}) {
  const writes: unknown[][] = [];
  const reads: { sql: string; params: unknown[] }[] = [];
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => ({ dataThrough: "2025-12" }),
    all: async () => (
      reads.push({ sql, params }),
      { results: sql.includes("GROUP BY") ? [{ email: "a@b.c", n: 2, last: "t" }] : [{ id: 1, email: "a@b.c" }] }
    ),
    run: async () => (writes.push(params), { success: true }),
  });
  const env = {
    DEMO_ENABLED: "true",
    COMMIT: "t",
    ADMIN_EMAIL: "admin@example.com",
    ACCESS_TEAM_DOMAIN: "",
    ACCESS_AUD: "",
    ACCESS_DISABLED: "true", // local dev switch: identity is dev@local (requests go to https://localhost)
    CHAT_LIMITER: { limit: async () => ({ success: true }) },
    DB: { prepare: (sql: string) => stmt(sql) },
    ...over,
  } as unknown as Env;
  return { env, writes, reads };
}
const ctxOf = () => {
  const p: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (x: Promise<unknown>) => void p.push(x) }, done: () => Promise.all(p) };
};
const ask = (message: string) =>
  new Request("https://localhost/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
  });
const deps = { providers: () => [new MockProvider()] };
/** A full audit row for writeAudit; `over` changes the fields a test is about. */
const row = (over: Partial<Parameters<typeof writeAudit>[1]> = {}) => ({
  email: "e",
  question: "q",
  lang: "en",
  model: "m",
  latency_ms: 1,
  outcome: "ok",
  steps: 1,
  tools: "",
  answer: "a",
  answered_by: "m:m",
  guard: "{}",
  attempts: "[]",
  history_len: 0,
  ...over,
});

describe("audit log", () => {
  it("writes one row per /api/ask through waitUntil, with the reviewer's email", async () => {
    const { env, writes } = makeEnv();
    const { ctx, done } = ctxOf();
    const res = await handle(ask("hello there"), env, ctx, deps);
    expect(res.status).toBe(200);
    await done();
    expect(writes).toHaveLength(1);
    const [ts, email, question, lang, model, latency, outcome, steps, tools] = writes[0]!;
    expect(typeof ts).toBe("string");
    expect(email).toBe("dev@local");
    expect(question).toBe("hello there");
    expect([lang, model, outcome]).toEqual(["en", "mock", expect.any(String)]);
    expect(latency).toBeTypeOf("number");
    expect(steps).toBeTypeOf("number");
    expect(tools).toBeTypeOf("string");
  });

  it("the row also holds the answer the reader got, who wrote it, the guard result, the attempts and the history length", async () => {
    const { env, writes } = makeEnv();
    const { ctx, done } = ctxOf();
    const req = new Request("https://localhost/api/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "hello there",
        history: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
      }),
    });
    const body = (await (await handle(req, env, ctx, deps)).json()) as { reply: string; attempts: unknown[] };
    await done();
    expect(writes[0]).toHaveLength(14);
    const [answer, by, guard, attempts, historyLen] = writes[0]!.slice(9);
    expect(answer).toBe(body.reply);
    expect(by).toBe("mock:mock");
    expect(JSON.parse(guard as string)).toEqual({ result: "passed", flagged: [] });
    expect(JSON.parse(attempts as string)).toEqual(body.attempts);
    expect(body.attempts).toHaveLength(1);
    expect(historyLen).toBe(2);
  });

  it("a failed ask is still logged, with the fixed line the reader saw and answered_by none", async () => {
    const { env, writes } = makeEnv();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, done } = ctxOf();
    const broken = {
      providers: () => {
        const p = new MockProvider();
        p.complete = async () => {
          throw new TypeError("a bug");
        };
        return [p];
      },
    };
    const body = (await (await handle(ask("hello"), env, ctx, broken)).json()) as { reply: string };
    await done();
    err.mockRestore();
    const [answer, by, guard] = writes[0]!.slice(9);
    expect(answer).toBe(body.reply);
    expect(by).toBe("none");
    expect(JSON.parse(guard as string).result).toBe("not_run");
  });

  it("stores at most 8000 characters of the answer, cut by code points", async () => {
    const { env, writes } = makeEnv();
    await writeAudit(env.DB, row({ answer: "😀".repeat(AUDIT_ANSWER_CHARS + 5) }));
    await writeAudit(env.DB, row({ answer: "short" }));
    expect(Array.from(writes[0]![9] as string)).toHaveLength(AUDIT_ANSWER_CHARS);
    expect(() => encodeURIComponent(writes[0]![9] as string)).not.toThrow(); // throws on a lone surrogate
    expect(writes[1]![9]).toBe("short");
  });

  it("answered_by: the model of the attempt that ended ok, data for a data-mode reply, none for a fixed line", () => {
    const attempts = [
      { model: "gemini:a", outcome: "unverified" },
      { model: "gemini:c", outcome: "ok" },
    ];
    expect(answeredBy({ model: "gemini", attempts, toolResults: [] })).toBe("gemini:c");
    expect(answeredBy({ model: "none", attempts: [attempts[0]!], toolResults: [{}] })).toBe("data");
    expect(answeredBy({ model: "none", attempts: [], toolResults: [] })).toBe("none");
  });

  it("guard: passed, blocked with the flagged numbers, or not_run", () => {
    const blocked = (unverified: string[]): AgentEvent => ({ type: "guard", provider: "gemini", unverified, blocked: true });
    expect(JSON.parse(guardSummary([], true))).toEqual({ result: "passed", flagged: [] });
    expect(JSON.parse(guardSummary([], false))).toEqual({ result: "not_run", flagged: [] });
    expect(JSON.parse(guardSummary([blocked(["43%", "5.6M"]), blocked(["43%"])], false))).toEqual({
      result: "blocked",
      flagged: ["43%", "5.6M"],
    });
    // a draft was blocked, the rewrite passed: the numbers of the draft stay on record
    expect(JSON.parse(guardSummary([blocked(["43%"])], true))).toEqual({ result: "passed", flagged: ["43%"] });
    const many = Array.from({ length: AUDIT_GUARD_NUMBERS + 20 }, (_, i) => `${i}.5`);
    expect(JSON.parse(guardSummary([blocked(many)], false)).flagged).toHaveLength(AUDIT_GUARD_NUMBERS);
  });

  it("before migration 0002 is applied the question row is still written, without the answer columns", async () => {
    const writes: { sql: string; params: unknown[] }[] = [];
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = {
      prepare: (sql: string) => ({
        bind: (...params: unknown[]) => ({
          run: async () => {
            if (sql.includes("answered_by")) throw new Error("table audit has no column named answer");
            writes.push({ sql, params });
          },
        }),
      }),
    } as unknown as D1Database;
    await writeAudit(db, row({ question: "still here" }));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.params).toHaveLength(9);
    expect(writes[0]!.params[2]).toBe("still here");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("the two migrations and the Worker's SQL agree: a row written by writeAudit is read back by readAudit (real SQLite)", async () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(readFileSync("migrations/0001_audit.sql", "utf8"));
    sqlite.exec("INSERT INTO audit (ts, email, question) VALUES ('2026-01-01T00:00:00.000Z', 'old@example.com', 'an old row')");
    sqlite.exec(readFileSync("migrations/0002_audit_answers.sql", "utf8"));
    const stmt = (sql: string, params: (string | number)[] = []) => ({
      bind: (...p: (string | number)[]) => stmt(sql, p),
      run: async () => void sqlite.prepare(sql).run(...params),
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    });
    const db = { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
    await writeAudit(db, row({ email: "new@example.com", answer: "BOS: 21%", guard: '{"result":"passed","flagged":[]}', history_len: 3 }));
    const all = await readAudit(db);
    expect(all.rows).toHaveLength(2);
    expect(all.rows[0]).toMatchObject({ email: "new@example.com", answer: "BOS: 21%", answered_by: "m:m", attempts: "[]", history_len: 3 });
    expect(all.rows[1]).toMatchObject({ email: "old@example.com", answer: null, answered_by: null, guard: null, history_len: null });
    const one = await readAudit(db, "old@example.com");
    expect(one.rows.map((r) => r.question)).toEqual(["an old row"]);
    expect(one.counts.map((c) => c.email)).toEqual(["new@example.com"]); // the counts are not filtered (the old row is older than 7 days)
  });

  it("the write is non-blocking: the answer does not wait for it, and a failing write does not break the answer", async () => {
    const { env } = makeEnv();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    (env.DB as unknown as { prepare: unknown }).prepare = () => ({
      bind: () => ({ run: () => Promise.reject(new Error("d1 down")) }),
      first: async () => ({}),
      all: async () => ({ results: [] }),
    });
    const { ctx, done } = ctxOf();
    expect((await handle(ask("hello"), env, ctx, deps)).status).toBe(200);
    await done();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("stores at most 1000 characters of the question (the gate allows exactly 1000)", async () => {
    const { env, writes } = makeEnv();
    const { ctx, done } = ctxOf();
    await handle(ask("q".repeat(AUDIT_QUESTION_CHARS)), env, ctx, deps);
    await done();
    expect((writes[0]![2] as string).length).toBe(AUDIT_QUESTION_CHARS);
    await writeAudit(env.DB, row({ question: "z".repeat(5_000) }));
    expect((writes[1]![2] as string).length).toBe(AUDIT_QUESTION_CHARS);
  });

  it("cuts the question by code points: never a lone half of an emoji", async () => {
    const { env, writes } = makeEnv();
    await writeAudit(env.DB, row({ question: "😀".repeat(AUDIT_QUESTION_CHARS + 5) }));
    expect(Array.from(writes[0]![2] as string)).toHaveLength(AUDIT_QUESTION_CHARS);
    expect(() => encodeURIComponent(writes[0]![2] as string)).not.toThrow(); // throws on a lone surrogate
  });

  it("does not log a rejected request", async () => {
    const { env, writes } = makeEnv();
    const { ctx, done } = ctxOf();
    const bad = new Request("https://localhost/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect((await handle(bad, env, ctx, deps)).status).toBe(400);
    await done();
    expect(writes).toHaveLength(0);
  });

  it("the migrations create the audit table with the agreed columns", () => {
    const sql = readFileSync("migrations/0001_audit.sql", "utf8");
    for (const c of ["id", "ts", "email", "question", "lang", "model", "latency_ms", "outcome", "steps", "tools"])
      expect(sql).toMatch(new RegExp(`\\b${c}\\b`));
    const answers = readFileSync("migrations/0002_audit_answers.sql", "utf8");
    for (const c of ["answer", "answered_by", "guard", "attempts", "history_len"])
      expect(answers).toMatch(new RegExp(`ADD COLUMN ${c}\\b`));
  });
});

describe("/api/me and /api/admin/audit", () => {
  const TEAM = "t.example";
  const b64u = (b: ArrayBuffer | string) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");
  async function setup() {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k" };
    const verifier = makeAccessVerifier({ fetch: async () => Response.json({ keys: [jwk] }) });
    const as = async (email: string, path: string) => {
      const h = b64u(JSON.stringify({ alg: "RS256", kid: "k" })),
        p = b64u(JSON.stringify({ aud: ["A"], iss: `https://${TEAM}`, email, exp: Date.now() / 1000 + 600 }));
      const sig = b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`)));
      return new Request(`https://x${path}`, { headers: { "cf-access-jwt-assertion": `${h}.${p}.${sig}` } });
    };
    return { verifier, as, ...makeEnv({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "A" }) };
  }

  it("/api/me returns the email and the admin flag", async () => {
    const { env, verifier, as } = await setup();
    const c = ctxOf().ctx;
    expect(await (await handle(await as("Reviewer@example.com", "/api/me"), env, c, { verifier })).json()).toEqual({
      email: "reviewer@example.com",
      admin: false,
    });
    expect(await (await handle(await as("admin@example.com", "/api/me"), env, c, { verifier })).json()).toEqual({
      email: "admin@example.com",
      admin: true,
    });
  });

  it("admin audit is 403 for a reviewer and never touches the table", async () => {
    const { env, verifier, as, reads } = await setup();
    const res = await handle(await as("other@example.org", "/api/admin/audit"), env, ctxOf().ctx, { verifier });
    expect(res.status).toBe(403);
    expect(reads).toHaveLength(0);
  });

  it("admin audit gives the admin the last rows (limit 200) and per-email counts", async () => {
    const { env, verifier, as, reads } = await setup();
    const res = await handle(await as("admin@example.com", "/api/admin/audit"), env, ctxOf().ctx, { verifier });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rows: [{ id: 1, email: "a@b.c" }], counts: [{ email: "a@b.c", n: 2, last: "t" }] });
    expect(reads[0]!.params).toEqual([AUDIT_ROWS]);
    // the counts cover the last 7 days only
    const since = Date.parse(reads[1]!.params[0] as string);
    expect(reads[1]!.sql).toContain("WHERE ts >=");
    expect(Date.now() - since).toBeGreaterThan(7 * 86_400_000 - 5_000);
    expect(Date.now() - since).toBeLessThan(7 * 86_400_000 + 5_000);
  });

  it("admin audit ?email= gives that person's rows only; the counts stay for everyone", async () => {
    const { env, verifier, as, reads } = await setup();
    const res = await handle(await as("admin@example.com", "/api/admin/audit?email=%20Reviewer@Example.com"), env, ctxOf().ctx, {
      verifier,
    });
    expect(res.status).toBe(200);
    expect(reads[0]!.sql).toContain("WHERE email = ?");
    expect(reads[0]!.params).toEqual(["reviewer@example.com", AUDIT_ROWS]);
    expect(reads[1]!.sql).not.toContain("email = ?");
    // a reviewer cannot use the filter either
    expect((await handle(await as("other@example.org", "/api/admin/audit?email=a@b.c"), env, ctxOf().ctx, { verifier })).status).toBe(403);
    expect(reads).toHaveLength(2);
  });

  it("with the local switch even ADMIN_EMAIL does not make the dev identity an admin", async () => {
    const { env } = makeEnv({ ADMIN_EMAIL: "dev@local" });
    expect((await handle(new Request("https://localhost/api/admin/audit"), env, ctxOf().ctx)).status).toBe(403);
  });
});

describe("missing model keys", () => {
  it("returns a fixed message, never the provider error text", async () => {
    const { env } = makeEnv();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handle(ask("hello"), env, ctxOf().ctx, {
      providers: () => {
        throw new Error("GEMINI_API_KEY is not set");
      },
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; message: string };
    expect(body).toEqual({ error: "keys_not_configured", message: "The model keys are not configured." });
    expect(JSON.stringify(body)).not.toContain("GEMINI");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("guardSummary: the attribution check is recorded, never a block", () => {
  it("keeps watch-mode flags apart from blocking ones", () => {
    const g = JSON.parse(
      guardSummary(
        [
          { type: "guard", provider: "gemini", unverified: ["99"], blocked: true },
          { type: "guard", provider: "gemini", unverified: ["14% (MIA)"], blocked: false },
        ],
        true,
      ),
    );
    expect(g).toEqual({ result: "passed", flagged: ["99"], misplaced: ["14% (MIA)"] });
  });
  it("leaves the field out when nothing was misplaced", () => {
    expect(JSON.parse(guardSummary([], true))).toEqual({ result: "passed", flagged: [] });
  });
});
