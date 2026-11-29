// Click or hold the mic button. A press shorter than HOLD_MS is a click: listening stays on until the next press, or until
// the speech service ends by itself after a pause. A longer press is a hold: listening stops when it is released.
// Pure and clock-injected, so tests drive it without a browser.

/** A press at least this long is a hold (push-to-talk); a shorter one is a click that leaves the microphone on. */
export const HOLD_MS = 350;

export interface PressTarget {
  start(): void;
  stop(): void;
  /** Whether a recognition is listening and not yet told to stop (read at the moment of the press, never from stale render state). */
  active(): boolean;
}

export function createPress(mic: PressTarget, now: () => number = Date.now) {
  let pressedAt: number | null = null; // set while a press that started listening is held down
  return {
    /** Pointer or key down. A press while listening stops it; otherwise it starts listening. */
    down() {
      if (mic.active()) {
        pressedAt = null;
        mic.stop();
        return;
      }
      pressedAt = now();
      mic.start();
    },
    /** Pointer or key up. Ends a hold; a click leaves the microphone on. */
    up() {
      if (pressedAt !== null && now() - pressedAt >= HOLD_MS) mic.stop();
      pressedAt = null;
    },
    /** The press was taken away (pointer cancelled, focus lost): stop whatever is running. */
    cancel() {
      pressedAt = null;
      mic.stop();
    },
  };
}
