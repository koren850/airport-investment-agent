import { useRef, useState } from "react";
import { clientHistory, cliLine } from "./ask";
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
  const voice = useSpeechOutput();
  const spoken = useRef(false); // the question in the box came from the microphone
  const mic = useSpeechInput(hebrew ? "he-IL" : "en-US", (t) => { spoken.current = true; setInput(t); });
  // The server gets only the plain text of the last few turns, each cut to the cap the server enforces too, so follow-ups work and the body stays small.
  const history = clientHistory(items.flatMap((i): Turn[] => [{ role: "user", content: i.question }, { role: "assistant", content: i.answer.reply }]));

  async function send(message: string) {
    if (!message.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, history }) });
      // Parse defensively: a proxy or the Access login page answers with HTML, not our JSON.
      const body: Answer & { message?: string } = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message ?? `Request failed (${res.status})`);
      if (!body || typeof body.reply !== "string") throw new Error("Unexpected answer from the server. Reload the page and try again.");
      setItems([...items, { question: message, answer: body }]);
      setInput("");
      if (voice.voiceMode && spoken.current) voice.speak(body.reply, body.lang);
      spoken.current = false;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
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
          <label><input type="checkbox" checked={voice.voiceMode} onChange={(e) => voice.setVoiceMode(e.target.checked)} /> Voice mode: read the answer aloud after a spoken question</label>
          {voice.speaking && <button onClick={voice.stop} style={{ marginLeft: 8 }}>Stop</button>}
          {voice.note && <span role="status" style={{ display: "block", color: "#8a5a00" }}>{voice.note}</span>}
        </p>
      )}
      {items.map((it, i) => <Exchange key={i} {...it} voice={voice.supported ? voice : undefined} />)}
      {busy && <p>Thinking...</p>}
      {error && <p role="alert" style={{ color: "crimson" }}>{error}</p>}

      <form onSubmit={(e) => { e.preventDefault(); send(input); }} style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <input value={input} dir="auto" onChange={(e) => { spoken.current = false; setInput(e.target.value); }} placeholder="Ask about US airports" style={{ flex: 1 }} />
        {mic.supported && (
          <>
            <button type="button" onClick={() => setHebrew(!hebrew)} title="Speech language">{hebrew ? "עב" : "EN"}</button>
            <button type="button" onPointerDown={mic.start} onPointerUp={mic.stop} onPointerLeave={mic.stop} aria-label="Hold to speak">{mic.listening ? "Listening..." : "Hold to speak"}</button>
          </>
        )}
        <button disabled={busy}>Ask</button>
      </form>
      {mic.error && <p role="alert" style={{ color: "crimson" }}>{mic.error}</p>}
      <footer style={{ marginTop: 32, fontSize: 12, color: "#555" }}>Access is restricted. Questions are logged for this demo review.</footer>
    </main>
  );
}

function Exchange({ question, answer: a, voice }: Item & { voice?: ReturnType<typeof useSpeechOutput> }) {
  const full = rankingOf(a);
  const rows = full?.rows ?? [];
  return (
    <section style={{ borderTop: "1px solid #ddd", marginTop: 16, paddingTop: 8 }}>
      <p dir="auto" style={{ fontWeight: 600, whiteSpace: "pre-wrap" }}>{question}</p>
      <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>{a.reply}</p>
      {voice && <button onClick={() => voice.speak(a.reply, a.lang)} aria-label="Read the answer aloud">Read aloud</button>}
      {rows.length > 0 && <Ranking rows={rows} serverWeights={full?.weights} sortBy={full?.sortBy} />}
      {a.assumptions.length > 0 && (
        <>
          <h3>Assumptions and limits</h3>
          <ul>{a.assumptions.map((s) => <li key={s}>{s}</li>)}</ul>
        </>
      )}
      <p style={{ fontSize: 13 }}>Same answer from the terminal: <code>{cliLine(question)}</code></p>
      <details>
        <summary>Sources, model and trace</summary>
        <h4>Sources</h4>
        <ul>
          {a.sources.map((s) => (
            <li key={s.url ?? s.source}>
              {s.source}{s.url?.startsWith("https://") && <> - <a href={s.url} target="_blank" rel="noreferrer">{s.url}</a></>}
              {s.dataThrough && <>, data through {s.dataThrough}</>}
            </li>
          ))}
        </ul>
        <h4>Model: {a.model} ({a.latencyMs} ms)</h4>
        <table dir="ltr" style={{ fontSize: 13 }}>
          <tbody>
            {a.attempts.map((t, i) => <tr key={i}><td>{t.model}</td><td>{t.outcome}</td><td>{t.ms} ms</td><td>{t.tokens} tokens</td></tr>)}
          </tbody>
        </table>
        <pre dir="ltr" style={{ overflowX: "auto", fontSize: 12 }}>
          {JSON.stringify({ finish: a.finish, steps: a.steps, usage: a.usage, attempts: a.attempts, tools: a.toolResults.map((t) => ({ name: t.name, input: t.input })) }, null, 2)}
        </pre>
      </details>
    </section>
  );
}
