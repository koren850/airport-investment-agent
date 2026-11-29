// The gate in front of POST /api/ask, and the response helpers of the API: one JSON body, or a stream of NDJSON lines.

import { z } from "zod";
import { trimHistory } from "../core/agent/history.js";
import type { ChatTurn } from "../core/index.js";
import { MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from "../limits.js";

// Everything a request must pass before it may cost a model call. No CORS headers anywhere: only our own page may call us.

/** Every API answer goes through here: JSON, never sniffed as something else, never cached. */
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });

const NDJSON = "application/x-ndjson";

/** The page asks for a streamed answer with this Accept header; everything else (the CLI checks, curl) gets one JSON body. */
export const wantsStream = (req: Request): boolean => req.headers.get("accept")?.includes(NDJSON) ?? false;

/**
 * A streamed answer: one JSON object per line, sent as `produce` writes them. The work is handed to waitUntil, so it finishes
 * (and the audit row is written) when the reader has gone away. If `produce` throws, the last line is the same fixed error as a 500.
 */
export function ndjson(ctx: Pick<ExecutionContext, "waitUntil">, produce: (send: (line: object) => void) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (line: object) => void writer.write(encoder.encode(`${JSON.stringify(line)}\n`)).catch(() => {}); // a reader that left is not an error
  ctx.waitUntil(
    produce(send)
      .catch((e) => {
        console.error("unhandled", e instanceof Error ? `${e.name}: ${e.message}` : "error");
        send({ error: "internal" });
      })
      .finally(() => writer.close().catch(() => {})),
  );
  return new Response(readable, { headers: { "content-type": NDJSON, "x-content-type-options": "nosniff", "cache-control": "no-store" } });
}

/** A refused request: the JSON error body and its status, in the shape gateChat returns. */
const fail = (error: string, message: string, status: number) => ({ ok: false as const, res: json({ error, message }, status) });

/** The body of POST /api/ask: a message of 1 to MAX_MESSAGE_CHARS characters (after trimming) and an optional history. */
const Body = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() })).default([]), // the body cap bounds the size; trimHistory cuts
});

export { trimHistory };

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
export async function gateChat(
  req: Request,
  env: Env,
  email: string,
): Promise<{ ok: true; message: string; history: ChatTurn[] } | { ok: false; res: Response }> {
  if (env.DEMO_ENABLED !== "true") return fail("demo_off", "The demo is switched off.", 503);
  if (req.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return fail("bad_content_type", "Send JSON.", 415);
  if (!sameOrigin(req)) return fail("forbidden_origin", "Cross-origin requests are not allowed.", 403);
  // The limit is per verified person (the email from Cloudflare Access), not per address.
  const { success } = await env.CHAT_LIMITER.limit({ key: `user:${email}` });
  if (!success) return fail("rate_limited", "Too many questions. Please wait a minute.", 429);

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return fail("too_large", "Request body is too large.", 413);
  const text = await readCapped(req, MAX_BODY_BYTES);
  if (text === null) return fail("too_large", "Request body is too large.", 413);

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("bad_json", "Body must be JSON.", 400);
  }
  const body = Body.safeParse(raw);
  if (!body.success)
    return fail("bad_request", `message must be 1-${MAX_MESSAGE_CHARS} characters; history turns need role user or assistant.`, 400);

  return { ok: true, message: body.data.message, history: trimHistory(body.data.history) };
}
