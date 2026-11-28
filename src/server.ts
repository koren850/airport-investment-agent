import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { makeProvider } from "./config.js";
import type { AgentSession } from "./agent/agent.js";
import { createAirportAgent } from "./agent/index.js";
import { snapshot } from "./data/db.js";

// HTTP API + chat page.
//   POST /api/chat  { sessionId?, message } -> { sessionId, reply, toolCalls, steps, latencyMs }
//   GET  /api/trace/:sessionId               -> tool-call trace (the "reasoning trace" panel)
//   GET  /api/sources                        -> snapshot source_meta (dataset, data-through, downloaded)
// Sessions live in memory.
// TODO Saturday (research/03 §6, §8): SSE stream of tool events, rate limit + daily cap (public demo link), session TTL.

const provider = makeProvider();
const { agent } = createAirportAgent(provider);
const sessions = new Map<string, AgentSession>();

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use(express.static(join(dirname(fileURLToPath(import.meta.url)), "../public")));

const ChatBody = z.object({ sessionId: z.string().max(64).optional(), message: z.string().min(1).max(2000) });

app.post("/api/chat", async (req, res) => {
  const body = ChatBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: z.prettifyError(body.error) });
  let session = body.data.sessionId ? sessions.get(body.data.sessionId) : undefined;
  if (!session) {
    session = agent.createSession();
    sessions.set(session.state.sessionId, session);
  }
  try {
    const r = await session.handle(body.data.message);
    res.json({ sessionId: session.state.sessionId, ...r });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "the assistant is unavailable, please try again" });
  }
});

app.get("/api/trace/:sessionId", (req, res) => {
  res.json(agent.audit.forSession(req.params.sessionId));
});

app.get("/api/sources", (_req, res) => {
  res.json(snapshot()?.prepare("SELECT source, url, data_through, downloaded_at, rows, note FROM source_meta ORDER BY source").all() ?? []);
});

app.get("/health", (_req, res) => res.json({ ok: true, provider: provider.name, snapshot: Boolean(snapshot()) }));

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`http://localhost:${port} (provider: ${provider.name})`));
