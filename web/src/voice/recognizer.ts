// One speech recognition at a time, without React. The hook in useSpeechInput.ts wraps this; tests drive it with a fake.
// Minimal types: not every TypeScript DOM library ships these.
/** The part of the browser's SpeechRecognition that is used here. */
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
/** The browser's SpeechRecognition constructor, or a fake one in tests. */
export type RecognitionCtor = new () => Recognition;

/** Plain words for the error codes of the speech API. Any other code gets a general message. */
const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "service-not-allowed": "The microphone is blocked. Allow it in the browser settings, or type the question.",
  "no-speech": "I did not hear anything. Click the microphone and speak.",
  "audio-capture": "No microphone found. Type the question instead.",
  network: "The speech service is not reachable. Type the question instead.",
};

/** What the recognizer reports back. An empty error text clears the last error. */
export interface RecognizerEvents {
  /** The words heard so far (interim, then final). */
  text(text: string): void;
  error(message: string): void;
  listening(on: boolean): void;
}

/** A recognizer over `Api` (click or hold is decided in press.ts). Without the API (a browser with no speech recognition) start() does nothing. */
export function createRecognizer(Api: RecognitionCtor | undefined, on: RecognizerEvents) {
  let current: Recognition | null = null; // set in the same tick as start(), so a second start() in that tick does nothing
  let stopping = false; // stop() was called on `current`; its last result and its end are still on the way

  const api = {
    /** Whether a recognition is listening now: one that was told to stop no longer counts, so the next press starts again. */
    active: () => current !== null && !stopping,
    /** Start listening in `lang`. Does nothing while one is listening; one that is still ending after stop() is dropped first. The last error is cleared first. */
    start(lang: string) {
      if (!Api) return;
      if (current) {
        if (!stopping) return;
        api.abort(); // a new press while the last one is still ending: drop the old one and listen again
      }
      stopping = false;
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
          stopping = false;
          on.listening(false);
        }
      };
      on.listening(true);
      try {
        r.start();
      } catch {
        current = null;
        stopping = false;
        on.listening(false);
        on.error("Speech input could not start. Try again.");
      }
    },
    /** Stop listening; the words heard so far still arrive as a last result. */
    stop() {
      if (!current) return;
      stopping = true;
      current.stop();
    },
    /** Stop and throw away anything still on its way: after the question is sent, a late result must not refill the box. */
    abort() {
      const r = current;
      if (!r) return;
      current = null;
      stopping = false;
      r.onresult = null;
      try {
        r.abort();
      } catch {
        /* already ended */
      }
      on.listening(false);
    },
  };
  return api;
}
