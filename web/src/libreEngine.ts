import "maplibre-gl/dist/maplibre-gl.css";
import { type GeoJSONSource, type LngLatBoundsLike, Map as MapLibre, Marker, Popup, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { Labels } from "./labels";
import { GROUPS, groupOf } from "./mapGroups";
import type { Engine, MapView } from "./mapHost";
import { AIRPORTS, CHOSEN, chosenFilter, DOTS, type Palette, RINGS, styleFor } from "./mapStyle";
import { type Box, collection, FIT_MAX_ZOOM, LOAD_TIMEOUT_MS, loadOutcome, MAX_ZOOM, paddingFor, radiusExpression } from "./mapView";
import type { RankedRow } from "./types";

// The live map: MapLibre GL JS on OpenFreeMap vector tiles. This file and MapLibre are a chunk of their own, fetched after the page has
// painted; the worker is a file of our own origin (Vite copies it to /assets), so the CSP needs no blob: source.
setWorkerUrl(workerUrl);

const HIT_TOUCH = 12; // the same targets as the SVG map: 24 px across for a finger, 18 px for a mouse
const HIT_MOUSE = 9;

/** The value of a CSS variable of the page, as it is right now (light or dark). */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** The map's colours, read from the page's CSS variables. */
const palette = (): Palette => ({
  land: token("--map-land"),
  accent: token("--accent"),
  water: token("--map-water"),
  line: token("--map-line"),
  text: token("--text"),
  textSoft: token("--text-2"),
  dotStroke: token("--dot-stroke"),
  groups: Object.fromEntries(GROUPS.map((g) => [g.id, token(`--v-${g.id}-dot`)])),
});
/** True when the reader asked the system for less motion: the map then jumps instead of flying. */
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** A box in the shape MapLibre takes: south-west corner, north-east corner. */
const bounds = (b: Box): LngLatBoundsLike => [
  [b[0], b[1]],
  [b[2], b[3]],
];
/** MapLibre's own words. The zoom and view buttons are the page's (AirportMap.tsx), so only the name of the canvas is left. */
const locale = (t: Labels) => ({ "Map.Title": t.mapTitle });
const FLY_MS = 900;

/**
 * The card of a hovered airport, built from DOM nodes with textContent (never HTML): code, name, score and group, place in its
 * class, and the `action` line when there is one.
 */
function card(row: RankedRow, t: Labels, action?: string): HTMLElement {
  const el = document.createElement("div");
  el.dir = "auto";
  const line = (text: string, cls?: string, tag = "div") => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    el.append(node);
  };
  line(row.iata, undefined, "strong");
  if (row.name) line(row.name, "map-pop-soft");
  line(`${t.score} ${row.score ?? t.na} · ${t.groups[groupOf(row)]}`);
  if (row.classRank && row.classSize) line(`${t.hubs[row.hub] ?? row.hub}: ${t.rankOf(row.classRank, row.classSize)}`, "map-pop-small");
  if (action) line(`${action} ${row.iata}`, "map-pop-small");
  return el;
}

/**
 * The live map behind the Engine interface (mapHost.ts). One MapLibre map in an element of its own: it is created on the first
 * show() and moved from host to host after that, so the map and its WebGL context are made once.
 */
