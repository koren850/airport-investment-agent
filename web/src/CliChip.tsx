// The "same thing in the terminal" chip: used in an answer card (App.tsx) and under changed weight sliders (WeightSliders.tsx).
import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "./icons";

/**
 * A terminal line in a mono chip with a copy button. `parts` is the same line in pieces, free text (a question) in the middle:
 * that piece is isolated (<bdi>), so Hebrew inside the left-to-right line reads in its own direction and keeps its punctuation in place. Without the clipboard API (old browser, plain http) the button selects the line instead, so Ctrl+C works.
 */
export function CliChip({
  line,
  parts,
  copy = "Copy",
  copied = "Copied",
}: {
  line: string;
  parts?: [before: string, text: string, after: string];
  copy?: string;
  copied?: string;
}) {
  const [done, setDone] = useState(false);
  const code = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(line);
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 2000);
    } catch {
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
    }
  }

  return (
    <span className="cli-chip" dir="ltr">
      <code ref={code}>
        {parts ? (
          <>
            {parts[0]}
            <bdi>{parts[1]}</bdi>
            {parts[2]}
          </>
        ) : (
          line
        )}
      </code>
      <button type="button" className="btn btn-sm" onClick={onCopy}>
        {done ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">{done ? copied : copy}</span>
      </button>
    </span>
  );
}
