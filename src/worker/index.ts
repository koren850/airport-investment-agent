// The Worker's entry: every request that is not a static file. Health, who am I, the admin's audit log and POST /api/ask.

import {
  airportTools,
  ask,
  type AskResult,
  detectLang,
  LIVE_CHAIN,
  makeProviders,
  progressLine,
  progressStart,
  type AgentEvent,
} from "../core/index.js";
import type { LlmProvider } from "../core/llm/provider.js";
import { identify, isAdmin, type makeAccessVerifier } from "./access.js";
import { answeredBy, guardSummary, readAudit, writeAudit, type AuditRow } from "./audit.js";
import { d1Store } from "./d1Store.js";
import { gateChat, json, ndjson, wantsStream } from "./gate.js";
import { buildSafeResponse } from "./response.js";

/** Tests replace the model chain; production uses the real one. */
export interface Deps {
  // the model chain to use in place of LIVE_CHAIN
  providers?: (env: Env) => LlmProvider[];
  // an Access verifier with its own key cache, in place of the shared one
  verifier?: ReturnType<typeof makeAccessVerifier>;
}

/** Addresses a reader may type for a page that lives behind a hash route. */
const PAGES: Record<string, string> = { "/evals": "evals", "/admin": "admin" };

/**
 * All routing, in the order the checks run:
 * 1. A path outside /api/ has no static file behind it: 404, or for a browser that typed a page address, a redirect to that page.
 * 2. /api/health (GET or HEAD) answers with no gate.
 * 3. Every other API route needs a verified Cloudflare Access identity: 403 without one.
 * 4. GET /api/me says who is calling. GET /api/admin/audit returns the audit log, to the admin only.
 * 5. /api/ask passes the gate (gate.ts: switch, method, content type, origin, rate limit, body), builds the model chain (503 when
 *    a key is missing), runs ask() and writes one audit row after the response is built. The reply is one JSON body, or for the
 *    page, NDJSON: status lines while the agent works, then the same answer object as the last line.
 * Any other /api/ path is a 404. An error thrown here is caught by handle().
 */
