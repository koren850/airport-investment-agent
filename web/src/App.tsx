import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { detectLang } from "../../src/core/lang";
import { BASE, forReader } from "../../src/core/tools/baseNotes";
import { MAX_MESSAGE_CHARS, REQUEST_TIMEOUT_MS } from "../../src/limits";
import {
  addStep,
  askError,
  charCount,
  clampChars,
  clientHistory,
  CLIENT_TIMEOUT_MS,
  cliLine,
  cliParts,
  COUNTER_FROM,
  isSendKey,
  readAnswer,
  requestError,
  STREAM_HEADERS,
  timeoutSignal,
} from "./ask";
import { AirportMap } from "./AirportMap";
import { CliChip } from "./CliChip";
import { AlertIcon, DatabaseIcon, MicIcon, PlaneIcon, SendIcon, ShieldIcon, SpeakerIcon, StopIcon } from "./icons";
import { assumptionsIn, dirFor, labelsFor } from "./labels";
import { createLock } from "./lock";
import { Markdown } from "./markdown";
import { Overview } from "./Overview";
import { locatorOf } from "./locator";
import { askAbout, fillQuestion, nationalData, nationalNow, type OverviewData, overviewRows } from "./national";
import { Ranking } from "./Ranking";
import type { Answer, RankedRow, Turn } from "./types";
import { viewOf } from "./view";
import { useSpeechInput } from "./voice/useSpeechInput";
import { useSpeechOutput } from "./voice/useSpeechOutput";

// The four questions of the assignment, a Hebrew one and a what-if. One click each.
const EXAMPLES: { tag: string; q: string }[] = [
  { tag: "Ranking", q: "Which airports in New England are strong candidates for terminal expansion?" },
  { tag: "Congestion", q: "Compare LA and Santa Ana airport congestion levels." },
  { tag: "Long haul", q: "What is the percentage of long haul flights out of Anchorage airport?" },
  { tag: "Unmet demand", q: "What is the unmet flight demand in SFO airport and why?" },
  { tag: "Hebrew", q: "תן לי איש קשר בשדה התעופה של לונדון" },
  { tag: "What-if, after a ranking", q: "What if growth weighs 40%?" },
];

// The last score_airports result of the turn: the table is drawn from it.
const rankingOf = (a: Answer) => a.toolResults.findLast((t) => t.name === "score_airports")?.result.full;
type Item = { question: string; answer: Answer };

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const scrollTo = (el: Element | null) => el?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });

/** Scroll just far enough that `el` is in view. The composer is stuck over the bottom of the page, so "in view" ends at its top edge, which scrollIntoView does not know. */
function reveal(el: Element | null, dock: Element | null) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const floor = (dock?.getBoundingClientRect().top ?? window.innerHeight) - 12;
  const by = r.bottom > floor ? r.bottom - floor : r.top < 0 ? r.top - 76 : 0; // 76: room for the header, like the scroll-margin of an exchange
  if (by) window.scrollBy({ top: by, behavior: calm() ? "auto" : "smooth" });
}

/**
 * Bring a control that has the keyboard focus clear of the sticky header and the docked composer. The browser scrolls a focused control
 * to the edge of the window, and those two cover the edges: the focus would be on something the reader cannot see.
 */
function uncover(el: Element, dock: Element | null) {
  const r = el.getBoundingClientRect();
  const head = document.querySelector(".app-header");
  const top = head && getComputedStyle(head).position === "sticky" ? head.getBoundingClientRect().bottom + 8 : 0;
  const bottom = (dock?.getClientRects().length ? dock.getBoundingClientRect().top : window.innerHeight) - 8; // no boxes: the ask page is hidden
  if (r.height > bottom - top) return; // taller than the room there is (a map, a table): no better place for it
  const by = r.bottom > bottom ? r.bottom - bottom : r.top < top ? r.top - top : 0;
  if (by) window.scrollBy({ top: by, behavior: "instant" });
}

