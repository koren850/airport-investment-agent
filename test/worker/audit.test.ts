import { describe, expect, it, vi } from "vitest";
import { AUDIT_QUESTION_CHARS, AUDIT_ROWS } from "../../src/limits.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import { handle } from "../../src/worker/index.js";
import { makeAccessVerifier } from "../../src/worker/access.js";
import { readFileSync } from "node:fs";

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
    const { writeAudit } = await import("../../src/worker/audit.js");
    await writeAudit(env.DB, {
      email: "e",
      question: "z".repeat(5_000),
      lang: "en",
      model: "m",
      latency_ms: 1,
      outcome: "ok",
      steps: 1,
      tools: "",
    });
    expect((writes[1]![2] as string).length).toBe(AUDIT_QUESTION_CHARS);
  });

  it("cuts the question by code points: never a lone half of an emoji", async () => {
    const { env, writes } = makeEnv();
    const { writeAudit } = await import("../../src/worker/audit.js");
    await writeAudit(env.DB, {
      email: "e",
      question: "😀".repeat(AUDIT_QUESTION_CHARS + 5),
      lang: "en",
      model: "m",
      latency_ms: 1,
      outcome: "ok",
      steps: 1,
      tools: "",
    });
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

  it("the migration creates the audit table with the agreed columns", () => {
    const sql = readFileSync("migrations/0001_audit.sql", "utf8");
    for (const c of ["id", "ts", "email", "question", "lang", "model", "latency_ms", "outcome", "steps", "tools"])
      expect(sql).toMatch(new RegExp(`\\b${c}\\b`));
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
