import { z } from "zod";
import { HISTORY_CHARS, HISTORY_TURNS, MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from "../limits.js";

// Everything a request must pass before it may cost a model call. No CORS headers anywhere: only our own page may call us.

/** Every API answer goes through here: JSON, never sniffed as something else, never cached. */
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });

const fail = (error: string, message: string, status: number) => ({ ok: false as const, res: json({ error, message }, status) });

export type ChatTurn = { role: "user" | "assistant"; content: string };

const Body = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4_000) })).max(30).default([]),
});

/** The last few turns, then the oldest dropped until the text fits the budget. */
export function trimHistory(history: ChatTurn[]): ChatTurn[] {
  const kept = history.slice(-HISTORY_TURNS);
  while (kept.reduce((n, t) => n + t.content.length, 0) > HISTORY_CHARS) kept.shift();
  return kept;
}

/** Reads the body but gives up past the cap, so a request with no Content-Length cannot fill memory. */
async function readCapped(req: Request, cap: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The checks for POST /api/ask, in this order. The rate limit comes BEFORE the body is read, so a flood costs almost nothing. */
export async function gateChat(req: Request, env: Env): Promise<{ ok: true; message: string; history: ChatTurn[] } | { ok: false; res: Response }> {
  if (env.DEMO_ENABLED !== "true") return fail("demo_off", "The demo is switched off.", 503);
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
  if (!req.headers.get("content-type")?.includes("application/json")) return fail("bad_content_type", "Send JSON.", 415);

  const { success } = await env.CHAT_LIMITER.limit({ key: req.headers.get("cf-connecting-ip") ?? "unknown" });
  if (!success) return fail("rate_limited", "Too many questions. Please wait a minute.", 429);

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return fail("too_large", "Request body is too large.", 413);
  const text = await readCapped(req, MAX_BODY_BYTES);
  if (text === null) return fail("too_large", "Request body is too large.", 413);

  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return fail("bad_json", "Body must be JSON.", 400); }
  const body = Body.safeParse(raw);
  if (!body.success) return fail("bad_request", `message must be 1-${MAX_MESSAGE_CHARS} characters; history turns need role user or assistant.`, 400);

  return { ok: true, message: body.data.message, history: trimHistory(body.data.history) };
}
