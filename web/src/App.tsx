import { useRef, useState } from "react";
import { askError, charCount, clampChars, clientHistory, cliLine, COUNTER_FROM } from "./ask";
import { dirFor, labelsFor } from "./labels";
import { createLock } from "./lock";
import { MAX_MESSAGE_CHARS } from "../../src/limits";
import { Ranking } from "./Ranking";
import type { Answer, Turn } from "./types";
import { useSpeechInput } from "./voice/useSpeechInput";
import { useSpeechOutput } from "./voice/useSpeechOutput";

// The four questions of the assignment, a Hebrew one and a what-if. One click each.
const EXAMPLES = [
  "Which airports in New England are strong candidates for terminal expansion?",
  "Compare LA and Santa Ana airport congestion levels.",
  "What is the percentage of long haul flights out of Anchorage airport?",
  "What is the unmet flight demand in SFO airport and why?",
  "תן לי איש קשר בשדה התעופה של לונדון",
  "What if growth weighs 40%?",
];

// The last score_airports result of the turn: the table is drawn from it.
const rankingOf = (a: Answer) => a.toolResults.findLast((t) => t.name === "score_airports")?.result.full;
type Item = { question: string; answer: Answer };

export function App() {
  const [input, setInput] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hebrew, setHebrew] = useState(true);
  const lock = useRef(createLock()); // set in the same tick as the click; `busy` is only new on the next render
  const voice = useSpeechOutput();
  const spoken = useRef(false); // the question in the box came from the microphone
  const mic = useSpeechInput(hebrew ? "he-IL" : "en-US", (t) => { spoken.current = true; setInput(clampChars(t)); });
  // The server gets only the plain text of the last few turns, each cut to the cap the server enforces too, so follow-ups work and the body stays small.
  const history = clientHistory(items.flatMap((i): Turn[] => [{ role: "user", content: i.question }, { role: "assistant", content: i.answer.reply }]));

  async function send(message: string) {
    if (!message.trim() || !lock.current.acquire()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, history }) });
      // Parse defensively: a proxy or the Access login page answers with HTML, not our JSON.
      const body: Answer & { message?: string } = await res.json().catch(() => null);
      if (!res.ok) throw new Error(askError(res.status, message, body?.message));
      if (!body || typeof body.reply !== "string") throw new Error("Unexpected answer from the server. Reload the page and try again.");
      setItems([...items, { question: message, answer: body }]);
      setInput("");
      if (voice.voiceMode && spoken.current) voice.speak(body.reply, body.lang, `answer-${items.length}`);
      spoken.current = false;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
      lock.current.release();
    }
  }

  return (
    <main style={{ maxWidth: 900, margin: "0 auto", padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h1>Airport Investment Agent</h1>
      <p style={{ fontSize: 13, color: "#555" }}>Public data only. Voice audio goes to Chrome's speech service.</p>
      <div>
        {EXAMPLES.map((q) => (
          <button key={q} disabled={busy} onClick={() => send(q)} style={{ margin: "0 8px 8px 0" }}>{q}</button>
        ))}
      </div>

      {voice.supported && (
        <p style={{ fontSize: 13 }}>
          <label><input type="checkbox" id="voice-mode" name="voice-mode" checked={voice.voiceMode} onChange={(e) => voice.setVoiceMode(e.target.checked)} /> Voice mode: read the answer aloud after a spoken question</label>
          {voice.speaking && <button onClick={voice.stop} style={{ marginLeft: 8 }}>Stop</button>}
          {voice.note && <span role="status" style={{ display: "block", color: "#8a5a00" }}>{voice.note}</span>}
        </p>
      )}
      {items.map((it, i) => <Exchange key={i} id={`answer-${i}`} {...it} voice={voice.supported ? voice : undefined} />)}
      {busy && <p>Thinking...</p>}
      {error && <p role="alert" style={{ color: "crimson" }}>{error}</p>}

      <form onSubmit={(e) => { e.preventDefault(); send(input); }} style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <input id="question" name="question" aria-label="Your question" value={input} dir="auto" onChange={(e) => { spoken.current = false; setInput(clampChars(e.target.value)); }} placeholder="Ask about US airports" style={{ flex: 1 }} />
        {mic.supported && (
          <>
            <button type="button" onClick={() => setHebrew(!hebrew)} title="Speech language">{hebrew ? "עב" : "EN"}</button>
            <button type="button" onPointerDown={mic.start} onPointerUp={mic.stop} onPointerLeave={mic.stop} aria-label="Hold to speak">{mic.listening ? "Listening..." : "Hold to speak"}</button>
          </>
        )}
        <button disabled={busy}>Ask</button>
      </form>
      {charCount(input) >= COUNTER_FROM && <p aria-live="polite" style={{ fontSize: 12, margin: "4px 0", color: charCount(input) >= MAX_MESSAGE_CHARS ? "crimson" : "#555" }}>{charCount(input)} / {MAX_MESSAGE_CHARS}</p>}
      {mic.error && <p role="alert" style={{ color: "crimson" }}>{mic.error}</p>}
      <footer style={{ marginTop: 32, fontSize: 12, color: "#555" }}>Access is restricted. Questions are logged (see the design doc, section 7).</footer>
    </main>
  );
}

function Exchange({ question, answer: a, voice, id: key }: Item & { id: string; voice?: ReturnType<typeof useSpeechOutput> }) {
  const full = rankingOf(a);
  const rows = full?.rows ?? [];
  const t = labelsFor(a.lang);
  const dir = dirFor(a.lang);
  const reading = voice?.playing === key;
  return (
    <section style={{ borderTop: "1px solid #ddd", marginTop: 16, paddingTop: 8 }}>
      <p dir="auto" style={{ fontWeight: 600, whiteSpace: "pre-wrap" }}>{question}</p>
      <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>{a.reply}</p>
      {voice && <button dir={dir} aria-pressed={reading} onClick={() => (reading ? voice.stop() : voice.speak(a.reply, a.lang, key))}>{reading ? t.stopReading : t.readAloud}</button>}
      {rows.length > 0 && <Ranking rows={rows} full={full} />}
      {a.assumptions.length > 0 && (
        <div>
          <h3 dir={dir}>{t.assumptions}</h3>
          <ul>{a.assumptions.map((s) => <li key={s} dir="auto">{s}</li>)}</ul>
        </div>
      )}
      <p dir={dir} style={{ fontSize: 13 }}>{t.terminal} <code dir="ltr">{cliLine(question)}</code></p>
      <details>
        <summary dir={dir}>{t.details}</summary>
        <h4 dir={dir}>{t.sources}</h4>
        <ul className="sources">
          {a.sources.map((s) => (
            <li key={s.url ?? s.source} dir="auto">
              {s.source}{s.url?.startsWith("https://") && <> - <a href={s.url} dir="ltr" target="_blank" rel="noreferrer">{s.url}</a></>}
              {s.dataThrough && <>, {t.dataThrough} {s.dataThrough}</>}
            </li>
          ))}
        </ul>
        <h4 dir={dir}>{t.model}: {a.model} ({a.latencyMs} ms)</h4>
        <table dir="ltr" style={{ fontSize: 13 }}>
          <tbody>
            {a.attempts.map((at, i) => <tr key={i}><td>{at.model}</td><td>{at.outcome}</td><td>{at.ms} ms</td><td>{at.tokens} {t.tokens}</td></tr>)}
          </tbody>
        </table>
        <pre dir="ltr" style={{ overflowX: "auto", fontSize: 12 }}>
          {JSON.stringify({ finish: a.finish, steps: a.steps, usage: a.usage, attempts: a.attempts, tools: a.toolResults.map((t) => ({ name: t.name, input: t.input })) }, null, 2)}
        </pre>
      </details>
    </section>
  );
}
