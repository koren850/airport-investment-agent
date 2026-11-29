import { useEffect, useRef, useState } from "react";
import { currentUtterance, noVoiceNote, pickVoice, speechLangOf, speechText } from "./speech";

// Read-aloud with the browser's own speechSynthesis. An on-device voice is preferred, so the text normally stays on the machine;
// a network voice (some Chrome "Google" voices) sends the text to the browser vendor's speech service.
const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;

/**
 * Read-aloud for the ask page: which answer is being read (`playing`), the voice-mode switch, and a note when a Hebrew answer has
 * no Hebrew voice. Reading stops when the component using the hook unmounts and when the evals or admin page opens.
 */
export function useSpeechOutput() {
  const [playing, setPlaying] = useState<string>(); // which answer is being read, if any
  const [voiceMode, setVoiceMode] = useState(false);
  const [note, setNote] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth?.getVoices() ?? []);
  const [voicesLoaded, setVoicesLoaded] = useState(() => (synth?.getVoices().length ?? 0) > 0);
  const now = useRef(currentUtterance<SpeechSynthesisUtterance>());

  // Chrome fills the voice list after the page loads.
  useEffect(() => {
    if (!synth) return;
    const update = () => {
      setVoices(synth.getVoices());
      setVoicesLoaded(true);
    };
    synth.addEventListener("voiceschanged", update);
    return () => {
      synth.removeEventListener("voiceschanged", update);
      synth.cancel();
    };
  }, []);

  // The evals and admin pages hide the answer page; reading must not carry on behind them.
  useEffect(() => {
    const onHash = () => {
      if (/^#\/(evals|admin)/.test(location.hash)) stop();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /** Stop reading now. The utterance is forgotten first, so its late "end" event changes nothing. */
  function stop() {
    now.current.clear();
    synth?.cancel();
    setPlaying(undefined);
  }

  /** `key` names the answer, so each Read aloud button knows whether it is the one speaking. */
  function speak(reply: string, lang: "he" | "en", key = "") {
    if (!synth) return;
    const text = speechText(reply, 300, speechLangOf(lang));
    if (!text) return;
    synth.cancel();
    const want = speechLangOf(lang);
    const voice = pickVoice(voices, want);
    setNote(noVoiceNote(lang, voice, voicesLoaded));
    const u = new SpeechSynthesisUtterance(text);
    u.lang = want; // with no matching voice the browser picks its default
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => {
      if (now.current.finish(u)) setPlaying(undefined);
    };
    now.current.begin(u);
    setPlaying(key);
    synth.speak(u);
  }

  return { supported: Boolean(synth), speaking: playing !== undefined, playing, voiceMode, setVoiceMode, note, speak, stop };
}
