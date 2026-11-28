import { useEffect, useState } from "react";
import { NO_HEBREW_NOTE, pickVoice, speechLangOf, speechText } from "./speech";

// Read-aloud with the browser's own speechSynthesis. Nothing leaves the page.
const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;

export function useSpeechOutput() {
  const [speaking, setSpeaking] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [note, setNote] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth?.getVoices() ?? []);

  // Chrome fills the voice list after the page loads.
  useEffect(() => {
    if (!synth) return;
    const update = () => setVoices(synth.getVoices());
    synth.addEventListener("voiceschanged", update);
    return () => { synth.removeEventListener("voiceschanged", update); synth.cancel(); };
  }, []);

  function stop() {
    synth?.cancel();
    setSpeaking(false);
  }

  function speak(reply: string, lang: "he" | "en") {
    if (!synth) return;
    const text = speechText(reply);
    if (!text) return;
    synth.cancel();
    const want = speechLangOf(lang);
    const voice = pickVoice(voices, want);
    setNote(lang === "he" && !voice ? NO_HEBREW_NOTE : "");
    const u = new SpeechSynthesisUtterance(text);
    u.lang = want; // with no matching voice the browser picks its default
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(u);
  }

  return { supported: Boolean(synth), speaking, voiceMode, setVoiceMode, note, speak, stop };
}
