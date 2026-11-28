import { z } from "zod";
import { HISTORY_CHARS, HISTORY_TURN_CHARS, HISTORY_TURNS, MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from "../limits.js";

// Everything a request must pass before it may cost a model call. No CORS headers anywhere: only our own page may call us.

/** Every API answer goes through here: JSON, never sniffed as something else, never cached. */
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });

const fail = (error: string, message: string, status: number) => ({ ok: false as const, res: json({ error, message }, status) });

export type ChatTurn = { role: "user" | "assistant"; content: string };

const Body = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() })).default([]), // the body cap bounds the size; trimHistory cuts
});

/** Characters are counted as code points, so a cut never splits an emoji (a lone surrogate would be invalid text for the model API). */
const cut = (s: string, n: number) => { const cp = Array.from(s); return cp.length <= n ? s : cp.slice(0, n).join(""); };
const size = (s: string) => Array.from(s).length;

/** Empty turns dropped, the last few kept, each cut to its cap, the oldest dropped until the text fits the budget; never starts with an assistant turn. */
export function trimHistory(history: ChatTurn[]): ChatTurn[] {
  const kept = history.filter((t) => t.content.trim() !== "").slice(-HISTORY_TURNS).map((t) => ({ role: t.role, content: cut(t.content, HISTORY_TURN_CHARS) }));
  while (kept.reduce((n, t) => n + size(t.content), 0) > HISTORY_CHARS) kept.shift();
  while (kept[0]?.role === "assistant") kept.shift();
  return kept;
}

/** The rate-limit key: an IPv4 address as it is, an IPv6 address reduced to its /64 (one subscriber owns a whole /64). */
export function limiterKey(ip: string): string {
  const v = ip.trim().toLowerCase();
  if (!v.includes(":")) return v;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = v.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

/** Only our own page may call us: a cross-origin Origin or a Sec-Fetch-Site other than same-origin is refused. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== new URL(req.url).origin) return false;
  const site = req.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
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
export async function gateChat(req: Request, env: Env, email?: string): Promise<{ ok: true; message: string; history: ChatTurn[] } | { ok: false; res: Response }> {
  if (env.DEMO_ENABLED !== "true") return fail("demo_off", "The demo is switched off.", 503);
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return fail("bad_content_type", "Send JSON.", 415);
  if (!sameOrigin(req)) return fail("forbidden_origin", "Cross-origin requests are not allowed.", 403);
  // The limit is per verified person; the client address is the fallback when no identity was given.
  const ip = req.headers.get("cf-connecting-ip");
  if (!email && !ip) return fail("bad_request", "Missing client address.", 400);

  const { success } = await env.CHAT_LIMITER.limit({ key: email ? `user:${email}` : limiterKey(ip!) });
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
