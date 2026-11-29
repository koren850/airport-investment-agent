// The entry of the web app: mounts the shell, which picks the page (ask, evals, admin) from the location hash.
import { type MouseEvent, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./Admin";
import { App } from "./App";
import { Evals } from "./Evals";
import { PlaneIcon } from "./icons";
import "./styles.css";
import { type View, viewOf } from "./view";

// The shell: a slim header over one view. The ask page is a workspace that fills the window (the map and the conversation each
// scroll or move on their own); the other pages are ordinary pages that scroll under the header.
function Shell() {
  const [view, setView] = useState<View>(viewOf(location.hash));
  const [me, setMe] = useState<{ email?: string; admin: boolean }>({ admin: false });
  useEffect(() => {
    const onHash = () => setView(viewOf(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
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
      <header className="app-header" lang="en" dir="ltr">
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
      {/* The ask page stays mounted, so its conversation and its map survive a visit to the other tabs. */}
      <div className="view view-ask" hidden={view !== "ask"}>
        <App active={view === "ask"} />
      </div>
      {/* A page of its own scroll box, made anew for each visit: it opens at its top. */}
      {view === "evals" && (
        <div className="view view-page" id="content" tabIndex={-1} key="evals">
          <Evals />
        </div>
      )}
      {view === "admin" && (
        <div className="view view-page" id="content" tabIndex={-1} key="admin">
          <Admin />
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Shell />);
