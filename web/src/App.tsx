import { useState } from "react";

type Turn = { role: "user" | "assistant"; content: string };

// The four questions from the assignment, one click each.
const EXAMPLES = [
  "Which US airports are the best investment targets?",
  "Compare JFK, EWR and LGA for long-haul growth.",
  "Which airports have the worst congestion?",
  "Tell me about SFO",
];

export function App() {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<Turn[]>([]); // sent with every request so follow-ups work
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(message: string) {
    if (!message.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, history }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? `Request failed (${res.status})`);
      setHistory([...history, { role: "user", content: message }, { role: "assistant", content: body.reply }]);
      setInput("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h1>Airport Investment Agent</h1>
      <div>
        {EXAMPLES.map((q) => (
          <button key={q} disabled={busy} onClick={() => send(q)} style={{ margin: "0 8px 8px 0" }}>
            {q}
          </button>
        ))}
      </div>
      {history.map((t, i) => (
        <p key={i} style={{ whiteSpace: "pre-wrap", fontWeight: t.role === "user" ? 600 : 400 }}>
          {t.content}
        </p>
      ))}
      {busy && <p>Thinking...</p>}
      {error && <p role="alert" style={{ color: "crimson" }}>{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about US airports" style={{ width: "75%" }} />
        <button disabled={busy}>Ask</button>
      </form>
    </main>
  );
}
