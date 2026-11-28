import { useRef, useState } from "react";

// Push-to-talk. Chrome's speech service turns speech into text; the text goes into the input box, the user presses Enter.
// Minimal types: not every TypeScript DOM library ships these.
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type Ctor = new () => Recognition;
const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
const Api = w.SpeechRecognition || w.webkitSpeechRecognition;

const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "service-not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "no-speech": "I did not hear anything. Hold the button and speak.",
  "audio-capture": "No microphone found. Type the question instead.",
  network: "The speech service is not reachable. Type the question instead.",
};

/** `onText` gets the words heard so far (interim, then final). Nothing is ever sent from here. */
export function useSpeechInput(lang: "he-IL" | "en-US", onText: (text: string) => void) {
  const rec = useRef<Recognition>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");

  function start() {
    if (!Api || listening) return;
    setError("");
    const r = new Api();
    r.lang = lang;
    r.interimResults = true;
    r.onresult = (e) => onText(Array.from(e.results, (res) => res[0]?.transcript ?? "").join(" ").trim());
    r.onerror = (e) => setError(ERRORS[e.error] ?? "Speech input failed. Type the question instead.");
    r.onend = () => setListening(false);
    rec.current = r;
    setListening(true);
    try { r.start(); } catch { setListening(false); setError("Speech input could not start. Try again."); }
  }

  return { supported: Boolean(Api), listening, error, start, stop: () => rec.current?.stop() };
}
