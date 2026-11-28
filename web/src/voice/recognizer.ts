// Push-to-talk without React: one recognition at a time. The hook in useSpeechInput.ts wraps this; tests drive it with a fake.
// Minimal types: not every TypeScript DOM library ships these.
export interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionCtor = new () => Recognition;

const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "service-not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "no-speech": "I did not hear anything. Hold the button and speak.",
  "audio-capture": "No microphone found. Type the question instead.",
  network: "The speech service is not reachable. Type the question instead.",
};

export interface RecognizerEvents {
  /** The words heard so far (interim, then final). */
  text(text: string): void;
  error(message: string): void;
  listening(on: boolean): void;
}

export function createRecognizer(Api: RecognitionCtor | undefined, on: RecognizerEvents) {
  let current: Recognition | null = null; // set in the same tick as start(), so a second start() in that tick does nothing

  return {
    start(lang: string) {
      if (!Api || current) return;
      on.error("");
      const r = new Api();
      current = r;
      r.lang = lang;
      r.interimResults = true;
      // Each handler first checks that `r` is still the current one: an aborted recognition may still fire events later.
      r.onresult = (e) => {
        if (current === r)
          on.text(
            Array.from(e.results, (res) => res[0]?.transcript ?? "")
              .join(" ")
              .trim(),
          );
      };
      r.onerror = (e) => {
        if (current === r) on.error(ERRORS[e.error] ?? "Speech input failed. Type the question instead.");
      };
      r.onend = () => {
        if (current === r) {
          current = null;
          on.listening(false);
        }
      };
      on.listening(true);
      try {
        r.start();
      } catch {
        current = null;
        on.listening(false);
        on.error("Speech input could not start. Try again.");
      }
    },
    /** Stop listening; the words heard so far still arrive as a last result. */
    stop() {
      current?.stop();
    },
    /** Stop and throw away anything still on its way: after the question is sent, a late result must not refill the box. */
    abort() {
      const r = current;
      if (!r) return;
      current = null;
      r.onresult = null;
      try {
        r.abort();
      } catch {
        /* already ended */
      }
      on.listening(false);
    },
  };
}
