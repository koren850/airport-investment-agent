import { useEffect, useRef, useState } from "react";
import { createRecognizer, type RecognitionCtor } from "./recognizer";

// Push-to-talk. Chrome's speech service turns speech into text; the text goes into the input box, the user presses Enter.
const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
const Api = w.SpeechRecognition || w.webkitSpeechRecognition;

/** `onText` gets the words heard so far (interim, then final). Nothing is ever sent from here. */
export function useSpeechInput(lang: "he-IL" | "en-US", onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const text = useRef(onText); // the recognizer lives across renders; it always calls the newest onText
  useEffect(() => {
    text.current = onText;
  });
  const rec = useRef<ReturnType<typeof createRecognizer>>(null);
  rec.current ??= createRecognizer(Api, { text: (t) => text.current(t), error: setError, listening: setListening });
  const r = rec.current;
  useEffect(() => () => r.abort(), [r]);

  return { supported: Boolean(Api), listening, error, start: () => r.start(lang), stop: r.stop, abort: r.abort };
}
