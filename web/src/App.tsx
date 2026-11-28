import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BASE } from "../../src/core/tools/baseNotes";
import { MAX_MESSAGE_CHARS, REQUEST_TIMEOUT_MS } from "../../src/limits";
import { askError, charCount, clampChars, clientHistory, cliLine, COUNTER_FROM } from "./ask";
import { CliChip } from "./CliChip";
import { AlertIcon, DatabaseIcon, MicIcon, PlaneIcon, SendIcon, ShieldIcon, SpeakerIcon, StopIcon } from "./icons";
import { dirFor, labelsFor } from "./labels";
import { createLock } from "./lock";
import { Markdown } from "./markdown";
import { Ranking } from "./Ranking";
import type { Answer, Turn } from "./types";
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

const scrollTo = (el: Element | null) => el?.scrollIntoView({ block: "start", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

export function App() {
  const [input, setInput] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>(); // the question being answered: shown as a bubble while the agent works
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<string>(); // the question of the last failed request, for "Try again"
  const [hebrew, setHebrew] = useState(true);
  const lock = useRef(createLock()); // set in the same tick as the click; `busy` is only new on the next render
  const voice = useSpeechOutput();
  const spoken = useRef(false); // the question in the box came from the microphone
  const mic = useSpeechInput(hebrew ? "he-IL" : "en-US", (t) => { spoken.current = true; setInput(clampChars(t)); });
  const box = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLElement>(null); // the newest exchange, or the one in progress
  // The server gets only the plain text of the last few turns, each cut to the cap the server enforces too, so follow-ups work and the body stays small.
  const history = clientHistory(items.flatMap((i): Turn[] => [{ role: "user", content: i.question }, { role: "assistant", content: i.answer.reply }]));

  async function send(message: string) {
    if (!message.trim() || !lock.current.acquire()) return;
    setBusy(true);
    setError("");
    setFailed(undefined);
    setPending(message);
    const typed = message === input; // from the box, not from an example card
    if (typed) setInput("");
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, history }) });
      // Parse defensively: a proxy or the Access login page answers with HTML, not our JSON.
      const body: Answer & { message?: string } = await res.json().catch(() => null);
      if (!res.ok) throw new Error(askError(res.status, message, body?.message));
      if (!body || typeof body.reply !== "string") throw new Error("Unexpected answer from the server. Reload the page and try again.");
      setItems([...items, { question: message, answer: body }]);
      if (voice.voiceMode && spoken.current) voice.speak(body.reply, body.lang, `answer-${items.length}`);
      spoken.current = false;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setFailed(message);
      if (typed) setInput((now) => now || message); // the question goes back into the box, unless something new was typed meanwhile
    } finally {
      setPending(undefined);
      setBusy(false);
      lock.current.release();
    }
  }

  // The box grows with the text, up to the max-height in the stylesheet. While the page is hidden (another tab of the app) there is nothing to measure.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight + 2}px`;
  }, [input]);

  // Bring the question in progress, then its answer, to the top of the screen.
  useEffect(() => { if (pending !== undefined || items.length > 0) scrollTo(latest.current); }, [pending, items.length]);

  const count = charCount(input);
  const empty = items.length === 0 && pending === undefined;
  return (
    <main className="page ask">
      <h1 className="sr-only">Airport Investment Agent</h1>
      <div className="conversation">
        {empty && <Welcome busy={busy} onAsk={send} />}
        {items.map((it, i) => <Exchange key={i} id={`answer-${i}`} {...it} voice={voice.supported ? voice : undefined} anchor={pending === undefined && i === items.length - 1 ? latest : undefined} />)}
        {pending !== undefined && (
          <article className="exchange" ref={latest}>
            <div className="q-row"><h2 className="bubble-q" dir="auto">{pending}</h2></div>
            <Thinking />
          </article>
        )}
        {error && (
          <div role="alert" className="callout callout-error error-card">
            <AlertIcon />
            <div>
              <p className="error-title">The question could not be answered</p>
              <p>{error}</p>
              {failed !== undefined && <button type="button" className="btn" disabled={busy} onClick={() => send(failed)}>Try again</button>}
            </div>
          </div>
        )}
        <footer className="page-foot">Public data only. Access is restricted and questions are logged (see the design doc, section 7). Voice audio goes to Chrome's speech service.</footer>
      </div>

      <div className="composer-dock">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          {!empty && (
            <div className="suggest" role="group" aria-label="Example questions">
              {EXAMPLES.map(({ q }) => <button key={q} type="button" className="chip" dir="auto" title={q} disabled={busy} onClick={() => send(q)}>{q}</button>)}
            </div>
          )}
          <div className="composer-box">
            <textarea
              ref={box} id="question" name="question" aria-label="Your question" rows={1} dir="auto" value={input} placeholder="Ask about US airports"
              onChange={(e) => { spoken.current = false; setInput(clampChars(e.target.value)); }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); } }}
            />
            <div className="composer-actions">
              {mic.supported && (
                <>
                  <button type="button" className="btn btn-ghost icon-btn" onClick={() => setHebrew(!hebrew)} title="Speech language" aria-label={`${hebrew ? "עב" : "EN"}, speech language: ${hebrew ? "Hebrew" : "English"}`}>{hebrew ? "עב" : "EN"}</button>
                  <button
                    type="button" className={`btn mic-btn${mic.listening ? " is-listening" : ""}`} aria-label="Hold to speak" title="Hold to speak" aria-pressed={mic.listening}
                    onPointerDown={mic.start} onPointerUp={mic.stop} onPointerLeave={mic.stop}
                    onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) mic.start(); }} onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") mic.stop(); }}
                  >
                    <MicIcon /><span className="wide-only">{mic.listening ? "Listening..." : "Hold to speak"}</span>
                  </button>
                </>
              )}
              <button className="btn btn-primary ask-btn" disabled={busy}><span className="wide-only">Ask</span><SendIcon /></button>
            </div>
          </div>
          <div className="composer-meta">
            {voice.supported && (
              <label><input type="checkbox" id="voice-mode" name="voice-mode" checked={voice.voiceMode} onChange={(e) => voice.setVoiceMode(e.target.checked)} /> <span>Voice mode<span className="wide-only">: read the answer aloud after a spoken question</span></span></label>
            )}
            {voice.supported && voice.speaking && <button type="button" className="btn btn-sm" onClick={voice.stop}><StopIcon />Stop</button>}
            {count >= COUNTER_FROM && <span aria-live="polite" className={`counter${count >= MAX_MESSAGE_CHARS ? " at-limit" : ""}`}>{count} / {MAX_MESSAGE_CHARS}</span>}
            <span className="hint" aria-hidden="true">Enter to send, Shift+Enter for a new line</span>
            {voice.supported && voice.note && <span role="status" className="note-warn">{voice.note}</span>}
            {mic.error && <span role="alert" className="note-error">{mic.error}</span>}
          </div>
        </form>
      </div>
    </main>
  );
}