async function route(req: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">, deps: Deps = {}): Promise<Response> {
  const { pathname } = new URL(req.url);
  // Static files are served before the Worker runs. What arrives here outside /api/ is a path with no file (wrangler.jsonc,
  // not_found_handling "none"): 404 and never cached, so a missing /assets/ file cannot be stored as if it were the real one.
  // A person who typed a page address (/evals: the pages are hash routes) is sent to the page instead of being shown that JSON.
  // Never under /assets/: a missing script or stylesheet must stay a 404.
  if (!pathname.startsWith("/api/")) {
    const asPage =
      req.method === "GET" &&
      (req.headers.get("accept") ?? "").includes("text/html") &&
      !pathname.startsWith("/assets/") &&
      pathname !== "/"; // "/" here means index.html is missing: a 302 to "/" would loop
    if (!asPage) return json({ error: "not_found" }, 404);
    const view = PAGES[pathname.replace(/\/+$/, "")];
    return new Response(null, { status: 302, headers: { location: view ? `/#/${view}` : "/", "cache-control": "no-store" } });
  }

  // Health has no gate and calls no model or database: it answers even when the switch is off. Nothing in it is secret.
  if (pathname === "/api/health" && req.method === "HEAD")
    return new Response(null, { status: 200, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });
  if (pathname === "/api/health" && req.method === "GET") return json({ ok: true, demo: env.DEMO_ENABLED === "true" });

  // Every other API route needs a verified Cloudflare Access identity.
  const who = await identify(req, env, deps.verifier);
  if (!who) return json({ error: "forbidden", message: "Access is restricted." }, 403);

  if (pathname === "/api/me" && req.method === "GET") return json({ email: who.email, admin: isAdmin(who, env) });

  if (pathname === "/api/admin/audit" && req.method === "GET") {
    if (!isAdmin(who, env)) return json({ error: "forbidden", message: "Admin only." }, 403);
    // ?email=someone@example.com: that person's rows only. Access gives emails in lower case, and so does the audit row.
    const email = new URL(req.url).searchParams.get("email")?.trim().toLowerCase();
    return json(await readAudit(env.DB, email || undefined));
  }

  if (pathname === "/api/ask") {
    const gate = await gateChat(req, env, who.email);
    if (!gate.ok) return gate.res;

    // The chain is fixed here on purpose: the live site always tries model a, then c (LIVE_CHAIN), so a stray MODEL_CHAIN variable (even "mock") cannot change what visitors get.
    // makeProviders throws when a key is missing: answer with a clear 503, not a crash.
    let providers: LlmProvider[];
    try {
      providers = deps.providers ? deps.providers(env) : makeProviders({ ...env, MODEL_CHAIN: LIVE_CHAIN });
    } catch (err) {
      console.error("providers not available", err instanceof Error ? err.message : "error");
      return json({ error: "keys_not_configured", message: "The model keys are not configured." }, 503);
    }

    const events: AgentEvent[] = []; // the attempts (model, ms, tokens, outcome) for the page's trace
    const started = Date.now();
    const audit = (row: Omit<AuditRow, "ts" | "email" | "question" | "latency_ms">) =>
      ctx.waitUntil(
        writeAudit(env.DB, { email: who.email, question: gate.message, latency_ms: Date.now() - started, ...row }).catch((e) =>
          console.error("audit write failed", e instanceof Error ? e.message : "error"),
        ),
      );

    const lang = detectLang(gate.message);
    const store = d1Store(env.DB, env.COMMIT);
    /** Answers the question. `onStatus` gets a short line for each step the reader may see while waiting. */
    const answer = async (onStatus: (line: string) => void = () => {}) => {
      let result: AskResult | undefined;
      const run = async () =>
        (result = await ask({ providers, tools: airportTools(), data: store }, { message: gate.message, history: gate.history }, (e) => {
          events.push(e);
          const line = progressLine(e, lang);
          if (line) onStatus(line);
        }));
      // The client gets model, outcome, ms and tokens only; the provider's error detail stays here.
      const body = await buildSafeResponse(gate.message, events, run); // never throws: a failed ask is answered with the fixed error line
      for (const e of events)
        if (e.type === "attempt" && e.detail) console.warn("model attempt", `${e.provider}:${e.model}`, e.outcome, e.detail);
      audit({
        lang: body.lang,
        model: body.model,
        outcome: result ? (result.stoppedBy ?? result.finish) : "error",
        steps: body.steps,
        tools: result?.toolCalls.map((t) => t.name).join(",") ?? "",
        answer: body.reply, // the text the reader sees, after the number guard
        answered_by: answeredBy(body),
        guard: guardSummary(events, body.model !== "none"),
        attempts: JSON.stringify(body.attempts),
        history_len: gate.history.length,
      });
      return { ...body, d1Queries: store.queries }; // d1Queries: reads this request cost
    };

    if (!wantsStream(req)) return json(await answer());
    // The page's request: status lines while the agent works, then the same answer object as the last line.
    // The answer text is still sent only once, whole, after the number guard: the lines before it are written by code (core/progress.ts).
    return ndjson(ctx, async (send) => {
      send({ status: progressStart(lang) });
      send({ answer: await answer((status) => send({ status })) });
    });
  }

  return json({ error: "not_found" }, 404);
}

/** One top-level catch: whatever goes wrong, the client gets the same short JSON, and the cause stays in the server log. */
export async function handle(req: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">, deps: Deps = {}): Promise<Response> {
  try {
    return await route(req, env, ctx, deps);
  } catch (e) {
    console.error("unhandled", e instanceof Error ? `${e.name}: ${e.message}` : "error");
    return json({ error: "internal" }, 500);
  }
}

/** The Worker itself: every request goes to handle(). */
export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => handle(req, env, ctx),
} satisfies ExportedHandler<Env>;
