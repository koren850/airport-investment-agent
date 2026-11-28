import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./Admin";
import { App } from "./App";
import { Evals } from "./Evals";
import { PlaneIcon } from "./icons";
import "./styles.css";
import { type View, viewOf } from "./view";

function Shell() {
  const [view, setView] = useState<View>(viewOf(location.hash));
  const [me, setMe] = useState<{ email?: string; admin: boolean }>({ admin: false });
  const shown = useRef(view); // the view on screen, readable from the hashchange handler
  const askScroll = useRef(0); // where the ask page was scrolled to when it was left
  useEffect(() => {
    const onHash = () => {
      const next = viewOf(location.hash);
      if (shown.current === "ask" && next !== "ask") askScroll.current = window.scrollY; // read before the page is hidden
      shown.current = next;
      setView(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  // The scroll position is managed here; the browser's own restore on Back/Forward would fight it.
  useEffect(() => {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  }, []);
  // A page opens at its top; the ask page opens where it was left. (Runs after App has re-measured its question box.)
  useLayoutEffect(() => {
    window.scrollTo(0, view === "ask" ? askScroll.current : 0);
  }, [view]);
  useEffect(() => {
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => setMe({ email: typeof m?.email === "string" ? m.email : undefined, admin: m?.admin === true }))
      .catch(() => {});
  }, []);
  // The skip link moves focus itself: its target is not a URL fragment (the hash is the router).
  const skip = (e: MouseEvent) => {
    e.preventDefault();
    document.getElementById(view === "ask" ? "question" : "content")?.focus();
  };
  const link = (href: string, label: string, on: boolean) => (
    <a href={href} aria-current={on ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <>
      <a className="skip-link" href="#/" onClick={skip}>
        {view === "ask" ? "Skip to the question box" : "Skip to the content"}
      </a>
      <header className="app-header">
        <div className="app-header-inner">
          <a className="brand" href="#/">
            <span className="brand-mark">
              <PlaneIcon />
            </span>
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
              <span className="user-avatar" aria-hidden="true">
                {me.email[0]}
              </span>
              <span className="user-email">
                <span className="sr-only">Signed in as </span>
                {me.email}
              </span>
            </span>
          )}
        </div>
      </header>
      {/* The ask page stays mounted, so its conversation survives a visit to the other tabs. */}
      <div className="view" hidden={view !== "ask"}>
        <App active={view === "ask"} />
      </div>
      {view === "evals" && (
        <div className="view" id="content" tabIndex={-1}>
          <Evals />
        </div>
      )}
      {view === "admin" && (
        <div className="view" id="content" tabIndex={-1}>
          <Admin />
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Shell />);
