// The animated figure of the landing statistics (Overview.tsx) and of the summary tiles above a ranking (Ranking.tsx).
import { useEffect, useRef, useState } from "react";
import { countAt, countText } from "./stage";

/** How long a figure takes to reach its value. */
const COUNT_MS = 700;
const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A figure that counts up to its value when it appears, and on to the next value when it changes. The real value is what a screen
 * reader hears; the moving digits are for the eye only. With reduced motion the value is simply there.
 */
export function CountUp({ value, prefix = "" }: { value: number; prefix?: string }) {
  const [shown, setShown] = useState(() => (calm() ? value : 0));
  const from = useRef(shown);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    if (calm() || typeof requestAnimationFrame !== "function") {
      from.current = value;
      setShown(value);
      return;
    }
    const began = performance.now();
    let id = 0;
    const step = (now: number) => {
      const at = countAt(start, value, now - began, COUNT_MS);
      from.current = at;
      setShown(at);
      if (at !== value) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [value]);
  const text = (n: number) => countText(n, prefix);
  return (
    <span className="count" dir="ltr">
      <span aria-hidden="true" className="count-live">
        {text(shown)}
      </span>
      <span className="sr-only">{text(value)}</span>
    </span>
  );
}