/** `active` is false while another view (evals, admin) is on screen; this page stays mounted but hidden. */
export function App({ active }: { active: boolean }) {
  const [input, setInput] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>(); // the question being answered: shown as a bubble while the agent works
  const [progress, setProgress] = useState<string[]>([]); // what the agent has done so far for that question, one line per step
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<string>(); // the question of the last failed request: its bubble stays, with "Try again"
  const [hebrew, setHebrew] = useState(true);
  const lock = useRef(createLock()); // set in the same tick as the click; `busy` is only new on the next render
  const voice = useSpeechOutput();
  const voiceNow = useRef(voice); // read when the answer arrives, or from a memoised answer card: by then this render's `voice` is old
  useEffect(() => {
    voiceNow.current = voice;
  });
  const spoken = useRef(false); // the question in the box came from the microphone
  const mic = useSpeechInput(hebrew ? "he-IL" : "en-US", (t) => {
    spoken.current = true;
    setInput(clampChars(t));
  });
  const box = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLElement>(null); // the newest exchange, or the one in progress
  const errorCard = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  // The server gets only the plain text of the last few turns, each cut to the cap the server enforces too, so follow-ups work and the body stays small.
  const history = clientHistory(
    items.flatMap((i): Turn[] => [
      { role: "user", content: i.question },
      { role: "assistant", content: i.answer.reply },
    ]),
  );

  async function send(message: string) {
    if (!message.trim() || !lock.current.acquire()) return;
    mic.abort(); // a late result from the microphone must not refill the box; `spoken` is left as it is
    setBusy(true);
    setError("");
    setFailed(undefined);
    setProgress([]);
    setPending(message);
    const typed = message === input; // from the box, not from an example card
    if (typed) setInput("");
    const limit = timeoutSignal(CLIENT_TIMEOUT_MS);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: STREAM_HEADERS,
        body: JSON.stringify({ message, history }),
        signal: limit.signal,
      });
      // Parse defensively: a proxy or the Access login page answers with HTML, not our JSON.
      const read = readAnswer<(Answer & { message?: string }) | null>(res, (line) => setProgress((lines) => addStep(lines, line)));
      const body = await read.catch((e: unknown) => {
        if (e instanceof SyntaxError) return null; // not our JSON
        throw e; // out of time, or the connection broke while the answer was on its way
      });
      if (!res.ok) throw new Error(askError(res.status, message, body?.message));
      if (!body || typeof body.reply !== "string") throw new Error("Unexpected answer from the server. Reload the page and try again.");
      setItems([...items, { question: message, answer: body }]);
      // Read aloud only while the ask page is on screen: nothing should start talking behind the evals or admin page.
      if (voiceNow.current.voiceMode && spoken.current && viewOf(location.hash) === "ask")
        voiceNow.current.speak(body.reply, body.lang, `answer-${items.length}`);
      spoken.current = false;
    } catch (e) {
      setError(requestError(e));
      setFailed(message);
      if (typed) setInput((now) => now || message); // the question goes back into the box, unless something new was typed meanwhile
    } finally {
      limit.clear();
      setPending(undefined);
      setBusy(false);
      lock.current.release();
    }
  }

  // The box grows with the text, up to the max-height in the stylesheet. A hidden page measures 0, so measure again when the page comes back.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight + 2}px`;
  }, [input, active]);

  // Only for the keyboard (:focus-visible): a click is on something the reader already sees. This page stays mounted, so it also
  // serves the other views, which have the same header.
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const el = e.target;
      if (el instanceof Element && el.matches(":focus-visible") && !el.closest(".composer-dock, .app-header")) uncover(el, dock.current);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);

  // Bring the question in progress, then its answer, to the top of the screen; an error card only as far as needed to be seen.
  // While another view is on screen nothing can be scrolled to; `seen` remembers what was last shown, so an answer or error
  // that arrived meanwhile is brought into view on return (after main.tsx has put the old scroll position back), and a return with nothing new leaves that position alone.
  const seen = useRef<{ pending?: string; count: number; error: string }>({ count: 0, error: "" });
  useEffect(() => {
    if (!active) return;
    const was = seen.current;
    seen.current = { pending, count: items.length, error };
    if (was.pending === pending && was.count === items.length && was.error === error) return;
    if (error) reveal(errorCard.current, dock.current);
    else if (pending !== undefined || items.length > 0) scrollTo(latest.current);
  }, [pending, items.length, error, active]);

  // When a request ends, the keyboard goes back to the question box - unless the reader has moved to something else on the page.
  // Not on touch screens: focus there opens the on-screen keyboard over the answer.
  const wasBusy = useRef(false);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!ended || !active || mic.listening || window.matchMedia?.("(pointer: coarse)").matches) return; // never pull focus off a held microphone button
    const at = document.activeElement;
    if (!at || at === document.body || at.closest(".composer")) box.current?.focus({ preventScroll: true });
  }, [busy, active, mic.listening]);

  const toggleRead = useCallback((key: string, reply: string, lang: Answer["lang"]) => {
    const v = voiceNow.current;
    if (v.playing === key) v.stop();
    else v.speak(reply, lang, key);
  }, []);

  // A click on an airport of the landing overview writes the question; the reader sends it (or edits it first). No model call on a stray click.
  const lastFill = useRef<string>(undefined);
  const askAirport = (row: RankedRow) => {
    const next = clampChars(askAbout(row));
    const filled = fillQuestion(input, lastFill.current, next); // a question the reader typed is left alone
    lastFill.current = next;
    if (filled !== input) {
      spoken.current = false;
      setInput(filled);
    }
    box.current?.focus({ preventScroll: true }); // the box is docked at the bottom of the screen, always in view
  };

  const count = charCount(input);
  const empty = items.length === 0 && pending === undefined && failed === undefined;
  const open = pending ?? failed; // the question without an answer yet: in progress, or failed
  const openLang = detectLang(open ?? ""); // the fixed words around it follow the question's language, as the answer will
  const tOpen = labelsFor(openLang);
  return (
    <main className="page ask">
      <h1 className="sr-only">Airport Investment Agent</h1>
      <div className="conversation">
        {empty && <Welcome busy={busy} onAsk={send} onAirport={askAirport} />}
        {items.map((it, i) => (
          <Exchange
            key={i}
            id={`answer-${i}`}
            question={it.question}
            answer={it.answer}
            canRead={voice.supported}
            reading={voice.playing === `answer-${i}`}
            onToggleRead={toggleRead}
            anchor={open === undefined && i === items.length - 1 ? latest : undefined}
          />
        ))}
        {open !== undefined && (
          <article className="exchange" ref={latest}>
            <div className="q-row">
              <h2 className="bubble-q" dir="auto">
                {open}
              </h2>
            </div>
            {pending !== undefined ? (
              <Thinking lang={openLang} steps={progress} />
            ) : (
              <div ref={errorCard} role="alert" className="callout callout-error error-card" dir={dirFor(openLang)}>
                <AlertIcon />
                <div>
                  <p className="error-title">{tOpen.errorTitle}</p>
                  <p dir="auto">{error}</p>
                  <button type="button" className="btn" disabled={busy} onClick={() => send(open)}>
                    {tOpen.tryAgain}
                  </button>
                </div>
              </div>
            )}
          </article>
        )}
        <footer className="page-foot">
          Public data only. Access is restricted and questions are logged (see the design doc, section 7). Voice audio goes to Chrome's
          speech service.
        </footer>
      </div>

      <div className="composer-dock" ref={dock}>
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          {!empty && (
            <div className="suggest" role="group" aria-label="Example questions">
              {EXAMPLES.map(({ q }) => (
                <button key={q} type="button" className="chip" dir="auto" title={q} disabled={busy} onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
          )}
          <div className="composer-box">
            <textarea
              ref={box}
              id="question"
              name="question"
              aria-label="Your question"
              rows={1}
              dir="auto"
              value={input}
              placeholder="Ask about US airports"
              onChange={(e) => {
                spoken.current = false;
                setInput(clampChars(e.target.value));
              }}
              onKeyDown={(e) => {
                if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
                  e.preventDefault();
                  send(input);
                }
              }}
            />
            <div className="composer-actions">
              {mic.supported && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost icon-btn"
                    onClick={() => setHebrew(!hebrew)}
                    title="Speech language"
                    aria-label={`${hebrew ? "עב" : "EN"}, speech language: ${hebrew ? "Hebrew" : "English"}`}
                  >
                    {hebrew ? "עב" : "EN"}
                  </button>
                  {/* Hold to speak, with the pointer or with Space/Enter. Any way the hold can end (lift, leave, cancel, focus lost) stops listening. */}
                  <button
                    type="button"
                    className={`btn mic-btn${mic.listening ? " is-listening" : ""}`}
                    aria-label="Hold to speak"
                    title="Hold to speak"
                    onPointerDown={mic.start}
                    onPointerUp={mic.stop}
                    onPointerLeave={mic.stop}
                    onPointerCancel={mic.stop}
                    onBlur={mic.stop}
                    onKeyDown={(e) => {
                      if ((e.key === " " || e.key === "Enter") && !e.repeat) mic.start();
                    }}
                    onKeyUp={(e) => {
                      if (e.key === " " || e.key === "Enter") mic.stop();
                    }}
                  >
                    <MicIcon />
                    <span className="wide-only">{mic.listening ? "Listening..." : "Hold to speak"}</span>
                  </button>
                </>
              )}
              <button className="btn btn-primary ask-btn" disabled={busy}>
                <span className="wide-only">Ask</span>
                <SendIcon />
              </button>
            </div>
          </div>
          <div className="composer-meta">
            {voice.supported && (
              <label>
                <input
                  type="checkbox"
                  id="voice-mode"
                  name="voice-mode"
                  checked={voice.voiceMode}
                  onChange={(e) => voice.setVoiceMode(e.target.checked)}
                />{" "}
                <span>
                  Voice mode<span className="wide-only">: read the answer aloud after a spoken question</span>
                </span>
              </label>
            )}
            {voice.supported && voice.speaking && (
              <button type="button" className="btn btn-sm" onClick={voice.stop}>
                <StopIcon />
                Stop
              </button>
            )}
            {count >= COUNTER_FROM && (
              <span aria-live="polite" className={`counter${count >= MAX_MESSAGE_CHARS ? " at-limit" : ""}`}>
                {count} / {MAX_MESSAGE_CHARS}
              </span>
            )}
            <span className="hint" aria-hidden="true">
              Enter to send, Shift+Enter for a new line
            </span>
            {voice.supported && voice.note && (
              <span role="status" className="note-warn">
                {voice.note}
              </span>
            )}
            {mic.error && (
              <span role="alert" className="note-error">
                {mic.error}
              </span>
            )}
          </div>
        </form>
      </div>
    </main>
  );
}

