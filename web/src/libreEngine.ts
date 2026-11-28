import "maplibre-gl/dist/maplibre-gl.css";
import { type GeoJSONSource, type LngLatBoundsLike, Map as MapLibre, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { Labels } from "./labels";
import { GROUPS, groupOf } from "./mapGroups";
import type { Engine, MapView } from "./mapHost";
import { AIRPORTS, CHOSEN, chosenFilter, DOTS, type Palette, styleFor } from "./mapStyle";
import { type Box, collection, FIT_MAX_ZOOM, LOAD_TIMEOUT_MS, loadOutcome, MAX_ZOOM, paddingFor, radiusExpression } from "./mapView";
import type { RankedRow } from "./types";

// The live map: MapLibre GL JS on OpenFreeMap vector tiles. This file and MapLibre are a chunk of their own, fetched after the page has
// painted; the worker is a file of our own origin (Vite copies it to /assets), so the CSP needs no blob: source.
setWorkerUrl(workerUrl);

const HIT_TOUCH = 12; // the same targets as the SVG map: 24 px across for a finger, 18 px for a mouse
const HIT_MOUSE = 9;

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const palette = (): Palette => ({
  land: token("--map-land"),
  water: token("--map-water"),
  line: token("--map-line"),
  text: token("--text"),
  textSoft: token("--text-2"),
  dotStroke: token("--dot-stroke"),
  groups: Object.fromEntries(GROUPS.map((g) => [g.id, token(`--v-${g.id}-dot`)])),
});
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const bounds = (b: Box): LngLatBoundsLike => [
  [b[0], b[1]],
  [b[2], b[3]],
];
/** MapLibre's own words: the two zoom buttons and the hint of the cooperative gestures. */
const locale = (t: Labels) => ({
  "NavigationControl.ZoomIn": t.mapZoomIn,
  "NavigationControl.ZoomOut": t.mapZoomOut,
  "CooperativeGesturesHandler.WindowsHelpText": t.mapHintCtrl,
  "CooperativeGesturesHandler.MacHelpText": t.mapHintCmd,
  "CooperativeGesturesHandler.MobileHelpText": t.mapHintTouch,
  "Map.Title": t.mapTitle,
});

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

export function createEngine(): Engine {
  const el = document.createElement("div"); // the map's own element: it moves from host to host, the map inside it stays
  el.className = "map-live";
  let map: MapLibre | undefined;
  let view: MapView | undefined;
  let width = 0;
  let drawn = false; // the first idle has come: the style and the first tiles work
  let moved = false; // the reader panned or zoomed since the last fit: a resize then leaves the view alone
  let fail: (() => void) | undefined; // ends the wait of the current show()
  let hover: string | undefined;
  const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12, className: "map-pop", maxWidth: "260px" });
  const scheme = matchMedia("(prefers-color-scheme: dark)");

  const style = (v: MapView) => styleFor(palette(), collection(v.spots), v.selected, width);
  const fit = (box: Box | undefined, animate: boolean) => {
    if (!map || !box) return;
    moved = false;
    map.fitBounds(bounds(box), {
      padding: paddingFor(width),
      maxZoom: FIT_MAX_ZOOM,
      linear: true,
      duration: 450,
      animate: animate && !still(),
    });
  };
  /** The words MapLibre took at its birth, when the next answer is in another language. */
  const localize = (t: Labels) => {
    const words = locale(t);
    const set = (sel: string, text: string, attr?: string) =>
      el
        .querySelectorAll(sel)
        .forEach((n) => (attr ? (n.setAttribute(attr, text), n.setAttribute("aria-label", text)) : (n.textContent = text)));
    set(".maplibregl-ctrl-zoom-in", words["NavigationControl.ZoomIn"], "title");
    set(".maplibregl-ctrl-zoom-out", words["NavigationControl.ZoomOut"], "title");
    set(".maplibregl-desktop-message", /Mac|iPhone|iPad/.test(navigator.platform) ? t.mapHintCmd : t.mapHintCtrl);
    set(".maplibregl-mobile-message", t.mapHintTouch);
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
  const setHover = (iata?: string) => {
    if (hover === iata) return;
    const there = !!map?.getSource(AIRPORTS);
    if (hover && there) map!.setFeatureState({ source: AIRPORTS, id: hover }, { hover: false });
    hover = iata;
    if (iata && there) map!.setFeatureState({ source: AIRPORTS, id: iata }, { hover: true });
  };
  /** Dark mode follows the system, like the page. The new style knows no hover: the ring is dropped first, or it could never be cleared. */
  const restyle = () => {
    if (!view || !map) return;
    setHover(undefined);
    popup.remove();
    map.setStyle(style(view), { diff: false });
  };
  const resized = new ResizeObserver(() => {
    const now = el.clientWidth;
    if (!map || !now || now === width) return;
    width = now;
    if (map.getLayer(DOTS)) for (const id of [DOTS, CHOSEN]) map.setPaintProperty(id, "circle-radius", radiusExpression(width) as never);
    if (!moved) fit(view?.views.home, false);
  });

  const create = (v: MapView) => {
    const m = new MapLibre({
      container: el,
      style: style(v),
      ...(v.views.home && { bounds: bounds(v.views.home), fitBoundsOptions: { padding: paddingFor(width), maxZoom: FIT_MAX_ZOOM } }),
      minZoom: 1,
      maxZoom: MAX_ZOOM,
      attributionControl: { compact: false }, // the OpenFreeMap / OpenMapTiles / OpenStreetMap credit stays open at every width
      cooperativeGestures: true, // the page scrolls past the map: zoom needs Ctrl or two fingers
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      locale: locale(v.t),
    });
    m.touchZoomRotate.disableRotation();
    m.keyboard.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.on("error", () => !drawn && fail?.()); // before the first full draw an error means no usable map; later a missed tile is only a gap
    m.on("mousemove", (e) => {
      const hit = pick(e.point, 2);
      const row = hit && view?.spots.find((s) => s.row.iata === hit.iata)?.row;
      setHover(row?.iata);
      m.getCanvas().style.cursor = row && view?.onSelect ? "pointer" : "";
      if (row && hit && view)
        popup
          .setLngLat(hit.at)
          .setDOMContent(card(row, view.t, view.action))
          .addTo(m);
      else popup.remove();
    });
    m.on("mouseout", () => {
      setHover(undefined);
      popup.remove();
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
      setHover(undefined); // on the airports of the last view, before they are replaced
      view = v;
      popup.remove();
      host.append(el);
      width = el.clientWidth;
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
          if (!width || !el.clientHeight) throw new Error("no room"); // a map of no size would report itself drawn
          if (!map) map = create(v);
          else {
            map.resize();
            map.getSource<GeoJSONSource>(AIRPORTS)?.setData(collection(v.spots));
            if (map.getLayer(CHOSEN)) map.setFilter(CHOSEN, chosenFilter(v.selected));
            if (map.getLayer(DOTS))
              for (const id of [DOTS, CHOSEN]) map.setPaintProperty(id, "circle-radius", radiusExpression(width) as never);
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
      if (from.spots !== v.spots) map.getSource<GeoJSONSource>(AIRPORTS)?.setData(collection(v.spots));
      if (from.selected !== v.selected && map.getLayer(CHOSEN)) map.setFilter(CHOSEN, chosenFilter(v.selected));
      if (from.views.home?.join() !== v.views.home?.join()) fit(v.views.home, true);
      if (from.t !== v.t) localize(v.t);
    },
    go: (box) => fit(box, true),
    release() {
      fail?.();
      popup.remove();
      el.remove();
    },
    dispose() {
      fail?.();
      scheme.removeEventListener("change", restyle);
      resized.disconnect();
      popup.remove();
      map?.remove();
      map = undefined;
      el.remove();
    },
  };
}
