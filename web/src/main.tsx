import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./Admin";
import { App } from "./App";
import { Evals } from "./Evals";
import { PlaneIcon } from "./icons";
import "./styles.css";

// Three views, no router library: the hash decides. #/evals is "How it was tested"; #/admin is the audit log (its link shows only for the admin).
type View = "ask" | "evals" | "admin";
const viewOf = (): View => (location.hash.startsWith("#/evals") ? "evals" : location.hash.startsWith("#/admin") ? "admin" : "ask");

function Shell() {
  const [view, setView] = useState<View>(viewOf());
  const [me, setMe] = useState<{ email?: string; admin: boolean }>({ admin: false });
  useEffect(() => {
    const onHash = () => setView(viewOf());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => setMe({ email: typeof m?.email === "string" ? m.email : undefined, admin: m?.admin === true })).catch(() => {});
  }, []);
  const link = (href: string, label: string, on: boolean) => <a href={href} aria-current={on ? "page" : undefined}>{label}</a>;
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <a className="brand" href="#/">
            <span className="brand-mark"><PlaneIcon /></span>
            <span className="brand-text">
              <span className="brand-name">Airport Investment Agent</span>
              <span className="brand-tag">US airport investment screening</span>
            </span>
          </a>
          <nav className="app-nav" aria-label="Main">
            {link("#/", "Ask", view === "ask")}
            {link("#/evals", "How it was tested", view === "evals")}
            {me.admin && link("#/admin", "Audit log", view === "admin")}
          </nav>
          {me.email && (
            <span className="user-chip" title={me.email}>
              <span className="user-avatar" aria-hidden="true">{me.email[0]}</span>
              <span><span className="sr-only">Signed in as </span>{me.email}</span>
            </span>
          )}
        </div>
      </header>
      {/* The ask page stays mounted, so its conversation survives a visit to the other tabs. */}
      <div className="view" hidden={view !== "ask"}><App /></div>
      {view === "evals" && <div className="view"><Evals /></div>}
      {view === "admin" && <div className="view"><Admin /></div>}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Shell />);
