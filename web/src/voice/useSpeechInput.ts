import { useEffect, useRef, useState } from "react";
import { createPress } from "./press";
import { createRecognizer, type RecognitionCtor } from "./recognizer";

// Click or hold to talk (see press.ts). Chrome's speech service turns speech into text; the text goes into the input box, the user presses Enter.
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
  const langRef = useRef(lang); // the press handlers live across renders; they start in the newest language
  useEffect(() => {
    langRef.current = lang;
  });
  const press = useRef<ReturnType<typeof createPress>>(null);
  press.current ??= createPress({ start: () => r.start(langRef.current), stop: r.stop, active: r.active });

  return { supported: Boolean(Api), listening, error, press: press.current, abort: r.abort };
}
