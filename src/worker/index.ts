import { airportTools, ask, buildSystemPrompt, makeProviders, type AgentEvent, type ChatTurn } from "../core/index.js";
import { HISTORY_CHARS, HISTORY_TURNS, MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from "../limits.js";
import { d1Store } from "./d1Store.js";
import { buildResponse } from "./response.js";

const json = (body: unknown, status = 200) => Response.json(body, { status });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);

    if (pathname === "/api/health" && req.method === "GET") {
      const row = await env.DB.prepare("SELECT data_through AS dataThrough FROM source_meta WHERE source = 'faa_enplanements_cy2025'").first<{ dataThrough: string }>();
      return json({ ok: true, commit: env.COMMIT, demo: env.DEMO_ENABLED === "true", ...row });
    }

    if (pathname === "/api/ask" && req.method === "POST") {
      if (env.DEMO_ENABLED !== "true") return json({ error: "demo_off", message: "The demo is switched off." }, 503);

      const text = await req.text();
      if (text.length > MAX_BODY_BYTES) return json({ error: "too_large", message: "Request body is too large." }, 413);
      let body: { message?: unknown; history?: unknown };
      try { body = JSON.parse(text); } catch { return json({ error: "bad_json", message: "Body must be JSON." }, 400); }
      if (typeof body.message !== "string" || !body.message.trim() || body.message.length > MAX_MESSAGE_CHARS)
        return json({ error: "bad_message", message: `message must be 1-${MAX_MESSAGE_CHARS} characters.` }, 400);

      // Keep the last few well-formed turns, then drop the oldest until the size budget fits.
      const history = (Array.isArray(body.history) ? body.history : [])
        .filter((t): t is ChatTurn => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string")
        .slice(-HISTORY_TURNS);
      while (history.reduce((n, t) => n + t.content.length, 0) > HISTORY_CHARS) history.shift();

      // makeProviders throws when a key is missing: answer with a clear 503, not a crash.
      let providers;
      try { providers = makeProviders({ ...env, MODEL_CHAIN: "a,b" }); }
      catch (err) { return json({ error: "keys_not_configured", message: err instanceof Error ? err.message : "API keys are not configured." }, 503); }

      const events: AgentEvent[] = []; // the attempts (model, ms, tokens, outcome) for the page's trace
      const result = await ask({ providers, tools: airportTools(), data: d1Store(env.DB), system: buildSystemPrompt() }, { message: body.message, history }, (e) => events.push(e));
      return json(buildResponse(body.message, result, events));
    }

    return json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<Env>;
