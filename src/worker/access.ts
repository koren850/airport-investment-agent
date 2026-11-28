// Cloudflare Access defense in depth. Access already blocks anonymous visitors at the edge; the Worker
// still checks the signed JWT it forwards (Cf-Access-Jwt-Assertion), so a misrouted request (workers.dev, a
// route without the Access app) cannot reach the API. RS256 only, verified with WebCrypto.

export interface Identity { email: string; kind: "user" | "service" | "dev" }

type Jwk = JsonWebKey & { kid?: string };
type Fetch = (url: string) => Promise<Response>;

const SKEW_S = 30; // clock skew allowed on exp and nbf
const REFETCH_MIN_MS = 30_000; // after a good fetch, an unknown kid triggers another at most every 30 s, so a forged kid cannot make us hammer Cloudflare
const FAIL_BACKOFF_MS = 3_000; // after a failed fetch, try again after 3 s

const b64urlBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const parseJson = (s: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
};

/** A verifier with its own key cache (one per isolate in production; one per test). */
export function makeAccessVerifier(opts: { fetch?: Fetch; now?: () => number } = {}) {
  const fetchFn: Fetch = opts.fetch ?? ((u) => fetch(u));
  const now = opts.now ?? Date.now;
  const keys = new Map<string, Map<string, CryptoKey>>(); // team -> kid -> key; replaced as a whole on every successful refresh
  const lastOk = new Map<string, number>(); // team -> when a fetch last succeeded
  const lastFail = new Map<string, number>(); // team -> when a fetch last failed
  const inflight = new Map<string, Promise<void>>(); // team -> the one fetch in progress

  /** One certs fetch per team at a time: everyone who needs keys awaits the same promise. */
  function refresh(team: string): Promise<void> {
    const running = inflight.get(team);
    if (running) return running;
    const p = (async () => {
      try {
        const res = await fetchFn(`https://${team}/cdn-cgi/access/certs`);
        if (!res.ok) throw new Error(`certs ${res.status}`);
        const body = (await res.json()) as { keys?: Jwk[] };
        const fresh = new Map<string, CryptoKey>();
        for (const jwk of body.keys ?? []) {
          if (!jwk.kid || jwk.kty !== "RSA") continue;
          fresh.set(jwk.kid, await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
        }
        keys.set(team, fresh);
        lastOk.set(team, now());
      } catch (e) {
        lastFail.set(team, now());
        throw e;
      } finally {
        inflight.delete(team);
      }
    })();
    inflight.set(team, p);
    return p;
  }

  async function keyFor(team: string, kid: string): Promise<CryptoKey | undefined> {
    const known = keys.get(team)?.get(kid);
    if (known) return known;
    if (inflight.has(team)) await inflight.get(team); // a fetch is running: wait for it instead of starting another
    else {
      const t = now();
      if (t - (lastFail.get(team) ?? -Infinity) < FAIL_BACKOFF_MS) return undefined; // the fetch just failed
      if (t - (lastOk.get(team) ?? -Infinity) < REFETCH_MIN_MS) return undefined; // fetched fine, the kid is simply unknown
      await refresh(team);
    }
    return keys.get(team)?.get(kid);
  }

  /** The identity in a valid token, or null. Never throws: any problem is "not verified". */
  async function verify(token: string | null, cfg: { teamDomain: string; aud: string }): Promise<Identity | null> {
    try {
      const parts = token?.split(".") ?? [];
      if (parts.length !== 3) return null;
      const header = parseJson(parts[0]!);
      const claims = parseJson(parts[1]!);
      if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return null;

      const key = await keyFor(cfg.teamDomain, header.kid);
      if (!key) return null;
      const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
      if (!ok) return null;

      const t = now() / 1000;
      if (typeof claims.exp !== "number" || claims.exp + SKEW_S < t) return null;
      if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - SKEW_S > t)) return null;
      if (claims.iss !== `https://${cfg.teamDomain}`) return null;
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!aud.includes(cfg.aud)) return null;

      if (typeof claims.email === "string" && claims.email) return { email: claims.email.toLowerCase(), kind: "user" };
      if (typeof claims.common_name === "string" && claims.common_name) return { email: claims.common_name, kind: "service" };
      return null;
    } catch (e) {
      console.warn("access verify failed", e instanceof Error ? e.message : "error");
      return null;
    }
  }

  return { verify };
}

const shared = makeAccessVerifier();
let warned = false;

const LOCAL = new Set(["localhost", "127.0.0.1"]);

/** Who is calling? null means "not allowed". Fails closed: with no ACCESS_AUD or team domain nobody gets in.
 * The only bypass is ACCESS_DISABLED="true" (put it in .dev.vars, never in wrangler.jsonc), and it is honoured only for a localhost request. */
export async function identify(req: Request, env: Pick<Env, "ACCESS_AUD" | "ACCESS_TEAM_DOMAIN"> & { ACCESS_DISABLED?: string }, verifier = shared): Promise<Identity | null> {
  if (env.ACCESS_DISABLED === "true" && LOCAL.has(new URL(req.url).hostname)) {
    if (!warned) { warned = true; console.warn("ACCESS_DISABLED=true: Cloudflare Access check is OFF for localhost (local dev only)"); }
    return { email: "dev@local", kind: "dev" };
  }
  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) return null;
  return verifier.verify(req.headers.get("cf-access-jwt-assertion"), { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
}

export const isAdmin = (who: Identity, env: Pick<Env, "ADMIN_EMAIL">) => who.kind === "user" && Boolean(env.ADMIN_EMAIL) && who.email === env.ADMIN_EMAIL.toLowerCase();
