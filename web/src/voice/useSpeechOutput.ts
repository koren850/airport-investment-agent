import { useEffect, useRef, useState } from "react";
import { currentUtterance, noVoiceNote, pickVoice, speechLangOf, speechText } from "./speech";

// Read-aloud with the browser's own speechSynthesis. An on-device voice is preferred, so the text normally stays on the machine;
// a network voice (some Chrome "Google" voices) sends the text to the browser vendor's speech service.
const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;

export function useSpeechOutput() {
  const [speaking, setSpeaking] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [note, setNote] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth?.getVoices() ?? []);
  const [voicesLoaded, setVoicesLoaded] = useState(() => (synth?.getVoices().length ?? 0) > 0);
  const now = useRef(currentUtterance<SpeechSynthesisUtterance>());

  // Chrome fills the voice list after the page loads.
  useEffect(() => {
    if (!synth) return;
    const update = () => { setVoices(synth.getVoices()); setVoicesLoaded(true); };
    synth.addEventListener("voiceschanged", update);
    return () => { synth.removeEventListener("voiceschanged", update); synth.cancel(); };
  }, []);

  function stop() {
    now.current.clear();
    synth?.cancel();
    setSpeaking(false);
  }

  function speak(reply: string, lang: "he" | "en") {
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
    u.onend = u.onerror = () => { if (now.current.finish(u)) setSpeaking(false); };
    now.current.begin(u);
    setSpeaking(true);
    synth.speak(u);
  }

  return { supported: Boolean(synth), speaking, voiceMode, setVoiceMode, note, speak, stop };
}