export function createEngine(): Engine {
  const el = document.createElement("div"); // the map's own element: it moves from host to host, the map inside it stays
  el.className = "map-live";
  let map: MapLibre | undefined;
  let view: MapView | undefined;
  let width = 0;
  let drawn = false; // the first idle has come: the style and the first tiles work
  let moved = false; // the reader panned or zoomed since the last fit: a resize then leaves the view alone
  let fail: (() => void) | undefined; // ends the wait of the current show()
  let height = 0;
  let hover: string | undefined;
  let told: string | undefined; // the airport the page was last told the pointer is on
  // A ring that beats around the hovered airport. MapLibre moves the marker's own element, so the animation is on a child.
  const pulseEl = document.createElement("div");
  pulseEl.className = "map-pulse";
  pulseEl.append(document.createElement("i"));
  const pulse = new Marker({ element: pulseEl });
  const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12, className: "map-pop", maxWidth: "260px" });
  const scheme = matchMedia("(prefers-color-scheme: dark)");

  /** The whole style for a view, in the colours the page has now. */
  const style = (v: MapView) => styleFor(palette(), collection(v.spots, v.focus), v.selected, width);
  /** Write the radii of the dots and rings again: they depend on the width of the map. */
  const radii = () => {
    if (!map?.getLayer(DOTS)) return;
    for (const id of [DOTS, CHOSEN]) map.setPaintProperty(id, "circle-radius", radiusExpression(width) as never);
    map.setPaintProperty(RINGS, "circle-radius", radiusExpression(width, 4) as never);
  };
  /** Frame `box`, with room for the controls that float on the map. A fit clears `moved`: the view counts as untouched by the reader again. */
  const fit = (box: Box | undefined, animate: boolean) => {
    if (!map || !box) return;
    moved = false;
    map.fitBounds(bounds(box), {
      padding: paddingFor(width, height),
      maxZoom: FIT_MAX_ZOOM,
      duration: FLY_MS, // a flight, not a slide: out, across and in
      essential: false,
      animate: animate && !still(),
    });
  };
  /** The words MapLibre took at its birth, when the next answer is in another language. */
  const localize = (t: Labels) => {
    map?.getCanvas().setAttribute("aria-label", t.mapTitle);
  };
  /** The airport under the pointer: the nearest dot that the target square touches. */
  const pick = (p: { x: number; y: number }, pad: number) => {
    if (!map?.getLayer(DOTS)) return undefined;
    const found = map.queryRenderedFeatures(
      [
        [p.x - pad, p.y - pad],
        [p.x + pad, p.y + pad],
      ],
      { layers: [DOTS] },
    );
    let best: { iata: string; d: number; at: [number, number] } | undefined;
    for (const f of found) {
      if (f.geometry.type !== "Point") continue;
      const at = f.geometry.coordinates as [number, number];
      const q = map.project(at);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (!best || d < best.d) best = { iata: String(f.properties.iata), d, at };
    }
    return best;
  };
  /** Move the `hover` feature state (the thick outline) from the airport that had it to this one. */
  const setHover = (iata?: string) => {
    if (hover === iata) return;
    const there = !!map?.getSource(AIRPORTS);
    if (hover && there) map!.setFeatureState({ source: AIRPORTS, id: hover }, { hover: false });
    hover = iata;
    if (iata && there) map!.setFeatureState({ source: AIRPORTS, id: iata }, { hover: true });
  };
  /** The mark of a hovered airport: the thick outline, the beating ring and the card. From the pointer on the map, or from a row of a table. */
  const mark = (iata: string | undefined) => {
    const spot = iata ? view?.spots.find((s) => s.row.iata === iata) : undefined;
    setHover(spot?.row.iata);
    if (!map || !spot || !view) {
      pulse.remove();
      popup.remove();
      return;
    }
    const at: [number, number] = [spot.lon, spot.lat];
    pulse.setLngLat(at).addTo(map);
    popup
      .setLngLat(at)
      .setDOMContent(card(spot.row, view.t, view.action))
      .addTo(map);
  };
  /** Tell the page which airport the pointer is on, once per change. */
  const tell = (iata: string | undefined) => {
    if (told === iata) return;
    told = iata;
    view?.onHover?.(iata);
  };
  /** Dark mode follows the system, like the page. The new style knows no hover: the ring is dropped first, or it could never be cleared. */
  const restyle = () => {
    if (!view || !map) return;
    mark(undefined);
    map.setStyle(style(view), { diff: false });
  };
  /** Follows the size of the map's element: the canvas is resized, the radii follow the width, and the home view is framed again unless the reader moved the map. */
  const resized = new ResizeObserver(() => {
    const now = el.clientWidth;
    const high = el.clientHeight;
    if (!map || !now || !high || (now === width && high === height)) return;
    const wider = now !== width;
    width = now;
    height = high;
    map.resize(); // only ever to a real size: a pane that is folded away or hidden (0 x 0) leaves the canvas as it was
    if (wider) radii();
    if (!moved) fit(view?.views.home, false);
  });

  /**
   * Build the map and wire it: no rotation or pitch, hover and click on the dots, a note of the reader's own pans and zooms, the
   * dark-mode restyle and the resize observer.
   */
  const create = (v: MapView) => {
    const m = new MapLibre({
      container: el,
      style: style(v),
      ...(v.views.home && {
        bounds: bounds(v.views.home),
        fitBoundsOptions: { padding: paddingFor(width, height), maxZoom: FIT_MAX_ZOOM },
      }),
      minZoom: 1,
      maxZoom: MAX_ZOOM,
      attributionControl: { compact: false }, // the OpenFreeMap / OpenMapTiles / OpenStreetMap credit stays open at every width
      // The map has a pane of its own and the page does not scroll past it: the wheel and one finger move the map.
      trackResize: false, // the observer above resizes the map, and never to nothing: a 0 x 0 canvas can cost the WebGL context
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      locale: locale(v.t),
    });
    m.touchZoomRotate.disableRotation();
    m.keyboard.disableRotation();
    m.on("error", () => !drawn && fail?.()); // before the first full draw an error means no usable map; later a missed tile is only a gap
    m.on("mousemove", (e) => {
      const hit = pick(e.point, 2);
      const row = hit && view?.spots.find((s) => s.row.iata === hit.iata)?.row;
      m.getCanvas().style.cursor = row && view?.onSelect ? "pointer" : "";
      if (row?.iata === hover && told === hover) return; // still on the same dot
      mark(row?.iata);
      tell(row?.iata);
    });
    m.on("mouseout", () => {
      mark(undefined);
      tell(undefined);
    });
    m.on("click", (e) => {
      const from = e.originalEvent as Partial<PointerEvent> | undefined;
      const touch = from?.pointerType ? from.pointerType !== "mouse" : matchMedia("(pointer: coarse)").matches;
      const hit = pick(e.point, touch ? HIT_TOUCH : HIT_MOUSE);
      if (hit) view?.onSelect?.(hit.iata);
    });
    for (const type of ["dragstart", "zoomstart"] as const) m.on(type, (e) => (moved ||= "originalEvent" in e && !!e.originalEvent));
    scheme.addEventListener("change", restyle);
    resized.observe(el);
    return m;
  };

  return {
    show(host, v) {
      fail?.(); // a show that was still waiting is over: the map has moved on
      const from = view;
      mark(undefined); // on the airports of the last view, before they are replaced
      view = v;
      host.append(el);
      width = el.clientWidth;
      height = el.clientHeight;
      const started = performance.now();
      return new Promise<boolean>((resolve) => {
        let error = false;
        const end = () => {
          const outcome = loadOutcome({ idle: !error && !!map?.loaded(), error, elapsedMs: performance.now() - started });
          clearTimeout(timer);
          map?.off("idle", end);
          fail = undefined;
          if (outcome === "show") drawn = true;
          resolve(outcome === "show");
        };
        // A hidden tab draws nothing, so its clock does not count: the wait starts again until the tab is back.
        const late = () => (document.visibilityState === "hidden" ? void (timer = setTimeout(late, LOAD_TIMEOUT_MS)) : end());
        let timer = setTimeout(late, LOAD_TIMEOUT_MS);
        fail = () => ((error = true), end());
        try {
          if (!width || !height) throw new Error("no room"); // a map of no size would report itself drawn
          if (!map) map = create(v);
          else {
            map.resize();
            map.getSource<GeoJSONSource>(AIRPORTS)?.setData(collection(v.spots, v.focus));
            if (map.getLayer(CHOSEN)) map.setFilter(CHOSEN, chosenFilter(v.selected));
            radii();
            fit(v.views.home, false);
          }
          if (from?.t !== v.t) localize(v.t);
          map.once("idle", end);
          map.triggerRepaint();
        } catch {
          fail(); // no WebGL after all, or a style MapLibre refuses
        }
      });
    },
    update(v) {
      const from = view;
      view = v;
      if (!map || !from) return;
      if (from.spots !== v.spots || from.focus !== v.focus) {
        if (hover && !v.spots.some((s) => s.row.iata === hover)) mark(undefined);
        map.getSource<GeoJSONSource>(AIRPORTS)?.setData(collection(v.spots, v.focus));
      }
      if (from.selected !== v.selected && map.getLayer(CHOSEN)) map.setFilter(CHOSEN, chosenFilter(v.selected));
      if (from.views.home?.join() !== v.views.home?.join()) fit(v.views.home, true);
      if (from.t !== v.t) localize(v.t);
    },
    go: (box) => fit(box, true),
    point: (iata) => mark(iata),
    zoom(step) {
      if (!map) return;
      moved = true;
      map.easeTo({ zoom: map.getZoom() + step, duration: still() ? 0 : 260 });
    },
    release() {
      fail?.();
      mark(undefined);
      el.remove();
    },
    dispose() {
      fail?.();
      scheme.removeEventListener("change", restyle);
      resized.disconnect();
      pulse.remove();
      popup.remove();
      map?.remove();
      map = undefined;
      el.remove();
    },
  };
}
