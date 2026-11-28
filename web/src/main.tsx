import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./Admin";
import { App } from "./App";
import { Evals } from "./Evals";
import "./styles.css";

// Three views, no router library: the hash decides. #/evals is "How it was tested"; #/admin is the audit log (its link shows only for the admin).
type View = "ask" | "evals" | "admin";
const viewOf = (): View => (location.hash.startsWith("#/evals") ? "evals" : location.hash.startsWith("#/admin") ? "admin" : "ask");

function Shell() {
  const [view, setView] = useState<View>(viewOf());
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    const onHash = () => setView(viewOf());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => setAdmin(m?.admin === true)).catch(() => {});
  }, []);
  const link = (href: string, label: string, on: boolean) => <a href={href} aria-current={on ? "page" : undefined} style={{ marginRight: 16, fontWeight: on ? 700 : 400 }}>{label}</a>;
  return (
    <>
      <nav style={{ maxWidth: 900, margin: "0 auto", padding: "12px 16px 0", fontFamily: "system-ui, sans-serif" }}>
        {link("#/", "Ask", view === "ask")}
        {link("#/evals", "How it was tested", view === "evals")}
        {admin && link("#/admin", "Audit log", view === "admin")}
      </nav>
      {/* The ask page stays mounted, so its conversation survives a visit to the other tabs. */}
      <div hidden={view !== "ask"}><App /></div>
      {view === "evals" && <Evals />}
      {view === "admin" && <Admin />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Shell />);
