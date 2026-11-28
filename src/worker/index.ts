import { airportTools, ask, buildSystemPrompt, makeProviders, type AgentEvent } from "../core/index.js";
import { identify } from "./access.js";
import { d1Store } from "./d1Store.js";
import { gateChat, json } from "./gate.js";
import { buildSafeResponse } from "./response.js";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);

    // Health has no gate and calls no model: it answers even when the switch is off.
    if (pathname === "/api/health" && req.method === "GET") {
      const row = await env.DB.prepare("SELECT data_through AS dataThrough FROM source_meta WHERE source = 'faa_enplanements_cy2025'").first<{ dataThrough: string }>();
      return json({ ok: true, commit: env.COMMIT, demo: env.DEMO_ENABLED === "true", ...row });
    }

    // Every other API route needs a verified Cloudflare Access identity.
    if (pathname.startsWith("/api/")) {
      const who = await identify(req, env);
      if (!who) return json({ error: "forbidden", message: "Access is restricted." }, 403);
    }

    if (pathname === "/api/ask") {
      const gate = await gateChat(req, env);
      if (!gate.ok) return gate.res;

      // makeProviders throws when a key is missing: answer with a clear 503, not a crash.
      let providers;
      try { providers = makeProviders({ ...env, MODEL_CHAIN: "a,b" }); }
      catch (err) { return json({ error: "keys_not_configured", message: err instanceof Error ? err.message : "API keys are not configured." }, 503); }

      const events: AgentEvent[] = []; // the attempts (model, ms, tokens, outcome) for the page's trace
      const store = d1Store(env.DB, env.COMMIT);
      const run = () => ask({ providers, tools: airportTools(), data: store, system: buildSystemPrompt() }, { message: gate.message, history: gate.history }, (e) => events.push(e));
      return json({ ...(await buildSafeResponse(gate.message, events, run)), d1Queries: store.queries }); // d1Queries: reads this request cost
    }

    return json({ error: "not_found" }, 404);
  },
} satisfies ExportedHandler<Env>;
