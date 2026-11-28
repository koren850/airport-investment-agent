import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Evals } from "./Evals";

// Two views, no router library: the hash decides. #/evals is "How it was tested".
const isEvals = () => location.hash.startsWith("#/evals");

function Shell() {
  const [evals, setEvals] = useState(isEvals());
  useEffect(() => {
    const onHash = () => setEvals(isEvals());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const link = (href: string, label: string, on: boolean) => <a href={href} aria-current={on ? "page" : undefined} style={{ marginRight: 16, fontWeight: on ? 700 : 400 }}>{label}</a>;
  return (
    <>
      <nav style={{ maxWidth: 900, margin: "0 auto", padding: "12px 16px 0", fontFamily: "system-ui, sans-serif" }}>
        {link("#/", "Ask", !evals)}
        {link("#/evals", "How it was tested", evals)}
      </nav>
      {/* The ask page stays mounted, so its conversation survives a visit to the other tab. */}
      <div hidden={evals}><App /></div>
      {evals && <Evals />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Shell />);