function Welcome({ busy, onAsk, onAirport }: { busy: boolean; onAsk: (q: string) => void; onAirport: (row: RankedRow) => void }) {
  return (
    <section className="welcome card" aria-labelledby="welcome-title">
      <div className="welcome-head">
        <p className="eyebrow">US airport investment screening</p>
        <h2 id="welcome-title">Find the airports worth a closer look.</h2>
        <p className="welcome-lede">
          Ask in English or Hebrew. The agent ranks US airports for terminal-expansion potential and answers questions on congestion,
          long-haul share and unmet demand. Each answer comes with the ranking table, a map, its assumptions and its sources.
        </p>
      </div>
      <Overview onAsk={onAirport} />
      <h3 className="examples-title">Or start from a question</h3>
      <ul className="examples" aria-label="Example questions">
        {EXAMPLES.map(({ tag, q }) => (
          <li key={q}>
            <button type="button" className="example" disabled={busy} onClick={() => onAsk(q)}>
              <span className="example-tag">{tag}</span>
              <span dir="auto">{q}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="trust">
        <p className="trust-line">
          <ShieldIcon />
          <span>
            <strong>Every number comes from public FAA/BTS data; scores are deterministic.</strong> The model words the answer; it does not
            compute the figures.
          </span>
        </p>
        <p className="trust-line">
          <DatabaseIcon />
          <span>
            <strong>Sources:</strong> FAA enplanements and Terminal Area Forecast, BTS T-100 and on-time performance,{" "}
            <a href="https://ourairports.com/data/" target="_blank" rel="noreferrer">
              OurAirports
            </a>
            . {BASE[0]}
          </span>
        </p>
      </div>
    </section>
  );
}

/** Shown while the request is open: the time passed and the steps the server has reported so far (the answer itself comes in one piece, at the end). */
function Thinking({ lang, steps }: { lang: Answer["lang"]; steps: string[] }) {
  const t = labelsFor(lang);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <section className="card thinking" role="status" aria-label={t.analysing} dir={dirFor(lang)}>
      <div className="thinking-head">
        <span className="agent-mark">
          <PlaneIcon />
        </span>
        <span>
          {t.analysing}
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </span>
        <span className="meta-chip" aria-hidden="true" dir="ltr">
          {seconds} s
        </span>
      </div>
      {steps.length > 0 && (
        <ol className="thinking-steps">
          {steps.map((step, i) => (
            <li key={i} aria-current={i === steps.length - 1 ? "step" : undefined}>
              {step}
            </li>
          ))}
        </ol>
      )}
      <div className="skeleton skeleton-1" />
      <div className="skeleton skeleton-2" />
      <div className="skeleton skeleton-3" />
      <p className="thinking-note">{t.thinkingNote(REQUEST_TIMEOUT_MS / 1000)}</p>
    </section>
  );
}

interface ExchangeProps extends Item {
  id: string;
  canRead: boolean;
  reading: boolean;
  onToggleRead: (key: string, reply: string, lang: Answer["lang"]) => void;
  anchor?: React.Ref<HTMLElement>;
}

// The national rows for the locator map: every hub airport with its verdict, scored once from the overview file.
let nationalRows: { from: OverviewData; rows: RankedRow[] } | undefined;
function knownAirports(data: OverviewData | undefined): RankedRow[] {
  if (!data) return [];
  if (nationalRows?.from !== data) nationalRows = { from: data, rows: overviewRows(data) };
  return nationalRows.rows;
}

/** One question and its answer. Memoised with stable props, so typing in the question box does not parse and draw every earlier answer again. */
const Exchange = memo(function Exchange({ question, answer: a, id: key, canRead, reading, onToggleRead, anchor }: ExchangeProps) {
  const full = rankingOf(a);
  const rows = full?.rows ?? [];
  const t = labelsFor(a.lang);
  const local = assumptionsIn(a.lang);
  const dir = dirFor(a.lang);
  const tokens = a.usage.inputTokens + a.usage.outputTokens;
  // An answer without a ranking table (one airport's delays, long-haul share, unmet demand) still shows where its airports are.
  // The overview file is the landing page's: it is usually here already. If it is still on its way (or its load failed), wait for it
  // (nationalData shares the one request, or starts it again), and draw the map when it arrives.
  const needsMap = rows.length === 0 && a.toolResults.length > 0;
  const [overview, setOverview] = useState(nationalNow);
  useEffect(() => {
    if (!needsMap || overview) return;
    let live = true;
    nationalData()
      .then((d) => live && setOverview(d))
      .catch(() => {}); // no overview: the map is drawn from the coordinates in the answer, if it has any
    return () => {
      live = false;
    };
  }, [needsMap, overview]);
  const where = useMemo(
    () => (needsMap ? locatorOf(a.toolResults, knownAirports(overview)) : undefined),
    [a.toolResults, needsMap, overview],
  );
  return (
    <article className="exchange" ref={anchor}>
      {/* The question is the heading of its exchange: a screen reader can jump from question to question. */}
      <div className="q-row">
        <h2 className="bubble-q" dir="auto">
          {question}
        </h2>
      </div>
      <section className="card answer" aria-label={t.agent} dir={dir}>
        <div className="answer-head" dir={dir}>
          <span className="agent-mark">
            <PlaneIcon />
          </span>
          <span className="answer-who">{t.agent}</span>
          {canRead && (
            <button type="button" className="btn btn-sm" aria-pressed={reading} onClick={() => onToggleRead(key, a.reply, a.lang)}>
              {reading ? <StopIcon /> : <SpeakerIcon />}
              {reading ? t.stopReading : t.readAloud}
            </button>
          )}
        </div>
        <div className="md" dir={dir}>
          <Markdown text={a.reply} lang={a.lang} />
        </div>
        {rows.length > 0 && <Ranking rows={rows} full={full} lang={a.lang} />}
        {where && where.rows.length > 0 && (
          <div className="locator" dir={dir}>
            <h3 className="answer-label">{t.locatorTitle}</h3>
            <AirportMap
              rows={where.rows}
              selected={where.focus}
              t={t}
              title={t.locatorTitle}
              desc={t.locatorDesc(where.rows.map((r) => r.iata).join(", "))}
            />
          </div>
        )}
        {a.assumptions.length > 0 && (
          <div className="callout" dir={dir}>
            <h3>{t.assumptions}</h3>
            {local && a.assumptions.some((s) => !local.lines[s]) && <p className="callout-note">{local.note}</p>}
            <ul>
              {a.assumptions.map((s, i) => {
                const own = local?.lines[s];
                return (
                  <li key={`${i}-${s}`} dir={own ? dir : "ltr"} lang={own ? a.lang : "en"}>
                    {own ?? forReader(s)}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {a.sources.length > 0 && (
          <div className="sources-block" dir={dir}>
            <h3>{t.sources}</h3>
            <ul className="sources">
              {a.sources.map((s, i) => (
                <li key={`${i}-${s.url ?? s.source}`} dir="auto">
                  {s.url?.startsWith("https://") ? (
                    <a href={s.url} target="_blank" rel="noreferrer">
                      {s.source}
                    </a>
                  ) : (
                    s.source
                  )}
                  {s.dataThrough && (
                    <>
                      , {t.dataThrough} <bdi>{s.dataThrough}</bdi>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="cli" dir={dir}>
          <span>{t.terminal}</span>
          <CliChip line={cliLine(question)} parts={cliParts(question)} copy={t.copy} copied={t.copied} />
        </div>
        <details className="trace" dir={dir}>
          <summary>
            <span>{t.details}</span>
            <span className="meta-chip" dir="ltr">
              <b>{a.model}</b>
            </span>
            <span className="meta-chip" dir="ltr">
              {(a.latencyMs / 1000).toFixed(1)} s
            </span>
            <span className="meta-chip">
              {tokens.toLocaleString("en-US")} {t.tokens}
            </span>
            <span className="meta-chip">
              {a.steps} {t.steps}
            </span>
            {a.attempts.length > 1 && (
              <span className="badge badge-warn">
                {t.attempts}: {a.attempts.length}
              </span>
            )}
          </summary>
          <div className="trace-body">
            <div className="table-scroll">
              <table className="data-table" dir="ltr">
                <caption dir={dir}>{t.attempts}</caption>
                <tbody>
                  {a.attempts.map((at, i) => (
                    <tr key={i}>
                      <td>{at.model}</td>
                      <td>
                        <span className={`badge ${at.outcome === "ok" ? "badge-ok" : "badge-warn"}`}>{at.outcome}</span>
                      </td>
                      <td className="num">{at.ms.toLocaleString("en-US")} ms</td>
                      <td className="num">
                        {at.tokens.toLocaleString("en-US")} {t.tokens}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {a.toolResults.length > 0 && (
              <div>
                <h4 className="answer-label">{t.toolsCalled}</h4>
                <ul className="sources" dir="ltr">
                  {a.toolResults.map((tr, i) => (
                    <li key={i}>
                      <code>{tr.name}</code> <span className="mono">{JSON.stringify(tr.input)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h4 className="answer-label">{t.rawTrace}</h4>
              <pre dir="ltr" tabIndex={0}>
                {JSON.stringify(
                  {
                    finish: a.finish,
                    steps: a.steps,
                    usage: a.usage,
                    attempts: a.attempts,
                    tools: a.toolResults.map((t) => ({ name: t.name, input: t.input })),
                  },
                  null,
                  2,
                )}
              </pre>
            </div>
          </div>
        </details>
      </section>
    </article>
  );
});
