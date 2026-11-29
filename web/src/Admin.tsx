import { useEffect, useMemo, useState } from "react";
import { NAMES } from "./answeredBy";

// #/admin: the audit log of reviewer questions and answers as a dashboard: a summary of the rows loaded, filters, and one card per
// question. Refreshed every 30 s. The server refuses anyone but the admin. Rows written before migration 0002 have null in the
// answer fields. English only, like the rest of the admin tools.
/** One question in the audit log, as /api/admin/audit sends it. */
interface AuditRow {
  id: number;
  ts: string;
  email: string;
  question: string;
  lang: string;
  model: string;
  latency_ms: number;
  outcome: string;
  steps: number;
  tools: string;
  answer: string | null;
  answered_by: string | null;
  guard: string | null; // JSON {result, flagged, misplaced?}
  attempts: string | null; // JSON [{model, ms, tokens, outcome}]
  history_len: number | null;
}
/** The parsed `guard` column of a row. `misplaced` is only there when the watch check flagged something. */
interface Guard {
  result: string;
  flagged?: string[];
  misplaced?: string[];
}
/** One try of one model, from the `attempts` column. */
interface Attempt {
  model: string;
  ms: number;
  tokens: number;
  outcome: string;
}
/** How many questions one person asked, and when the last one was. */
interface Count {
  email: string;
  n: number;
  last: string;
}
/** Who wrote the answer: the main model, its backup, the tool data alone, nobody, or a model this page does not know by name. */
type Who = "flash" | "lite" | "data" | "none" | "other";

