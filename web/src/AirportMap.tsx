import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CloseIcon, GlobeIcon, MinusIcon, PlusIcon, SendIcon } from "./icons";
import { type Labels } from "./labels";
import { hover } from "./links";
import { GROUPS, groupOf } from "./mapGroups";
import { createHost, type MapClient, type MapView } from "./mapHost";
import { ALASKA, type Box, canGoLive, HAWAII, LOWER_48, mapMode, PUERTO_RICO, spotsOf, viewsOf } from "./mapView";
import type { MapEntry } from "./stage";
import type { RankedRow } from "./types";
import { UsMap } from "./UsMap";

// The map of the page: one pane, always there, and every answer is a view of it. The SVG map paints at once. The live map
// (MapLibre GL JS on OpenFreeMap tiles) is fetched when the browser is idle, draws itself behind the scenes, and fades in over the SVG
// when it is complete. No WebGL, an error, a slow network or `?map=svg`: the SVG map simply stays.

/** Whether the browser gives a WebGL context at all. Without one the live map is not tried. */
function hasWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext(); // the probe gives its context back at once
    return !!gl;
  } catch {
    return false;
  }
}

/** False under `?map=svg`: the cover for the live map is then not rendered at all. */
const live = mapMode(location.search) === "live";
/** The page's one live-map host, given the real browser: the engine as a chunk of its own, idle time, timers and performance marks. */
const host = createHost({
  load: () => import("./libreEngine").then((m) => m.createEngine()),
  usable: () => canGoLive({ mode: mapMode(location.search), webgl: hasWebGL() }),
  whenIdle: (run) => (typeof requestIdleCallback === "function" ? requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 300)),
  later: (run, ms) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
  mark: (name) => performance.mark(name),
});

/** What the map pane is told by the ask page: what to draw, which view is on show, and where its clicks go. */
export interface StageProps {
  /** Every airport the map draws (stage.ts: stageRows). */
  rows: RankedRow[];
  /** The views of the answers so far, and the one on show (`undefined`: the national view). */
  entries: MapEntry[];
  active: number | undefined;
  onView: (id: number | undefined) => void;
  /** Where the map is: the box of the view on show, or of an airport picked from a list. `go` counts the times the reader asked for it. */
  home: Box;
  go: number;
  /** The airports the view frames, for the SVG map. */
  frame: readonly string[];
  /** The airport whose card is open, and what its buttons do. */
  picked?: RankedRow;
  onPick: (iata: string | undefined) => void;
  onAction: (action: AirportAction, row: RankedRow) => void;
  /** The airport a "compare" started from, waiting for a second one. */
  comparing?: string;
  t: Labels;
}

/** What the airport card on the map can do with the question box. */
export type AirportAction = "ask" | "add" | "compare";

/**
 * The map pane: the SVG map with the live map over it, a chip for the view of each answer, the "National view" button, the live
 * map's own region and zoom buttons, and the card of the picked airport (the legend when none is picked). The only state it keeps
 * is whether the live map is on screen: the views and the picked airport belong to App.tsx.
 */
