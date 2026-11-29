// The ask page: the map pane on one side, the conversation and the question box on the other. It holds the whole conversation in
// state, sends each question to /api/ask and gives every answer that names airports a view on the map. main.tsx keeps it mounted behind the other pages.
import { memo, type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
  type FailureKind,
  failureKind,
  isSendKey,
  readAnswer,
  requestError,
  STREAM_HEADERS,
  timeoutSignal,
} from "./ask";
import { type AirportAction, MapStage } from "./AirportMap";
import { answeredBy, DATA_MODE } from "./answeredBy";
import { CliChip } from "./CliChip";
import {
  AlertIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  DatabaseIcon,
  GaugeIcon,
  LockIcon,
  MicIcon,
  PinIcon,
  PlaneIcon,
  SendIcon,
  ShieldIcon,
  SpeakerIcon,
  StopIcon,
  WifiOffIcon,
} from "./icons";
import { assumptionsIn, dirFor, type Labels, labelsFor } from "./labels";
import { hover, opened, reranked } from "./links";
import { createLock } from "./lock";
import type { Box } from "./mapView";
import { Markdown } from "./markdown";
import { Overview } from "./Overview";
import { addToQuestion, askAbout, compareQuestion, nationalData, overviewRows } from "./national";
import { Ranking } from "./Ranking";
import { entryOf, historyOf, type MapEntry, NATIONAL_BOX, revealBy, stageRows } from "./stage";
import type { Answer, RankedRow, Turn } from "./types";
import { viewOf } from "./view";
import { useSpeechInput } from "./voice/useSpeechInput";
import { DataCoverage } from "./DataCoverage";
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
/** One finished exchange of the conversation: the question as it was sent, and the server's answer to it. */
type Item = { question: string; answer: Answer };
/** A failed request as the error card shows it: the words, and the kind that picks its title and icon. */
type Failure = { text: string; kind: FailureKind };

/** True when the reader asked the system for less motion: scrolling then jumps instead of gliding. */
const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const smooth = (): ScrollBehavior => (calm() ? "auto" : "smooth");
/** Shared empty lists, so an empty value is the same object on every render and never looks like a change. */
const NO_ROWS: RankedRow[] = [];
const NO_CODES: readonly string[] = [];
/** The response that is a page, not our JSON: the sign-in page of the access gate, most likely. */
const NOT_OURS = "The server sent a page instead of an answer. Your sign-in may have expired: reload the page and try again.";