/** A JSON column as a value; null for an old row or text that is not JSON. */
function parsed<T>(text: string | null): T | null {
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

/** The model id without its provider prefix: "gemini:gemini-3.8-flash" is "gemini-3.8-flash". */
const bare = (id: string): string => (id.includes(":") ? id.slice(id.indexOf(":") + 1) : id);

/** The audit row's `ts` as a Date. D1's own default is "YYYY-MM-DD HH:MM:SS" in UTC with no zone mark; the Worker writes ISO with a Z. */
function when(ts: string): Date {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts.replace(" ", "T")}Z`);
}

/** "Sun 29 Nov, 11:18" in the reader's time zone; the raw text when the date is not valid. */
function humanTime(ts: string): string {
  const d = when(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}

/** "3 hours ago", "yesterday", "just now": how long before `now` the row was written. */
function ago(ts: string, now: number): string {
  const sec = Math.round((when(ts).getTime() - now) / 1000);
  if (Number.isNaN(sec)) return "";
  if (Math.abs(sec) < 60) return "just now";
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const)
    if (Math.abs(sec) >= size) return rtf.format(Math.trunc(sec / size), unit);
  return "";
}

/** The p-th percentile (0 to 1) of numbers, by nearest rank; null for none. */
function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

/** A thousands-separated whole number. */
const num = (n: number): string => Math.round(n).toLocaleString("en-US");
/** Milliseconds as seconds with one decimal, or a dash for none. */
const secs = (ms: number | null): string => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);

/** What the row says about who answered. `attempts` decide the backup case; an old row has only the provider in `model`. */
function who(r: AuditRow, attempts: Attempt[]): { kind: Who; label: string; backup: boolean } {
  const by = r.answered_by ?? r.model;
  if (by === "data") return { kind: "data", label: "Data only", backup: false };
  if (by === "none") return { kind: "none", label: r.answered_by === null ? "No answer (old row)" : "No answer", backup: false };
  const id = bare(by);
  const backup = attempts.findIndex((a) => a.outcome === "ok") > 0;
  const name = NAMES[id] ?? id;
  if (id === "gemini-3.8-flash") return { kind: "flash", label: backup ? `${name} · backup` : name, backup };
  if (id === "gemini-3.5-flash-lite") return { kind: "lite", label: `${name} · backup`, backup: true };
  return { kind: "other", label: name, backup };
}

/** A short name for a model in the attempts timeline. */
function shortModel(id: string): string {
  const b = bare(id);
  if (b === "gemini-3.8-flash") return "Flash";
  if (b === "gemini-3.5-flash-lite") return "Flash-Lite";
  return b;
}

/** Attempt outcomes where the model itself did not fail: the guard or the step limit stopped its draft. */
const GUARD_STOPS = new Set(["unverified", "step_limit"]);
/** Outcomes that are not a model failure: it answered, it was resting, or its draft was stopped. */
const NOT_A_FAILURE = new Set(["ok", "resting", ...GUARD_STOPS]);

/** A row with everything the cards and the summary read from it, worked out once. */
interface Item {
  row: AuditRow;
  attempts: Attempt[];
  guard: Guard | null;
  flagged: string[];
  misplaced: string[];
  who: { kind: Who; label: string; backup: boolean };
  /** Attempts where the model itself failed (timeout, error, http, rate limit). */
  failed: number;
  /** Whether the guard or the step limit stopped a draft. */
  stopped: boolean;
  /** Why the row is on the "only problems" list; empty when it is not. */
  problems: string[];
}

/** Works out the parsed columns and the problem list of one row. */
function itemOf(row: AuditRow): Item {
  const rawAttempts = parsed<Attempt[]>(row.attempts);
  const attempts = Array.isArray(rawAttempts) ? rawAttempts.filter((a) => a && typeof a === "object") : [];
  const rawGuard = parsed<Guard>(row.guard);
  const guard: Guard | null = rawGuard && typeof rawGuard === "object" ? { ...rawGuard, result: String(rawGuard.result ?? "") } : null;
  const flagged = Array.isArray(guard?.flagged) ? guard.flagged : [];
  const misplaced = Array.isArray(guard?.misplaced) ? guard.misplaced : [];
  const w = who(row, attempts);
  const failed = attempts.filter((a) => !NOT_A_FAILURE.has(a.outcome)).length;
  const stopped = attempts.some((a) => GUARD_STOPS.has(a.outcome));
  const problems = [
    ...(w.backup ? ["backup model"] : []),
    ...(failed ? ["model failed"] : []),
    ...(stopped ? ["guard stopped"] : []),
    ...(flagged.length ? ["guard"] : []),
    ...(misplaced.length ? ["watch"] : []),
    ...(row.outcome === "error" || row.outcome === "data_mode" ? [row.outcome] : []),
  ];
  return { row, attempts, guard, flagged, misplaced, who: w, failed, stopped, problems };
}

/** One number of the summary strip: what it counts, the number, a small note, and a tone when the number is a warning. */
function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "bad" | "warn" }) {
  return (
    <div className={`au-stat${tone ? ` au-stat-${tone}` : ""}`}>
      <dt>{label}</dt>
      <dd>
        {value}
        {note && <small>{note}</small>}
      </dd>
    </div>
  );
}

/** The summary strip: volume, speed, who answered, and what went wrong, over the rows given. */
function Summary({ items }: { items: Item[] }) {
  const lat = items.map((i) => i.row.latency_ms);
  const lengths = items.flatMap((i) => (i.row.answer === null ? [] : [i.row.answer.length]));
  const count = (kind: Who) => items.filter((i) => i.who.kind === kind).length;
  const failedAttempts = items.reduce((n, i) => n + i.failed, 0);
  const failedQuestions = items.filter((i) => i.failed).length;
  const blocks = items.filter((i) => i.guard?.result === "blocked").length;
  const rewritten = items.filter((i) => i.flagged.length && i.guard?.result !== "blocked").length;
  const watch = items.filter((i) => i.misplaced.length).length;
  const med = percentile(lengths, 0.5);
  return (
    <section className="au-summary" aria-label="Summary of the rows loaded">
      <dl className="au-stats">
        <Stat label="Questions" value={num(items.length)} />
        <Stat label="People" value={num(new Set(items.map((i) => i.row.email)).size)} />
        <Stat label="Median latency" value={secs(percentile(lat, 0.5))} />
        <Stat label="Slowest 10% (p90)" value={secs(percentile(lat, 0.9))} note="latency at or above" />
        <Stat label="Gemini 3.8 Flash" value={num(count("flash"))} note="main model" />
        <Stat label="Flash-Lite" value={num(count("lite"))} note="backup model" tone={count("lite") ? "warn" : undefined} />
        <Stat label="Data reply" value={num(count("data"))} note="no model answered" tone={count("data") ? "warn" : undefined} />
        <Stat label="No answer" value={num(count("none"))} note="fixed line only" tone={count("none") ? "bad" : undefined} />
        <Stat
          label="Model timeouts / errors"
          value={num(failedAttempts)}
          note={failedQuestions ? `in ${num(failedQuestions)} questions` : "attempts"}
          tone={failedAttempts ? "bad" : undefined}
        />
        <Stat label="Guard blocks" value={num(blocks)} note="no model answer shown" tone={blocks ? "bad" : undefined} />
        <Stat label="Drafts rewritten" value={num(rewritten)} note="numbers flagged, then passed" tone={rewritten ? "warn" : undefined} />
        <Stat label="Watch flags" value={num(watch)} note="misplaced numbers" tone={watch ? "warn" : undefined} />
        <Stat label="Median answer" value={med === null ? "-" : num(med)} note="characters" />
      </dl>
    </section>
  );
}

/** The attempts of one question as a left-to-right timeline of chips, in the order the models were tried. */
function Timeline({ attempts }: { attempts: Attempt[] }) {
  if (!attempts.length) return null;
  return (
    <ol className="au-attempts" aria-label="Model attempts">
      {attempts.map((a, i) => {
        const stop = GUARD_STOPS.has(a.outcome);
        const tone = a.outcome === "ok" ? "ok" : a.outcome === "resting" ? "rest" : a.outcome === "timeout" || stop ? "warn" : "bad";
        return (
          <li key={i} className={`au-attempt au-attempt-${tone}`}>
            <b>{shortModel(a.model)}</b>
            <span>{stop ? "guard stopped" : a.outcome}</span>
            {a.ms > 0 && <span>{num(a.ms)} ms</span>}
            {a.tokens > 0 && <span>{num(a.tokens)} tok</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** One question: when, who, the question, chips for how it went, the attempts, the guard, and the answer behind a toggle. */
function QuestionCard({ item, now }: { item: Item; now: number }) {
  const { row, guard, flagged, misplaced } = item;
  const [open, setOpen] = useState(false);
  const tools = row.tools ? row.tools.split(",").filter(Boolean) : [];
  const whoTone = item.who.kind === "flash" && !item.who.backup ? "ok" : item.who.kind === "none" ? "bad" : "warn";
  return (
    <article className={`card au-card${item.problems.length ? " au-card-problem" : ""}`}>
      <header className="au-head">
        <time dateTime={Number.isNaN(when(row.ts).getTime()) ? undefined : when(row.ts).toISOString()} title={row.ts}>
          <b>{humanTime(row.ts)}</b>
          {ago(row.ts, now) && <span> · {ago(row.ts, now)}</span>}
        </time>
        <span className="au-email">{row.email}</span>
      </header>
      <p className="au-question" dir="auto">
        {row.question}
      </p>
      <div className="au-chips">
        <span className={`badge badge-${whoTone}`}>{item.who.label}</span>
        <span className="badge">{row.lang}</span>
        <span className="badge">{secs(row.latency_ms)}</span>
        {row.outcome !== "stop" && <span className={`badge ${row.outcome === "error" ? "badge-bad" : "badge-warn"}`}>{row.outcome}</span>}
        {tools.map((t, i) => (
          <span key={i} className="badge au-tool">
            {t}
          </span>
        ))}
        {row.history_len ? <span className="badge">{row.history_len} earlier turns</span> : null}
      </div>
      <Timeline attempts={item.attempts} />
      {guard && (
        <div className="au-guard">
          <span className={`badge ${guard.result === "passed" ? "badge-ok" : guard.result === "blocked" ? "badge-bad" : "badge-warn"}`}>
            Guard: {guard.result.replace("_", " ")}
          </span>
          {flagged.length > 0 && (
            <span className="au-nums au-nums-bad">
              flagged <code>{flagged.join(", ")}</code>
            </span>
          )}
          {misplaced.length > 0 && (
            <span className="au-nums au-nums-warn">
              watch: misplaced <code>{misplaced.join(", ")}</code>
            </span>
          )}
        </div>
      )}
      {row.answer !== null && (
        <div className="au-answer">
          <button type="button" className="au-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide answer" : `Show answer (${num(row.answer.length)} chars)`}
          </button>
          {open && (
            <div className="au-answer-text" dir="auto">
              {row.answer}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * The audit log page. It loads the log when it opens and every 30 seconds after, for everyone or for the one email picked. A failed
 * load shows its error and keeps the last rows on screen; a 403 from the server reads "Admin only.".
 */
export function Admin() {
  const [data, setData] = useState<{ rows: AuditRow[]; counts: Count[] } | null>(null);
  const [error, setError] = useState("");
  const [email, setEmail] = useState(""); // "" = everyone
  const [onlyProblems, setOnlyProblems] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`/api/admin/audit${email ? `?email=${encodeURIComponent(email)}` : ""}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.status === 403 ? "Admin only." : `Request failed (${r.status})`);
          return r.json();
        })
        .then((d) => {
          if (live) {
            setData(d);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(e instanceof Error ? e.message : "Could not load the audit log");
        });
    load();
    const id = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [email]);
  const items = useMemo(() => (data ? data.rows.map(itemOf) : []), [data]);
  const shown = onlyProblems ? items.filter((i) => i.problems.length) : items;
  const problemCount = items.filter((i) => i.problems.length).length;
  const now = Date.now();
  // The picker lists the people of the last 7 days (the counts are never filtered), plus the chosen one if they are older.
  const people = data ? [...data.counts, ...(email && !data.counts.some((c) => c.email === email) ? [{ email, n: 0, last: "" }] : [])] : [];

  return (
    <main className="page">
      <h1>Audit log</h1>
      {error && (
        <p role="alert" className="callout callout-error">
          {error}
        </p>
      )}
      {!data && !error && (
        <p className="state" role="status">
          Loading...
        </p>
      )}
      {data && (
        <>
          <p className="page-lede">
            Refreshes every 30 seconds. The last {data.rows.length} questions{email ? ` from ${email}` : ""}.
          </p>
          <Summary items={items} />
          <div className="au-filters">
            <label className="au-field">
              <span>Person</span>
              <select value={email} onChange={(e) => setEmail(e.target.value)}>
                <option value="">Everyone</option>
                {people.map((c) => (
                  <option key={c.email} value={c.email}>
                    {c.n ? `${c.email} (${c.n})` : c.email}
                  </option>
                ))}
              </select>
            </label>
            <label className="au-check">
              <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
              <span>Only problems</span>
              <small aria-hidden="true">{num(problemCount)}</small>
            </label>
          </div>
          <div className="au-list">
            {shown.map((i) => (
              <QuestionCard key={i.row.id} item={i} now={now} />
            ))}
            {!shown.length && (
              <p className="state" role="status">
                {onlyProblems ? "No problems in these rows." : "No questions yet."}
              </p>
            )}
          </div>
        </>
      )}
    </main>
  );
}