export function MapStage({ rows, entries, active, onView, home, go, frame, picked, onPick, onAction, comparing, t }: StageProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const spots = useMemo(() => spotsOf(rows), [rows]);
  const regions = useMemo(() => viewsOf(spots), [spots]);
  const entry = entries.find((e) => e.id === active);
  const focus = entry?.focus ?? NONE;
  const view: MapView = {
    spots,
    views: { ...regions, home },
    selected: picked?.iata,
    onSelect: onPick,
    onHover: (iata) => hover.set(iata ? { iata, from: "map" } : undefined),
    focus,
    t,
  };
  const history = useRef<HTMLDivElement>(null);
  // the view on show is always fully inside the strip of chips
  useEffect(() => {
    const el = history.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, entries.length]);
  const latest = useRef(view);
  latest.current = view;
  const client = useRef<MapClient>(undefined);
  const cover = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);

  // The host element registers itself: the live map is lent to it when it is on screen (not while the pane is folded away, or behind another page).
  const mount = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const me: MapClient = {
      host: el,
      view: latest.current,
      shown: (on) => {
        // The live map leaves while the reader's focus is on it: the focus goes to the SVG map that is back.
        if (!on && cover.current?.contains(document.activeElement)) refocus.current = true;
        setShown(on);
      },
    };
    client.current = me;
    host.add(me);
    const near = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && void host.start(), { rootMargin: "300px" });
    const onScreen = new IntersectionObserver((seen) => host.visible(me, seen.at(-1)!.intersectionRatio >= 0.5), { threshold: 0.5 });
    near.observe(el);
    onScreen.observe(el);
    return () => {
      near.disconnect();
      onScreen.disconnect();
      host.remove(me);
      client.current = undefined;
    };
  }, []);
  useEffect(() => {
    const me = client.current;
    if (!me) return;
    me.view = view;
    host.changed(me);
  });
  // The reader asked for the view again (the same chip, "National view"): the map goes back there even if it was moved by hand.
  const asked = useRef(go);
  useEffect(() => {
    if (asked.current === go) return;
    asked.current = go;
    if (client.current) host.go(client.current, home);
  }, [go, home]);
  // A row of a list or a table is hovered: its dot on the live map is marked. (The SVG map listens to the same store itself.)
  useEffect(
    () =>
      hover.subscribe(() => {
        const now = hover.get();
        if (client.current && now?.from !== "map") host.point(client.current, now?.iata);
      }),
    [],
  );
  // The live map has just come in over the SVG map: an airport that is hovered in a list right now keeps its mark.
  useEffect(() => {
    const now = hover.get();
    if (shown && now?.from === "list" && client.current) host.point(client.current, now.iata);
  }, [shown]);
  useEffect(() => {
    if (shown || !refocus.current) return;
    refocus.current = false;
    cover.current?.parentElement?.querySelector<HTMLElement>(".map-svg")?.focus({ preventScroll: true });
  }, [shown]);

  const jump = (box: Box) => client.current && host.go(client.current, box);
  const zoom = (step: number) => client.current && host.zoom(client.current, step);
  const jumps: [text: string, name: string, box: Box, on: boolean][] = [
    [t.chipLower48, t.viewLower48, LOWER_48, true],
    [t.chipAlaska, t.viewAlaska, ALASKA, regions.alaska],
    [t.chipHawaii, t.viewHawaii, HAWAII, regions.hawaii],
    [t.chipPuertoRico, t.viewPuertoRico, PUERTO_RICO, regions.puertoRico],
  ];
  const groups = GROUPS.filter((g) => rows.some((r) => groupOf(r) === g.id));
  return (
    <section className={shown ? "stage is-live" : "stage"} aria-label={t.mapPane}>
      <UsMap
        rows={rows}
        focus={focus}
        frame={frame}
        selected={picked?.iata}
        onSelect={onPick}
        t={t}
        covered={shown}
        cover={
          live && (
            <div
              ref={cover}
              className={shown ? "map-cover is-shown" : "map-cover"}
              inert={!shown}
              role="region"
              aria-label={t.mapTitle}
              aria-describedby={`${id}-desc`}
            >
              <div ref={mount} className="map-host" />
              <p id={`${id}-desc`} className="sr-only">
                {t.mapDesc}
              </p>
            </div>
          )
        }
      />

      {entries.length > 0 && (
        <div className="stage-history" ref={history} role="group" aria-label={t.mapHistory}>
          {entries.map((e) => (
            <button
              key={e.id}
              type="button"
              className="view-chip"
              aria-pressed={e.id === active}
              title={`${t.showOnMap}: ${e.label}`}
              onClick={() => onView(e.id)}
            >
              <span className="view-chip-n" aria-hidden="true">
                {e.id + 1}
              </span>
              <bdi>{e.label}</bdi>
            </button>
          ))}
        </div>
      )}

      <div className="stage-controls">
        <button
          type="button"
          className="stage-btn stage-home"
          aria-pressed={active === undefined && !picked}
          onClick={() => onView(undefined)}
        >
          <GlobeIcon />
          <span>{t.nationalView}</span>
        </button>
      </div>
      {/* The live map's own buttons: the SVG map shows the whole country at once and has no zoom. Bottom right in both directions, over the credit line. */}
      {shown && (
        <div className="stage-nav" role="group" aria-label={t.mapViews}>
          <div className="stage-seg">
            {jumps.map(
              ([text, name, box, on]) =>
                on && (
                  <button
                    key={text}
                    type="button"
                    className="stage-btn"
                    dir="auto"
                    title={name}
                    aria-label={name}
                    onClick={() => jump(box)}
                  >
                    {text}
                  </button>
                ),
            )}
          </div>
          <div className="stage-seg stage-zoom">
            <button type="button" className="stage-btn" title={t.mapZoomIn} aria-label={t.mapZoomIn} onClick={() => zoom(1)}>
              <PlusIcon />
            </button>
            <button type="button" className="stage-btn" title={t.mapZoomOut} aria-label={t.mapZoomOut} onClick={() => zoom(-1)}>
              <MinusIcon />
            </button>
          </div>
        </div>
      )}

      {picked ? (
        <div className="stage-card" role="group" aria-label={picked.iata}>
          <div className="stage-card-head">
            <span className={`swatch swatch-${groupOf(picked)}`} aria-hidden="true" />
            <strong>
              <bdi>{picked.iata}</bdi>
            </strong>
            <span className="stage-card-name">{picked.name}</span>
            <button type="button" className="stage-x" aria-label={t.close} title={t.close} onClick={() => onPick(undefined)}>
              <CloseIcon />
            </button>
          </div>
          <p className="stage-card-facts">
            <span className={`pill pill-${groupOf(picked)}`}>{t.verdict(picked.rule, picked.verdict) || t.groups[groupOf(picked)]}</span>
            <span>
              {t.score} <b>{picked.score ?? t.na}</b>
            </span>
            {picked.classRank && picked.classSize && (
              <span>
                {t.hubs[picked.hub] ?? picked.hub}: {t.rankOf(picked.classRank, picked.classSize)}
              </span>
            )}
          </p>
          {/* Always mounted, so a screen reader announces the hint when it is filled. */}
          <p className={comparing === picked.iata ? "stage-hint" : "sr-only"} role="status">
            {comparing === picked.iata ? t.comparePick(picked.iata) : ""}
          </p>
          <button type="button" className="btn btn-primary stage-ask" onClick={() => onAction("ask", picked)}>
            {t.askAbout(picked.iata)}
            <SendIcon />
          </button>
          <div className="stage-acts">
            <button type="button" className="btn btn-sm" onClick={() => onAction("add", picked)}>
              <PlusIcon />
              {t.addToQuestion}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={comparing === picked.iata}
              onClick={() => onAction("compare", picked)}
            >
              {t.compareWith}
            </button>
          </div>
        </div>
      ) : (
        groups.length > 0 && (
          <div className="stage-legend">
            <span className="stage-legend-title">{t.legendTitle}</span>
            {/* Each name explains itself on hover, keyboard focus or a tap (the tooltip is its accessible description). */}
            {groups.map((g) => (
              <span key={g.id} className="stage-legend-item has-tip" tabIndex={0} aria-describedby={`tip-${g.id}`}>
                <span className={`swatch swatch-${g.id}`} aria-hidden="true" />
                <span className="tip-term">{t.groups[g.id]}</span>
                <span id={`tip-${g.id}`} role="tooltip" className="tip">
                  {t.groupHelp[g.id]}
                </span>
              </span>
            ))}
            <span className="stage-legend-note has-tip" tabIndex={0} aria-describedby="tip-dot-size">
              <span className="tip-term">{t.dotSize}</span>
              <span id="tip-dot-size" role="tooltip" className="tip">
                {t.dotSizeHelp}
              </span>
            </span>
          </div>
        )
      )}
    </section>
  );
}

/** The focus when no answer's view is on show: no airport is marked. One shared list, so it is not a new value on every render. */
const NONE: readonly string[] = [];
