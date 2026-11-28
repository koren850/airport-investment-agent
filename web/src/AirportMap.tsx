import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { labelsFor } from "./labels";
import { createHost, type MapClient, type MapView } from "./mapHost";
import { ALASKA, type Box, canGoLive, HAWAII, LOWER_48, mapMode, PUERTO_RICO, spotsOf, viewsOf } from "./mapView";
import { type MapProps, UsMap } from "./UsMap";

// The map of the page. The SVG map paints at once, as it always did. The live map (MapLibre GL JS on OpenFreeMap tiles) is fetched
// when the browser is idle or the map nears the viewport, draws itself behind the scenes, and fades in over the SVG when it is complete.
// No WebGL, an error, a slow network or `?map=svg`: the SVG map simply stays.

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

const live = mapMode(location.search) === "live";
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

export function AirportMap(props: MapProps) {
  const { rows, selected, onSelect, action } = props;
  const t = props.t ?? labelsFor("en");
  const id = useId();
  const [shown, setShown] = useState(false);
  const spots = useMemo(() => spotsOf(rows), [rows]);
  const views = useMemo(() => viewsOf(spots), [spots]);
  const view: MapView = { spots, views, selected, onSelect, t, action };
  const latest = useRef(view);
  latest.current = view;
  const client = useRef<MapClient>(undefined);
  const cover = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const takeFocus = useRef(false);

  // The host element appears with the SVG map (no airports with coordinates: no map at all) and registers itself.
  const mount = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const me: MapClient = {
      host: el,
      view: latest.current,
      shown: (on) => {
        // The live map leaves while the reader's focus is on it (a view button, the canvas): the focus goes to the SVG map that is back.
        if (!on && cover.current?.contains(document.activeElement)) refocus.current = true;
        // The live map arrives while the reader's focus is on the SVG map (a dot): the SVG map goes inert, so the focus goes to the live map.
        if (on && cover.current?.parentElement?.querySelector(".map-svg")?.contains(document.activeElement)) takeFocus.current = true;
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

  useEffect(() => {
    if (shown && takeFocus.current) cover.current?.querySelector<HTMLElement>("canvas")?.focus({ preventScroll: true });
    takeFocus.current = false;
    if (shown || !refocus.current) return;
    refocus.current = false;
    cover.current?.parentElement?.querySelector<HTMLElement>(".map-svg")?.focus({ preventScroll: true });
  }, [shown]);

  if (!live) return <UsMap {...props} />;
  const go = (box: Box | undefined) => client.current && box && host.go(client.current, box);
  const chips: [text: string, name: string | undefined, box: Box | undefined][] = views.national
    ? [
        [t.chipLower48, t.viewLower48, LOWER_48],
        ...(views.alaska ? [["AK", t.viewAlaska, ALASKA] as [string, string, Box]] : []),
        ...(views.hawaii ? [["HI", t.viewHawaii, HAWAII] as [string, string, Box]] : []),
        ...(views.puertoRico ? [["PR", t.viewPuertoRico, PUERTO_RICO] as [string, string, Box]] : []),
      ]
    : [[t.zoomIn, undefined, views.home]];
  return (
    <UsMap
      {...props}
      covered={shown}
      offLabel={t.offView}
      cover={
        <div
          ref={cover}
          className={shown ? "map-cover is-shown" : "map-cover"}
          inert={!shown}
          role="region"
          aria-label={props.title ?? t.mapTitle}
          aria-describedby={`${id}-desc`}
        >
          <div ref={mount} className="map-host" />
          <p id={`${id}-desc`} className="sr-only">
            {props.desc ?? t.mapDesc}
          </p>
          <div className="map-chips" role="group" aria-label={t.mapViews}>
            {chips.map(([text, name, box]) => (
              <button key={text} type="button" className="btn btn-sm" dir="auto" title={name} aria-label={name} onClick={() => go(box)}>
                {text}
              </button>
            ))}
          </div>
        </div>
      }
    />
  );
}