function Welcome({ busy, onAsk }: { busy: boolean; onAsk: (q: string) => void }) {
  return (
    <section className="welcome card" aria-labelledby="welcome-title">
      <p className="eyebrow">US airport investment screening</p>
      <h2 id="welcome-title">Find the airports worth a closer look.</h2>
      <p className="welcome-lede">
        Ask in English or Hebrew. The agent ranks US airports for terminal-expansion potential and answers questions on congestion, long-haul share and unmet demand.
        Each answer comes with the ranking table, a map, its assumptions and its sources.
      </p>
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
        <p className="trust-line"><ShieldIcon /><span><strong>Every number comes from public FAA/BTS data; scores are deterministic.</strong> The model words the answer; it does not compute the figures.</span></p>
        <p className="trust-line"><DatabaseIcon /><span><strong>Sources:</strong> FAA enplanements and Terminal Area Forecast, BTS T-100 and on-time performance, OurAirports. {BASE[0]}</span></p>
      </div>
    </section>
  );
}

/** Shown while the request is open. The API answers in one piece (no event stream), so there are no step names to show: only the time passed. */
function Thinking() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <section className="card thinking" role="status" aria-label="Analysing data">
      <div className="thinking-head">
        <span className="agent-mark"><PlaneIcon /></span>
        <span>Analysing data<span className="dots" aria-hidden="true"><i /><i /><i /></span></span>
        <span className="meta-chip" aria-hidden="true">{seconds} s</span>
      </div>
      <div className="skeleton skeleton-1" /><div className="skeleton skeleton-2" /><div className="skeleton skeleton-3" />
      <p className="thinking-note">The agent queries the airport data, then writes the answer. The time limit is {REQUEST_TIMEOUT_MS / 1000} seconds.</p>
    </section>
  );
}