/** `active` is false while another view (evals, admin) is on screen; this page stays mounted but hidden. */
export function App({ active }: { active: boolean }) {
  // A map of this function, top to bottom:
  // 1. State: the question box, the conversation (`items`), the request in progress, the last failure; the refs to the elements
  //    that are scrolled or focused; the voice hooks (`voice` reads aloud, `mic` listens); `history` is what the server gets.
  // 2. The map pane: the national overview rows, the view on show (`shownId`, `target`), the picked airport, and the callbacks
  //    that move the map (showView, showAnswer, pick, flyTo).
  // 3. The ask flow: send() posts the question, reads the streamed steps and the answer, and handles every failure.
  // 4. Effects around the conversation: the height of the box, the scroll place, bringing the newest exchange into view, giving the
  //    focus back to the box, and the hover link between table rows and map dots.
  // 5. Voice and the airport card: toggleRead for the Read aloud buttons; write() and airportAction() put a question in the box
  //    ("Ask about", "Add to my question", "Compare with").
  // 6. The language and direction of the page, taken from the open question or the last answer.
  // 7. Layout: the map pane (its toggle and MapStage), then the panel: the conversation (Welcome, the exchanges, the open question
  //    with its progress or its error), and the composer dock (example chips, the box, the voice buttons, the notes under the box).
  const [input, setInput] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>(); // the question being answered: shown as a bubble while the agent works
  const [progress, setProgress] = useState<string[]>([]); // what the agent has done so far for that question, one line per step
  const [error, setError] = useState<Failure>();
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
  const keyed = useRef(false); // Space/Enter is down on the mic button: the click it makes is not a second press
  const micAbort = mic.abort;
  useEffect(() => {
    if (!active) micAbort(); // another view is on screen: stop listening, nothing may land in a hidden box
  }, [active, micAbort]);
  const box = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLElement>(null); // the newest exchange, or the one in progress
  const errorCard = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null); // the conversation scrolls in its own panel; the map beside it stays
  // The server gets only the plain text of the last few turns, each cut to the cap the server enforces too, so follow-ups work and the body stays small.
  const history = clientHistory(
    items.flatMap((i): Turn[] => [
      { role: "user", content: i.question },
      { role: "assistant", content: i.answer.reply },
    ]),
  );

  // ---- The map pane: the national overview, and a view of it for every answer ----
  // The overview file is scored here, once: the map draws it, the landing lists it, and an answer about one airport finds its dot in it.
  const [national, setNational] = useState<RankedRow[]>();
  const [overviewError, setOverviewError] = useState("");
  useEffect(() => {
    let live = true;
    nationalData()
      .then((data) => live && setNational(overviewRows(data)))
      .catch((e: unknown) => live && setOverviewError(e instanceof Error ? e.message : "The national overview could not be loaded."));
    return () => {
      live = false;
    };
  }, []);
  const [shownId, setShownId] = useState<number>(); // the answer whose view is on the map; undefined is the national view
  const [target, setTarget] = useState<{ box: Box; frame: readonly string[]; n: number }>({ box: NATIONAL_BOX, frame: NO_CODES, n: 0 });
  const [pickedCode, setPickedCode] = useState<string>(); // the airport whose card is open on the map
  const [mapOpen, setMapOpen] = useState(true); // on a phone or a tablet the map is a band that folds away
  const [announce, setAnnounce] = useState(""); // said to a screen reader when an answer has arrived
  const entries = useMemo(
    () =>
      historyOf(
        items.map((it) => it.answer),
        national ?? NO_ROWS,
        labelsFor,
      ),
    [items, national],
  );
  const entry = entries.find((e) => e.id === shownId);
  const moved = useSyncExternalStore(reranked.subscribe, reranked.get); // rows whose weight sliders were moved
  const mapRows = useMemo(
    () => stageRows(national ?? NO_ROWS, entry ? (moved.get(entry.id) ?? entry.rows) : undefined),
    [national, entry, moved],
  );
  const picked = pickedCode ? mapRows.find((r) => r.iata === pickedCode) : undefined;
  const now = useRef({ entries, entry });
  now.current = { entries, entry };

  /** Put a view on the map: an answer's, or the national one. */
  const showView = useCallback((e: MapEntry | undefined) => {
    setShownId(e?.id);
    setPickedCode(undefined);
    setTarget((was) => ({ box: e?.box ?? NATIONAL_BOX, frame: e?.focus ?? NO_CODES, n: was.n + 1 }));
  }, []);
  /** A view was asked for by the place of its answer (a chip, an answer card), or the national view (`undefined`). A folded map pane opens. */
  const showAnswer = useCallback(
    (id: number | undefined) => {
      showView(id === undefined ? undefined : now.current.entries.find((e) => e.id === id));
      setMapOpen(true);
    },
    [showView],
  );
  /** A dot was clicked (or the card closed): its card opens, and the table of the answer on show opens its row. */
  const pick = useCallback((iata: string | undefined) => {
    setPickedCode((was) => (was === iata ? undefined : iata));
    const on = now.current.entry;
    if (iata && on?.rows.some((r) => r.iata === iata)) opened.set({ answer: on.id, iata, n: (opened.get()?.n ?? 0) + 1 });
  }, []);
  /** A row of a top list was clicked: the map flies to the airport and offers to ask about it. */
  const flyTo = useCallback((row: RankedRow) => {
    if (row.lat === undefined || row.lon === undefined) return;
    setPickedCode(row.iata);
    setMapOpen(true);
    setTarget((was) => ({ box: [row.lon!, row.lat!, row.lon!, row.lat!], frame: [row.iata], n: was.n + 1 }));
  }, []);

  /**
   * Ask one question. The lock lets only one request run at a time. The question shows as a bubble with the server's steps while
   * the answer is on its way; on success the exchange is added and the map goes to its view; on failure the error card is shown and
   * a typed question goes back into the box.
   */
  async function send(message: string) {
    if (!message.trim() || !lock.current.acquire()) return;
    mic.abort(); // a late result from the microphone must not refill the box; `spoken` is left as it is
    setBusy(true);
    setError(undefined);
    setFailed(undefined);
    setProgress([]);
    setPending(message);
    setAnnounce("");
    const typed = message === input; // from the box, not from an example card
    if (typed) setInput("");
    const limit = timeoutSignal(CLIENT_TIMEOUT_MS);
    let status = 0; // of the response, once there is one
    let kind: FailureKind | undefined;
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: STREAM_HEADERS,
        body: JSON.stringify({ message, history }),
        signal: limit.signal,
      });
      status = res.status;
      // Parse defensively: a proxy or the Access login page answers with HTML, not our JSON.
      const read = readAnswer<(Answer & { message?: string }) | null>(res, (line) => setProgress((lines) => addStep(lines, line)));
      const body = await read.catch((e: unknown) => {
        if (e instanceof SyntaxError) return null; // not our JSON
        throw e; // out of time, or the connection broke while the answer was on its way
      });
      if (!res.ok) throw new Error(askError(res.status, message, body?.message));
      if (!body || typeof body.reply !== "string") {
        kind = "auth";
        throw new Error(NOT_OURS);
      }
      setItems([...items, { question: message, answer: body }]);
      // The map goes to the airports of the answer. An answer that names none (a refusal) leaves the map where it is.
      const view = entryOf(body, items.length, national ?? NO_ROWS, labelsFor(body.lang));
      if (view) showView(view);
      const t = labelsFor(body.lang);
      setAnnounce(view ? t.answerReady(view.label) : t.answerReadyPlain);
      // Read aloud only while the ask page is on screen: nothing should start talking behind the evals or admin page.
      if (voiceNow.current.voiceMode && spoken.current && viewOf(location.hash) === "ask")
        voiceNow.current.speak(body.reply, body.lang, `answer-${items.length}`);
      spoken.current = false;
    } catch (e) {
      setError({ text: requestError(e), kind: kind ?? failureKind(e, status) });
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

  // A hidden page forgets how far its panel was scrolled: the place is kept here and put back when the page returns.
  const kept = useRef(0);
  useLayoutEffect(() => {
    if (active && scroller.current) scroller.current.scrollTop = kept.current;
  }, [active]);

  // Bring the question in progress, then its answer, to the top of the panel; an error card only as far as needed to be seen.
  // While another view is on screen nothing can be scrolled to; `seen` remembers what was last shown, so an answer or error
  // that arrived meanwhile is brought into view on return, and a return with nothing new leaves the place alone.
  const seen = useRef<{ pending?: string; count: number; error?: Failure }>({ count: 0 });
  useEffect(() => {
    if (!active) return;
    const was = seen.current;
    seen.current = { pending, count: items.length, error };
    if (was.pending === pending && was.count === items.length && was.error === error) return;
    if (error) errorCard.current?.scrollIntoView({ block: "nearest", behavior: smooth() });
    else if (pending !== undefined || items.length > 0) latest.current?.scrollIntoView({ block: "start", behavior: smooth() });
  }, [pending, items.length, error, active]);

  // When a request ends, the keyboard goes back to the question box - unless the reader has moved to something else on the page.
  // Not on touch screens: focus there opens the on-screen keyboard over the answer.
  const wasBusy = useRef(false);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!ended || !active || mic.listening || window.matchMedia?.("(pointer: coarse)").matches) return; // never pull focus off a listening microphone button
    const at = document.activeElement;
    if (!at || at === document.body || at.closest(".composer")) box.current?.focus({ preventScroll: true });
  }, [busy, active, mic.listening]);

  // The link between rows and dots. A row of the landing lists or of the answer on show carries data-iata: the pointer or the keyboard
  // on it marks its dot, and a hovered dot marks its row (and scrolls it into view, if its table is on screen). All of it is written
  // straight to the elements: nothing here sets state, so a hover never draws the conversation again.
  useEffect(() => {
    const panel = scroller.current;
    if (!panel) return;
    const LINKED = ".exchange.is-active [data-iata], .landing [data-iata]";
    const rowOf = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>(LINKED) : null);
    const on = (e: Event) => {
      const iata = rowOf(e)?.dataset.iata;
      if (iata) hover.set({ iata, from: "list" });
      else if (hover.get()?.from === "list") hover.set(undefined);
    };
    const off = () => hover.get()?.from === "list" && hover.set(undefined);
    let marked: Element[] = [];
    const show = () => {
      for (const el of marked) el.classList.remove("is-linked");
      const at = hover.get();
      const code = at && CSS.escape(at.iata);
      marked = code ? [...panel.querySelectorAll(`.exchange.is-active [data-iata="${code}"], .landing [data-iata="${code}"]`)] : [];
      for (const el of marked) el.classList.add("is-linked");
      const row = marked[0];
      if (at?.from !== "map" || !row) return;
      const by = revealBy(row.getBoundingClientRect(), panel.getBoundingClientRect());
      if (by) panel.scrollBy({ top: by, behavior: smooth() });
    };
    panel.addEventListener("mouseover", on);
    panel.addEventListener("mouseleave", off);
    panel.addEventListener("focusin", on);
    panel.addEventListener("focusout", off);
    const unsubscribe = hover.subscribe(show);
    return () => {
      panel.removeEventListener("mouseover", on);
      panel.removeEventListener("mouseleave", off);
      panel.removeEventListener("focusin", on);
      panel.removeEventListener("focusout", off);
      unsubscribe();
    };
  }, []);

  /** A Read aloud button: stops the answer if it is the one being read, otherwise reads it. Stable, so the memoised answer cards are not drawn again. */
  const toggleRead = useCallback((key: string, reply: string, lang: Answer["lang"]) => {
    const v = voiceNow.current;
    if (v.playing === key) v.stop();
    else v.speak(reply, lang, key);
  }, []);

  // The airport card on the map writes into the question box; the reader sends it (or edits it first). No model call on a click.
  // "Ask about" replaces the box, "Add to my question" appends the code, "Compare with" waits for a second airport on the map.
  const [compareFrom, setCompareFrom] = useState<string>();
  const write = (text: string) => {
    mic.abort(); // the box is being written from the map: a microphone still on must not overwrite it
    const next = clampChars(text);
    if (next !== input) {
      spoken.current = false;
      setInput(next);
    }
    box.current?.focus({ preventScroll: true }); // the box is docked at the bottom of the panel, always in view
  };
  const airportAction = (action: AirportAction, row: RankedRow) => {
    if (action === "ask") write(askAbout(row, lang));
    else if (action === "add") {
      const next = addToQuestion(input, row.iata);
      if (charCount(next) <= MAX_MESSAGE_CHARS)
        write(next); // never a cut code at the limit
      else box.current?.focus({ preventScroll: true });
    } else setCompareFrom((was) => (was === row.iata ? undefined : row.iata));
  };
  // The second airport of a compare: the question is written, the compare is done.
  useEffect(() => {
    if (!compareFrom) return;
    if (!picked) return setCompareFrom(undefined); // the card was closed: the compare is off
    if (picked.iata === compareFrom) return;
    setCompareFrom(undefined);
    write(compareQuestion(compareFrom, picked.iata, lang));
  }, [picked?.iata]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = charCount(input);
  const empty = items.length === 0 && pending === undefined && failed === undefined;
  const open = pending ?? failed; // the question without an answer yet: in progress, or failed
  const openLang = detectLang(open ?? ""); // the fixed words around it follow the question's language, as the answer will
  const tOpen = labelsFor(openLang);
  // The page reads in the direction of the conversation's last language: in Hebrew the map pane is on the right.
  const lang = open !== undefined ? openLang : (items.at(-1)?.answer.lang ?? "en");
  const t = labelsFor(lang);
  // The page chrome follows the conversation: the document language and direction (screen-reader voice, mirrored header) too.
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.lang = lang;
    root.dir = dirFor(lang);
    return () => {
      root.lang = "en";
      root.dir = "ltr";
    };
  }, [lang, active]);
  return (
    <main className="workspace" lang={lang} dir={dirFor(lang)} data-map={mapOpen ? "open" : "closed"} data-talk={empty ? undefined : ""}>
      <h1 className="sr-only">Airport Investment Agent</h1>
      <div className="map-pane">
        <button type="button" className="map-toggle" aria-expanded={mapOpen} aria-controls="map-stage" onClick={() => setMapOpen(!mapOpen)}>
          <PinIcon />
          <span className="map-toggle-view">
            <bdi>{picked?.iata ?? entry?.label ?? t.nationalView}</bdi>
          </span>
          <span className="map-toggle-act">{mapOpen ? t.hideMap : t.showMap}</span>
          <ChevronIcon />
        </button>
        <div id="map-stage" className="map-stage">
          <MapStage
            rows={mapRows}
            entries={entries}
            active={shownId}
            onView={showAnswer}
            home={target.box}
            go={target.n}
            frame={target.frame}
            picked={picked}
            onPick={pick}
            onAction={airportAction}
            comparing={compareFrom}
            t={t}
          />
        </div>
      </div>

      <section className="panel" aria-label={t.conversation}>
        <div
          className="panel-scroll"
          ref={scroller}
          onScroll={(e) => {
            if (active) kept.current = e.currentTarget.scrollTop;
          }}
          onFocus={(e) => {
            // Firefox leaves a control that the Tab key reaches where it is when part of it is already on screen: the rest of it, and
            // its focus ring, stay under the edge of the box. (A click never gets here: it would move the button from under the pointer.)
            const at = e.target;
            if (at.matches(":focus-visible") && at.clientHeight < e.currentTarget.clientHeight - 24)
              at.scrollIntoView({ block: "nearest" });
          }}
        >
          <div className="conversation">
            {empty && <Welcome busy={busy} rows={national} error={overviewError} onAsk={send} onPick={flyTo} />}
            {items.map((it, i) => (
              <Exchange
                key={i}
                n={i}
                question={it.question}
                answer={it.answer}
                canRead={voice.supported}
                reading={voice.playing === `answer-${i}`}
                onToggleRead={toggleRead}
                hasView={entries.some((e) => e.id === i)}
                shown={shownId === i}
                onShow={showAnswer}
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
                  error && (
                    <ErrorCard ref={errorCard} failure={error} t={tOpen} dir={dirFor(openLang)} busy={busy} onRetry={() => send(open)} />
                  )
                )}
              </article>
            )}
            <footer className="page-foot">
              {t.footNote} <a href="#/evals">{t.footLink}</a>
            </footer>
          </div>
        </div>
        <p className="sr-only" role="status" aria-live="polite">
          {announce}
        </p>

        <div className="composer-dock" ref={dock}>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            {!empty && (
              <div className="suggest" role="group" aria-label={t.examplesLabel}>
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
                aria-label={t.yourQuestion}
                rows={1}
                dir="auto"
                value={input}
                placeholder={t.placeholder}
                onChange={(e) => {
                  mic.abort(); // typing takes over: a microphone still on must not overwrite what is typed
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
                {/* The same switch as the "Voice mode" checkbox under the box, as a button: on a phone, once there is a conversation,
                    the line under the box is folded away and this stays (styles.css shows one of the two). */}
                {voice.supported && (
                  <button
                    type="button"
                    className="btn btn-ghost icon-btn voice-btn"
                    aria-pressed={voice.voiceMode}
                    aria-label={`${t.voiceMode}: ${t.voiceModeMore}`}
                    title={t.voiceMode}
                    onClick={() => voice.setVoiceMode(!voice.voiceMode)}
                  >
                    <SpeakerIcon />
                  </button>
                )}
                {mic.supported && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost icon-btn"
                      onClick={() => setHebrew(!hebrew)}
                      title={t.speechLang}
                      aria-label={`${hebrew ? "עב" : "EN"}, ${t.speechLang}: ${hebrew ? "עברית" : "English"}`}
                    >
                      {hebrew ? "עב" : "EN"}
                    </button>
                    {/* Click to start and click again to stop, or hold to talk and release (voice/press.ts), with the pointer or
                        with Space/Enter. The pointer is captured, so a hold survives the button changing width under it. A click with
                        no pointer or key behind it (a screen reader, detail 0) toggles too; the click a key press makes is skipped. */}
                    <button
                      type="button"
                      className={`btn mic-btn${mic.listening ? " is-listening" : ""}`}
                      aria-label={mic.listening ? t.stopListening : t.speak}
                      title={mic.listening ? t.stopListening : t.speak}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        mic.press.down();
                        try {
                          e.currentTarget.setPointerCapture(e.pointerId);
                        } catch {
                          /* a synthetic pointer: no capture, the press still counts */
                        }
                      }}
                      onPointerUp={mic.press.up}
                      onPointerCancel={mic.press.cancel}
                      onBlur={() => {
                        keyed.current = false; // a key whose keyup lands elsewhere must not leave the flag on
                        if (document.hasFocus()) mic.press.cancel(); // focus moved on in the page; a permission prompt or another window is no reason to stop
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== " " && e.key !== "Enter") return;
                        keyed.current = true;
                        e.preventDefault();
                        if (!e.repeat) mic.press.down();
                      }}
                      onKeyUp={(e) => {
                        if (e.key !== " " && e.key !== "Enter") return;
                        mic.press.up();
                        setTimeout(() => (keyed.current = false)); // after the click this key may still fire
                      }}
                      onClick={(e) => {
                        if (e.detail !== 0 || keyed.current) return;
                        mic.press.down();
                        mic.press.up();
                      }}
                    >
                      <MicIcon />
                      <span className="wide-only">{mic.listening ? t.listening : t.speak}</span>
                    </button>
                  </>
                )}
                <button className="btn btn-primary ask-btn" disabled={busy}>
                  <span className="wide-only">{t.askBtn}</span>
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
                    {t.voiceMode}
                    <span className="wide-only">: {t.voiceModeMore}</span>
                  </span>
                </label>
              )}
              {voice.supported && voice.speaking && (
                <button type="button" className="btn btn-sm" onClick={voice.stop}>
                  <StopIcon />
                  {t.stop}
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
      </section>
    </main>
  );
}

