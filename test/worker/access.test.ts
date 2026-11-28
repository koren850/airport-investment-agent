import { beforeAll, describe, expect, it, vi } from "vitest";
import { identify, isAdmin, makeAccessVerifier } from "../../src/worker/access.js";
import worker from "../../src/worker/index.js";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-123";
const b64u = (b: ArrayBuffer | string) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");

type Keys = { privateKey: CryptoKey; jwk: JsonWebKey };
async function makeKey(kid: string): Promise<Keys & { kid: string }> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  return { kid, privateKey: pair.privateKey, jwk: { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid } as JsonWebKey };
}
async function sign(k: { privateKey: CryptoKey; kid: string }, claims: Record<string, unknown>, alg = "RS256") {
  const head = b64u(JSON.stringify({ alg, kid: k.kid, typ: "JWT" }));
  const body = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}

const NOW = 1_800_000_000_000;
const good = (over: Record<string, unknown> = {}) => ({ aud: [AUD], iss: `https://${TEAM}`, email: "Reviewer@Bank.example", exp: NOW / 1000 + 600, nbf: NOW / 1000 - 10, ...over });

let key1: Awaited<ReturnType<typeof makeKey>>;
let key2: Awaited<ReturnType<typeof makeKey>>;
beforeAll(async () => { key1 = await makeKey("k1"); key2 = await makeKey("k2"); });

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
    expect(await v.verify(await sign(key1, good()), cfg)).toEqual({ email: "reviewer@bank.example", kind: "user" });
    expect(fetchFn).toHaveBeenCalledWith(`https://${TEAM}/cdn-cgi/access/certs`);
  });

  it("returns the common_name of a service token", async () => {
    const { v } = verifier(() => [key1.jwk]);
    expect(await v.verify(await sign(key1, good({ email: undefined, common_name: "ci.access" })), cfg)).toEqual({ email: "ci.access", kind: "service" });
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

  it("a failing certs fetch means not verified, not a crash", async () => {
    const v = makeAccessVerifier({ fetch: async () => new Response("no", { status: 500 }), now: () => NOW });
    expect(await v.verify(await sign(key1, good()), cfg)).toBeNull();
  });
});

describe("identify and the worker", () => {
  const env = (over: Record<string, string> = {}) => ({
    DEMO_ENABLED: "true", COMMIT: "t", ADMIN_EMAIL: "owner@example.com", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD,
    CHAT_LIMITER: { limit: async () => ({ success: true }) },
    DB: { prepare: () => ({ first: async () => ({ dataThrough: "2025-12" }) }) },
    ...over,
  }) as unknown as Env;

  it("with ACCESS_AUD empty the check is off, and warns once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = env({ ACCESS_AUD: "" });
    expect(await identify(new Request("https://x/api/ask"), e)).toMatchObject({ email: "dev@local", kind: "dev" });
    await identify(new Request("https://x/api/ask"), e);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("ACCESS_AUD")).length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });

  it("half configured (AUD but no team domain) fails closed", async () => {
    expect(await identify(new Request("https://x/api/ask"), env({ ACCESS_TEAM_DOMAIN: "" }))).toBeNull();
  });

  it("every /api route except /api/health is 403 JSON without an identity", async () => {
    for (const [method, path] of [["POST", "/api/ask"], ["GET", "/api/ask"], ["GET", "/api/me"], ["GET", "/api/admin/audit"], ["GET", "/api/nothing"]] as const) {
      const res = await worker.fetch(new Request(`https://x${path}`, { method }), env(), ctx);
      expect(res.status, path).toBe(403);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect((await worker.fetch(new Request("https://x/api/health"), env(), ctx)).status).toBe(200);
  });

  it("isAdmin only for the configured email and only for real users", () => {
    const e = env();
    expect(isAdmin({ email: "owner@example.com", kind: "user" }, e)).toBe(true);
    expect(isAdmin({ email: "reviewer@bank.example", kind: "user" }, e)).toBe(false);
    expect(isAdmin({ email: "owner@example.com", kind: "service" }, e)).toBe(false);
  });
});
