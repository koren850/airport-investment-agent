import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { identify, isAdmin, makeAccessVerifier } from "../../src/worker/access.js";
import worker from "../../src/worker/index.js";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-123";
const b64u = (b: ArrayBuffer | string) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");

type Keys = { privateKey: CryptoKey; jwk: JsonWebKey };
async function makeKey(kid: string): Promise<Keys & { kid: string }> {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  return { kid, privateKey: pair.privateKey, jwk: { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid } as JsonWebKey };
}
async function sign(k: { privateKey: CryptoKey; kid: string }, claims: Record<string, unknown>, alg = "RS256") {
  const head = b64u(JSON.stringify({ alg, kid: k.kid, typ: "JWT" }));
  const body = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}

const NOW = 1_800_000_000_000;
const good = (over: Record<string, unknown> = {}) => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  email: "Reviewer@Example.com",
  exp: NOW / 1000 + 600,
  nbf: NOW / 1000 - 10,
  ...over,
});

let key1: Awaited<ReturnType<typeof makeKey>>;
let key2: Awaited<ReturnType<typeof makeKey>>;
beforeAll(async () => {
  key1 = await makeKey("k1");
  key2 = await makeKey("k2");
});

function verifier(published: () => JsonWebKey[]) {
  const fetchFn = vi.fn(async (_url: string) => Response.json({ keys: published() }));
  let t = NOW;
  return { v: makeAccessVerifier({ fetch: fetchFn, now: () => t }), fetchFn, advance: (ms: number) => (t += ms) };
}
const cfg = { teamDomain: TEAM, aud: AUD };

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
describe("access verifier", () => {
  it("accepts a valid token and returns the lower-cased email", async () => {
    const { v, fetchFn } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good()), cfg)).toEqual({ email: "reviewer@example.com", kind: "user" });
    expect(fetchFn).toHaveBeenCalledWith(`https://${TEAM}/cdn-cgi/access/certs`);
  });

  it("returns the common_name of a service token", async () => {
    const { v } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good({ email: undefined, common_name: "ci.access" })), cfg)).toEqual({
      email: "ci.access",
      kind: "service",
    });
  });

  it("accepts aud as a plain string", async () => {
    const { v } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good({ aud: AUD })), cfg)).not.toBeNull();
  });

  it.each([
    ["wrong audience", { aud: ["other"] }],
    ["wrong issuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["expired", { exp: NOW / 1000 - 120 }],
    ["not yet valid", { nbf: NOW / 1000 + 120 }],
    ["no exp", { exp: undefined }],
    ["no identity", { email: undefined }],
  ])("rejects %s", async (_n, over) => {
    const { v } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good(over)), cfg)).toBeNull();
  });

  it("rejects a token signed by another key, a tampered payload, alg none/HS256, garbage and a missing header", async () => {
    const { v } = verifier(() => [key1.jwk]);
    const impostor = { ...(await makeKey("k1")) }; // same kid, different key
    expect(await v.verify(await sign(impostor, good()), cfg)).toBeNull();
    const [h, , s] = (await sign(key1, good())).split(".");
    expect(await v.verify(`${h}.${b64u(JSON.stringify(good({ email: "x@y.z" })))}.${s}`, cfg)).toBeNull();
    expect(await v.verify(await sign(key1, good(), "HS256"), cfg)).toBeNull();
    expect(await v.verify("a.b.c", cfg)).toBeNull();
    expect(await v.verify("nonsense", cfg)).toBeNull();
    expect(await v.verify(null, cfg)).toBeNull();
  });

  it("caches keys, and refetches once for an unknown kid (key rotation)", async () => {
    let published = [key1.jwk];
    const { v, fetchFn, advance } = verifier(() => published);
    await v.verify(await sign(key1, good()), cfg);
    await v.verify(await sign(key1, good()), cfg);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    published = [key1.jwk, key2.jwk];
    advance(60_000);
    expect(await v.verify(await sign(key2, good()), cfg)).not.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("a forged kid cannot make us refetch more than once per 30 s", async () => {
    const { v, fetchFn } = verifier(() => [key1.jwk]);
    const ghost = { ...key1, kid: "ghost" };
    for (let i = 0; i < 5; i++) expect(await v.verify(await sign(ghost, good()), cfg)).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("concurrent requests on a cold isolate share one certs fetch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchFn = vi.fn(async (_u: string) => {
      await gate;
      return Response.json({ keys: [key1.jwk] });
    });
    const v = makeAccessVerifier({ fetch: fetchFn, now: () => NOW });
    const tokens = await Promise.all(Array.from({ length: 5 }, () => sign(key1, good())));
    const all = Promise.all(tokens.map((t) => v.verify(t, cfg)));
    await Promise.resolve();
    release();
    const out = await all;
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(out.every((x) => x?.kind === "user")).toBe(true);
  });

  it("a failed fetch backs off 3 s only (not 30), and a success is stamped only when it finishes", async () => {
    let fail = true;
    const fetchFn = vi.fn(async (_u: string) => (fail ? new Response("no", { status: 503 }) : Response.json({ keys: [key1.jwk] })));
    let t = NOW;
    const v = makeAccessVerifier({ fetch: fetchFn, now: () => t });
    const tok = await sign(key1, good());
    expect(await v.verify(tok, cfg)).toBeNull();
    expect(await v.verify(tok, cfg)).toBeNull(); // inside the 3 s backoff: no new fetch
    expect(fetchFn).toHaveBeenCalledTimes(1);
    fail = false;
    t += 3_500;
    expect(await v.verify(tok, cfg)).not.toBeNull(); // retried after 3 s, not after 30
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("each successful refresh replaces the team's key set (a retired key stops working)", async () => {
    let published = [key1.jwk, key2.jwk];
    const { v, advance } = verifier(() => published);
    expect(await v.verify(await sign(key2, good()), cfg)).not.toBeNull();
    published = [key1.jwk];
    advance(60_000);
    expect(await v.verify(await sign({ ...key1, kid: "unknown" }, good()), cfg)).toBeNull(); // triggers the refresh
    expect(await v.verify(await sign(key2, good()), cfg)).toBeNull();
    expect(await v.verify(await sign(key1, good()), cfg)).not.toBeNull();
  });

  it("a certs reply with no keys is a failure: the good key set stays", async () => {
    let published = [key1.jwk];
    const { v, advance } = verifier(() => published);
    expect(await v.verify(await sign(key1, good()), cfg)).not.toBeNull();
    published = [];
    advance(60_000);
    expect(await v.verify(await sign({ ...key1, kid: "unknown" }, good()), cfg)).toBeNull(); // triggers the empty refresh
    expect(await v.verify(await sign(key1, good()), cfg)).not.toBeNull();
  });

  it("a fetch that throws at once (not a rejected promise) does not wedge the verifier", async () => {
    let broken = true;
    let t = NOW;
    const fetchFn = (_u: string): Promise<Response> => {
      if (broken) throw new Error("sync boom");
      return Promise.resolve(Response.json({ keys: [key1.jwk] }));
    };
    const v = makeAccessVerifier({ fetch: fetchFn, now: () => t });
    const tok = await sign(key1, good());
    expect(await v.verify(tok, cfg)).toBeNull();
    broken = false;
    t += 3_500;
    expect(await v.verify(tok, cfg)).not.toBeNull();
  });

  it("a non-number nbf is rejected", async () => {
    const { v } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good({ nbf: "0" })), cfg)).toBeNull();
    expect(await v.verify(await sign(key1, good({ nbf: null })), cfg)).toBeNull();
  });

  it("a failing certs fetch means not verified, not a crash", async () => {
    const v = makeAccessVerifier({ fetch: async () => new Response("no", { status: 500 }), now: () => NOW });
    expect(await v.verify(await sign(key1, good()), cfg)).toBeNull();
  });
});