/** The icon of each kind of failure, and the label that is its title. "other" has no title of its own. */
const FAILURES: Record<
  FailureKind,
  { icon: () => React.ReactNode; title?: keyof Pick<Labels, "errRate" | "errAuth" | "errNetwork" | "errTimeout"> }
> = {
  rate: { icon: GaugeIcon, title: "errRate" },
  auth: { icon: LockIcon, title: "errAuth" },
  network: { icon: WifiOffIcon, title: "errNetwork" },
  timeout: { icon: ClockIcon, title: "errTimeout" },
  other: { icon: AlertIcon },
};

/** A request that failed: what went wrong (by kind, with its own icon and title), the server's or the page's own words, and the way on. */
function ErrorCard({
  ref,
  failure,
  t,
  dir,
  busy,
  onRetry,
}: {
  ref: React.Ref<HTMLDivElement>;
  failure: Failure;
  t: Labels;
  dir: "rtl" | "ltr";
  busy: boolean;
  onRetry: () => void;
}) {
  const { icon: Icon, title } = FAILURES[failure.kind];
  return (
    <div ref={ref} role="alert" className={`state-card state-${failure.kind}`} dir={dir}>
      <span className="state-icon">
        <Icon />
      </span>
      <div className="state-body">
        <p className="state-title">{title ? t[title] : t.errorTitle}</p>
        <p className="state-text" dir="auto">
          {failure.text}
        </p>
        <div className="state-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onRetry}>
            {t.tryAgain}
          </button>
          {failure.kind === "auth" && (
            <button type="button" className="btn" onClick={() => location.reload()}>
              {t.reload}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The landing content, shown until the first question: the hero text, the national overview, the example questions and the notes on the data. */
function Welcome({
  busy,
  rows,
  error,
  onAsk,
  onPick,
}: {
  busy: boolean;
  rows: RankedRow[] | undefined;
  error: string;
  onAsk: (q: string) => void;
  onPick: (row: RankedRow) => void;
}) {
  return (
    <section className="landing" aria-labelledby="welcome-title">
      <div className="hero">
        <p className="eyebrow">US airport investment screening</p>
        <h2 id="welcome-title">Find the airports worth a closer look.</h2>
        <p className="hero-lede">
          Ask in English or Hebrew. The agent ranks US airports for terminal-expansion potential and answers on congestion, long-haul share
          and unmet demand. Every answer lands on the map, with its table, assumptions and sources.
        </p>
      </div>
      <DataCoverage />
      <Overview rows={rows} error={error} onPick={onPick} />
      <div className="examples-block">
        <h3 className="block-title">Start from a question</h3>
        <ul className="examples" aria-label="Example questions">
          {EXAMPLES.map(({ tag, q }) => (
            <li key={q}>
              <button type="button" className="example" disabled={busy} onClick={() => onAsk(q)}>
                <span className="example-tag">{tag}</span>
                <span className="example-q" dir="auto">
                  {q}
                </span>
                <span className="example-go" aria-hidden="true">
                  <SendIcon />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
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
    <section className="card thinking" role="status" aria-live="polite" aria-label={t.analysing} dir={dirFor(lang)}>
      <div className="thinking-head">
        <span className="agent-mark is-working">
          <PlaneIcon />
        </span>
        <span className="thinking-title">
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
          {steps.map((step, i) => {
            const current = i === steps.length - 1;
            return (
              <li key={step} className={current ? "is-current" : "is-done"} aria-current={current ? "step" : undefined}>
                <span className="step-mark" aria-hidden="true">
                  {current ? <i className="spinner" /> : <CheckIcon />}
                </span>
                <span className="step-text">{step}</span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="skeleton skeleton-1" />
      <div className="skeleton skeleton-2" />
      <div className="skeleton skeleton-3" />
      <p className="thinking-note">{t.thinkingNote(REQUEST_TIMEOUT_MS / 1000)}</p>
    </section>
  );
}

/** What one exchange needs besides its question and answer: its read-aloud state, and whether its view is the one on the map. */
interface ExchangeProps extends Item {
  /** The place of the exchange in the conversation. */
  n: number;
  canRead: boolean;
  reading: boolean;
  onToggleRead: (key: string, reply: string, lang: Answer["lang"]) => void;
  /** The answer has a view on the map, and that view is the one on show. */
  hasView: boolean;
  shown: boolean;
  onShow: (n: number) => void;
  anchor?: React.Ref<HTMLElement>;
}

/** A part of an answer that opens on demand: its name, how much is inside, and a chevron that turns. */
function Disclosure({
  title,
  count,
  dir,
  extra,
  name,
  children,
}: {
  title: string;
  count?: number;
  dir: string;
  extra?: React.ReactNode;
  name?: string;
  children: React.ReactNode;
}) {
  return (
    <details className={name ? `disc ${name}` : "disc"} dir={dir}>
      <summary>
        <ChevronIcon />
        <span className="disc-title">{title}</span>
        {count !== undefined && <span className="disc-count">{count}</span>}
        {extra}
      </summary>
      <div className="disc-body">{children}</div>
    </details>
  );
}

/** One question and its answer. Memoised with stable props, so typing in the question box does not parse and draw every earlier answer again. */
const Exchange = memo(function Exchange({
  question,
  answer: a,
  n,
  canRead,
  reading,
  onToggleRead,
  hasView,
  shown,
  onShow,
  anchor,
}: ExchangeProps) {
  const full = rankingOf(a);
  const rows = full?.rows ?? [];
  const t = labelsFor(a.lang);
  const local = assumptionsIn(a.lang);
  const dir = dirFor(a.lang);
  const key = `answer-${n}`;
  const tokens = a.usage.inputTokens + a.usage.outputTokens;
  const by = answeredBy(a.model, a.attempts);
  // A click on the card itself (not on a control inside it, and not while selecting text) puts its view on the map.
  const onCard = (e: MouseEvent) => {
    if (!hasView || shown || !window.getSelection()?.isCollapsed) return;
    if ((e.target as Element).closest("button, a, input, summary, label, table, pre, code")) return;
    onShow(n);
  };
  return (
    <article className={shown ? "exchange is-active" : "exchange"} ref={anchor}>
      {/* The question is the heading of its exchange: a screen reader can jump from question to question. */}
      <div className="q-row">
        <h2 className="bubble-q" dir="auto">
          {question}
        </h2>
      </div>
      <section className={hasView && !shown ? "card answer is-clickable" : "card answer"} aria-label={t.agent} dir={dir} onClick={onCard}>
        <div className="answer-head" dir={dir}>
          <span className="agent-mark">
            <PlaneIcon />
          </span>
          <span className="answer-who">{t.agent}</span>
          <span className="meta-chip answer-model" dir="ltr" title={t.answeredBy}>
            <span className="sr-only">{t.answeredBy}: </span>
            {by.name ? <b>{by.name}</b> : t.dataOnly}
            {by.backup && <span className="badge badge-warn">{t.backup}</span>}
          </span>
          <span className="answer-tools">
            {hasView && (
              <button type="button" className="btn btn-sm show-btn" aria-pressed={shown} onClick={() => onShow(n)}>
                <PinIcon />
                {shown ? t.onMap : t.showOnMap}
              </button>
            )}
            {canRead && (
              <button type="button" className="btn btn-sm" aria-pressed={reading} onClick={() => onToggleRead(key, a.reply, a.lang)}>
                {reading ? <StopIcon /> : <SpeakerIcon />}
                {reading ? t.stopReading : t.readAloud}
              </button>
            )}
          </span>
        </div>
        {a.model === DATA_MODE && (
          <div className="notice" role="note" dir={dir}>
            <DatabaseIcon />
            <div>
              <p className="notice-title">{t.dataModeTitle}</p>
              <p>{t.dataModeNote}</p>
            </div>
          </div>
        )}
        <div className="md" dir={dir}>
          <Markdown text={a.reply} lang={a.lang} />
        </div>
        {rows.length > 0 && <Ranking rows={rows} full={full} lang={a.lang} answer={n} />}
        <div className="discs">
          {a.assumptions.length > 0 && (
            <Disclosure title={t.assumptions} count={a.assumptions.length} dir={dir}>
              {local && a.assumptions.some((s) => !local.lines[s]) && <p className="callout-note">{local.note}</p>}
              <ul className="notes">
                {a.assumptions.map((s, i) => {
                  const own = local?.lines[s];
                  return (
                    <li key={`${i}-${s}`} dir={own ? dir : "ltr"} lang={own ? a.lang : "en"}>
                      {own ?? forReader(s)}
                    </li>
                  );
                })}
              </ul>
            </Disclosure>
          )}
          {a.sources.length > 0 && (
            <Disclosure title={t.sources} count={a.sources.length} dir={dir}>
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
            </Disclosure>
          )}
          <Disclosure
            title={t.details}
            name="trace"
            dir={dir}
            extra={
              <span className="disc-meta">
                <span className="meta-chip" dir="ltr">
                  <b>{by.name ?? t.dataOnly}</b>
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
              </span>
            }
          >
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
                        <code>{tr.name}</code> <span className="mono tool-input">{JSON.stringify(tr.input)}</span>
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
          </Disclosure>
        </div>
        <div className="cli" dir={dir}>
          <span>{t.terminal}</span>
          <CliChip line={cliLine(question)} parts={cliParts(question)} copy={t.copy} copied={t.copied} />
        </div>
      </section>
    </article>
  );
});