function Exchange({ question, answer: a, voice, id: key, anchor }: Item & { id: string; voice?: ReturnType<typeof useSpeechOutput>; anchor?: React.Ref<HTMLElement> }) {
  const full = rankingOf(a);
  const rows = full?.rows ?? [];
  const t = labelsFor(a.lang);
  const dir = dirFor(a.lang);
  const reading = voice?.playing === key;
  const tokens = a.usage.inputTokens + a.usage.outputTokens;
  return (
    <article className="exchange" ref={anchor}>
      {/* The question is the heading of its exchange: a screen reader can jump from question to question. */}
      <div className="q-row"><h2 className="bubble-q" dir="auto">{question}</h2></div>
      <section className="card answer" aria-label={t.agent} dir={dir}>
        <div className="answer-head" dir={dir}>
          <span className="agent-mark"><PlaneIcon /></span>
          <span className="answer-who">{t.agent}</span>
          {voice && (
            <button type="button" className="btn btn-sm" aria-pressed={reading} onClick={() => (reading ? voice.stop() : voice.speak(a.reply, a.lang, key))}>
              {reading ? <StopIcon /> : <SpeakerIcon />}{reading ? t.stopReading : t.readAloud}
            </button>
          )}
        </div>
        <div className="md" dir={dir}><Markdown text={a.reply} lang={a.lang} /></div>
        {rows.length > 0 && <Ranking rows={rows} full={full} />}
        {a.assumptions.length > 0 && (
          <div className="callout" dir={dir}>
            <h3>{t.assumptions}</h3>
            <ul dir="auto">{a.assumptions.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
        )}
        {a.sources.length > 0 && (
          <div className="sources-block" dir={dir}>
            <h3>{t.sources}</h3>
            <ul className="sources">
              {a.sources.map((s) => (
                <li key={s.url ?? s.source} dir="auto">
                  {s.url?.startsWith("https://") ? <a href={s.url} target="_blank" rel="noreferrer">{s.source}</a> : s.source}
                  {s.dataThrough && <>, {t.dataThrough} {s.dataThrough}</>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="cli" dir={dir}>
          <span>{t.terminal}</span>
          <CliChip line={cliLine(question)} copy={t.copy} copied={t.copied} />
        </div>
        <details className="trace" dir={dir}>
          <summary>
            <span>{t.details}</span>
            <span className="meta-chip" dir="ltr"><b>{a.model}</b></span>
            <span className="meta-chip" dir="ltr">{(a.latencyMs / 1000).toFixed(1)} s</span>
            <span className="meta-chip">{tokens.toLocaleString("en-US")} {t.tokens}</span>
            <span className="meta-chip">{a.steps} {t.steps}</span>
            {a.attempts.length > 1 && <span className="badge badge-warn">{t.attempts}: {a.attempts.length}</span>}
          </summary>
          <div className="trace-body">
            <div className="table-scroll">
              <table className="data-table" dir="ltr">
                <caption dir={dir}>{t.attempts}</caption>
                <tbody>
                  {a.attempts.map((at, i) => <tr key={i}><td>{at.model}</td><td><span className={`badge ${at.outcome === "ok" ? "badge-ok" : "badge-warn"}`}>{at.outcome}</span></td><td className="num">{at.ms.toLocaleString("en-US")} ms</td><td className="num">{at.tokens.toLocaleString("en-US")} {t.tokens}</td></tr>)}
                </tbody>
              </table>
            </div>
            {a.toolResults.length > 0 && (
              <div>
                <h4 className="answer-label">{t.toolsCalled}</h4>
                <ul className="sources" dir="ltr">
                  {a.toolResults.map((tr, i) => <li key={i}><code>{tr.name}</code> <span className="mono">{JSON.stringify(tr.input)}</span></li>)}
                </ul>
              </div>
            )}
            <div>
              <h4 className="answer-label">{t.rawTrace}</h4>
              <pre dir="ltr" tabIndex={0}>
                {JSON.stringify({ finish: a.finish, steps: a.steps, usage: a.usage, attempts: a.attempts, tools: a.toolResults.map((t) => ({ name: t.name, input: t.input })) }, null, 2)}
              </pre>
            </div>
          </div>
        </details>
      </section>
    </article>
  );
}