describe("identify and the worker", () => {
  const env = (over: Record<string, string> = {}) =>
    ({
      DEMO_ENABLED: "true",
      COMMIT: "t",
      ADMIN_EMAIL: "admin@example.com",
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUD,
      CHAT_LIMITER: { limit: async () => ({ success: true }) },
      DB: { prepare: () => ({ first: async () => ({ dataThrough: "2025-12" }) }) },
      ...over,
    }) as unknown as Env;

  it("fails closed: an empty ACCESS_AUD or team domain is no identity at all", async () => {
    expect(await identify(new Request("https://x/api/ask"), env({ ACCESS_AUD: "" }))).toBeNull();
    expect(await identify(new Request("https://localhost/api/ask"), env({ ACCESS_AUD: "" }))).toBeNull();
    expect(await identify(new Request("https://x/api/ask"), env({ ACCESS_TEAM_DOMAIN: "" }))).toBeNull();
    const res = await worker.fetch(new Request("https://x/api/me"), env({ ACCESS_AUD: "" }), ctx);
    expect(res.status).toBe(403);
  });

  it("ACCESS_DISABLED=true skips the check only for localhost / 127.0.0.1, and warns once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = env({ ACCESS_AUD: "", ACCESS_DISABLED: "true" });
    expect(await identify(new Request("https://localhost/api/ask"), e)).toMatchObject({ email: "dev@local", kind: "dev" });
    expect(await identify(new Request("http://127.0.0.1:8787/api/ask"), e)).toMatchObject({ kind: "dev" });
    expect(await identify(new Request("https://airport-agent.example.workers.dev/api/ask"), e)).toBeNull();
    expect(await identify(new Request("https://localhost.evil.example/api/ask"), e)).toBeNull();
    expect(await identify(new Request("https://localhost/api/ask"), env({ ACCESS_AUD: "", ACCESS_DISABLED: "yes" }))).toBeNull();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("ACCESS_DISABLED")).length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });

  it("every /api route except /api/health is 403 JSON without an identity", async () => {
    for (const [method, path] of [
      ["POST", "/api/ask"],
      ["GET", "/api/ask"],
      ["GET", "/api/me"],
      ["GET", "/api/admin/audit"],
      ["GET", "/api/nothing"],
    ] as const) {
      const res = await worker.fetch(new Request(`https://x${path}`, { method }), env(), ctx);
      expect(res.status, path).toBe(403);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect((await worker.fetch(new Request("https://x/api/health"), env(), ctx)).status).toBe(200);
  });

  it("a path outside /api/ is 404 without any identity check", async () => {
    const res = await worker.fetch(new Request("https://x/secret"), env(), ctx);
    expect(res.status).toBe(404);
  });

  // Static files are answered before the Worker runs; a path with no file reaches it (not_found_handling "none").
  // It used to get index.html with status 200, and under /assets/ the year-long immutable cache rule of _headers on top.
  it("a path with no file is 404 and never cached: no HTML page, no long-lived copy of a missing asset", async () => {
    for (const path of ["/assets/index-missing.js", "/assets/x.css", "/evals", "/overview.json.bak", "/apix"]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await worker.fetch(new Request(`https://x${path}`, { method }), env(), ctx);
        expect(res.status, path).toBe(404);
        expect(res.headers.get("cache-control"), path).toBe("no-store");
        expect(res.headers.get("content-type"), path).toContain("application/json");
        expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      }
    }
  });

  it("a page address typed by hand goes to the page: 302 for a browser navigation, never for /assets/ or /api/, never cached", async () => {
    const nav = (path: string, init: RequestInit = {}) =>
      worker.fetch(
        new Request(`https://x${path}`, { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" }, ...init }),
        env(),
        ctx,
      );
    for (const [path, to] of [
      ["/evals", "/#/evals"],
      ["/evals/", "/#/evals"],
      ["/admin", "/#/admin"],
      ["/nope/deep", "/"],
      ["/apix", "/"],
    ] as const) {
      const res = await nav(path);
      expect([res.status, res.headers.get("location"), res.headers.get("cache-control")], path).toEqual([302, to, "no-store"]);
    }
    // a missing asset stays a 404 even when the address bar asks for it, and so does anything that is not a navigation
    for (const res of [
      await nav("/assets/index-missing.js"),
      await nav("/"), // index.html missing: a redirect to "/" would loop
      await nav("/evals", { method: "POST" }),
      await nav("/evals", { headers: { accept: "*/*" } }),
      await nav("/evals", { headers: {} }),
    ]) {
      expect([res.status, res.headers.get("cache-control"), res.headers.get("location")]).toEqual([404, "no-store", null]);
    }
    expect((await nav("/api/nothing")).status).toBe(403); // /api/ keeps its own answers
  });

  it("wrangler.jsonc sends a path with no file to the Worker instead of answering it with index.html", () => {
    const text = readFileSync("wrangler.jsonc", "utf8");
    expect(text).toMatch(/"not_found_handling":\s*"none"/);
    expect(text).not.toContain("single-page-application");
    // the year-long cache rule covers /assets/ only: it is safe as long as a miss there is never a 200
    expect(readFileSync("web/public/_headers", "utf8")).toMatch(/\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  });

  it("isAdmin only for the configured email and only for real users", () => {
    const e = env();
    expect(isAdmin({ email: "admin@example.com", kind: "user" }, e)).toBe(true);
    expect(isAdmin({ email: "reviewer@example.com", kind: "user" }, e)).toBe(false);
    expect(isAdmin({ email: "admin@example.com", kind: "service" }, e)).toBe(false);
  });
});
