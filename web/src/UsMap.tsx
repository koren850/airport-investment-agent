// The SVG map of the United States: the first paint of the map pane and its fallback. AirportMap.tsx lays the live map over it.
import { type MouseEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Labels } from "./labels";
import { hover } from "./links";
import { groupOf, offMap } from "./mapGroups";
import { dotRadius } from "./mapView";
import type { RankedRow } from "./types";
import { locate, MAP_HEIGHT, MAP_WIDTH, REGIONS, sameBox, type ViewBox, zoomBox } from "./usProjection";

const HIT_PX = 12; // radius of the touch target in screen pixels: 24 px across, the usual minimum
const HIT_PX_MOUSE = 9; // with a mouse, a smaller target keeps neighbouring dots apart
const GLIDE_MS = 520;

/** What the SVG map draws: the airports, which of them the answer marks and frames, and the one whose card is open. */
export interface MapProps {
  rows: RankedRow[];
  /** The airports of the answer on show: larger, ringed and named; the others step back. */
  focus: readonly string[];
  /** The airports the view frames (the SVG map zooms to them); none is the whole country. */
  frame: readonly string[];
  /** The airport whose card is open. */
  selected?: string;
  onSelect: (iata: string) => void;
  t: Labels;
}
/** The live map over the SVG map (AirportMap.tsx). */
interface Cover {
  /** Laid over the SVG, in the same box: the page does not move when it appears. */
  cover?: ReactNode;
  /** The cover is on screen: the SVG under it is out of reach. */
  covered?: boolean;
}

const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
/** A box as the text of an SVG viewBox attribute. */
const boxText = (b: ViewBox) => `${b.x.toFixed(1)} ${b.y.toFixed(1)} ${b.w.toFixed(1)} ${b.h.toFixed(1)}`;

/**
 * The SVG map of the map pane: what paints first, and what stays when the live map cannot be used (`?map=svg`, no WebGL, no network).
 * It is one image for the keyboard and for screen readers (hundreds of dots are no way to pick an airport: the lists and tables are);
 * the dots answer to the pointer. A hover is written straight to the few elements it touches, never through a render of the dots.
 */
export function UsMap({ rows, focus, frame, selected, onSelect, t, cover, covered }: MapProps & Cover) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const [size, setSize] = useState({ w: MAP_WIDTH, h: MAP_HEIGHT }); // the drawn size in screen pixels
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const located = useMemo(
    () =>
      rows.flatMap((r) => {
        const at = r.lat !== undefined && r.lon !== undefined ? locate(r.lat, r.lon) : undefined;
        return at ? [{ row: r, at }] : [];
      }),
    [rows],
  );
  const box = useMemo(() => {
    const framed = new Set(frame);
    return zoomBox(located.filter((d) => framed.has(d.row.iata)).map((d) => d.at));
  }, [located, frame]);

  // The view glides from box to box: the viewBox attribute is written frame by frame, outside React.
  const at = useRef(box);
  useEffect(() => {
    const el = svg.current;
    const from = at.current;
    if (!el || from === box) return;
    if (sameBox(from, box)) {
      at.current = box;
      return;
    }
    if (calm() || typeof requestAnimationFrame !== "function") {
      at.current = box;
      el.setAttribute("viewBox", boxText(box));
      return;
    }
    const started = performance.now();
    let frameId = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - started) / GLIDE_MS);
      const e = 1 - (1 - p) ** 3;
      const mid = (a: number, b: number) => a + (b - a) * e;
      at.current = { x: mid(from.x, box.x), y: mid(from.y, box.y), w: mid(from.w, box.w), h: mid(from.h, box.h) };
      el.setAttribute("viewBox", boxText(at.current));
      if (p < 1) frameId = requestAnimationFrame(step);
      else at.current = box;
    };
    frameId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameId);
  }, [box]);

  const unit = Math.max(box.w / size.w, box.h / size.h); // page units per screen pixel (the larger of the two: the drawing fits its box both ways)
  const grow = Math.sqrt(box.w / MAP_WIDTH); // dots grow a little as the map zooms, not as much as the map
  const hit = (size.w < 640 ? HIT_PX : HIT_PX_MOUSE) * unit;
  const marked = useMemo(() => new Set(focus), [focus]);
  // big dots first so small ones stay visible on top of them
  const dots = useMemo(() => {
    const maxAdded = Math.max(1, ...rows.map((r) => r.addedBoardingsTo2035 ?? 0));
    return located
      .map((d) => {
        const f = marked.has(d.row.iata);
        const r = dotRadius(d.row.addedBoardingsTo2035, maxAdded) * grow;
        return { ...d, f, r: f ? Math.max(6.5 * unit, r * 1.2) : r };
      })
      .sort((a, b) => b.r - a.r);
  }, [located, rows, marked, grow, unit]);
  const chosen = dots.find((d) => d.row.iata === selected);
  const missing = useMemo(() => offMap(rows, locate).filter((code) => marked.has(code)), [rows, marked]);

  // The hovered airport, from this map or from a row next to it: one shared ring moves to its dot.
  useEffect(() => {
    const show = () => {
      const el = ring.current;
      if (!el) return;
      const d = dots.find((x) => x.row.iata === hover.get()?.iata);
      el.style.display = d ? "" : "none";
      if (!d) return;
      el.setAttribute("cx", String(d.at[0]));
      el.setAttribute("cy", String(d.at[1]));
      el.setAttribute("r", String(d.r + 5 * unit));
    };
    show();
    return hover.subscribe(show);
  }, [dots, unit]);

  const codeAt = (e: MouseEvent) => (e.target as Element).closest?.("[data-iata]")?.getAttribute("data-iata") ?? undefined;
  return (
    <div className={covered ? "map-frame is-covered" : "map-frame"}>
      <div className="map-svg" inert={covered} tabIndex={-1}>
        <svg
          ref={svg}
          className="us-map"
          viewBox={boxText(at.current)}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-labelledby={`${id}-title ${id}-desc`}
          onMouseOver={(e) => {
            const iata = codeAt(e);
            hover.set(iata ? { iata, from: "map" } : undefined);
          }}
          onMouseLeave={() => hover.set(undefined)}
          onClick={(e) => {
            const iata = codeAt(e);
            if (iata) onSelect(iata);
          }}
        >
          <title id={`${id}-title`}>{t.mapTitle}</title>
          <desc id={`${id}-desc`}>{t.mapDesc}</desc>
          {REGIONS.map((region) => (
            <path key={region.name} className="map-land" d={region.d} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {dots.map(({ row, at: p, r, f }) => (
            <g key={row.iata} data-iata={row.iata} className={f ? "map-dot is-focus" : marked.size ? "map-dot is-dim" : "map-dot"}>
              <circle cx={p[0]} cy={p[1]} r={Math.max(r, hit)} fill="transparent" />
              <circle
                className={`dot dot-${groupOf(row)}`}
                cx={p[0]}
                cy={p[1]}
                r={r}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              {f && (
                <circle
                  className="focus-ring"
                  cx={p[0]}
                  cy={p[1]}
                  r={r + 4 * unit}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              )}
            </g>
          ))}
          {dots
            .filter((d) => d.f)
            .map(({ row, at: p, r }) => (
              <text key={row.iata} className="map-code" x={p[0]} y={p[1] + r + 15 * unit} fontSize={11.5 * unit} strokeWidth={3 * unit}>
                {row.iata}
              </text>
            ))}
          {chosen && (
            <circle
              cx={chosen.at[0]}
              cy={chosen.at[1]}
              r={chosen.r}
              className={`map-chosen dot-${groupOf(chosen.row)}`}
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}
          <circle
            ref={ring}
            className="map-hover-ring"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
            style={{ display: "none" }}
          />
        </svg>
        {!covered && <SvgTip rows={rows} t={t} />}
        {!covered && missing.length > 0 && (
          <p className="map-off">
            {t.offMap} <bdi>{missing.join(", ")}</bdi>
          </p>
        )}
      </div>
      {cover}
    </div>
  );
}

/** The card of the hovered airport on the SVG map (the live map has its own popup). It alone is drawn again when the hover changes. */
function SvgTip({ rows, t }: { rows: RankedRow[]; t: Labels }) {
  const now = useSyncExternalStore(hover.subscribe, hover.get);
  const tip = useRef<HTMLDivElement>(null);
  const row = now && rows.find((r) => r.iata === now.iata);
  useEffect(() => {
    const el = tip.current;
    const frame = el?.parentElement;
    const dot = row && frame?.querySelector(`[data-iata="${CSS.escape(row.iata)}"] .dot`);
    if (!el || !frame || !dot) return;
    const d = dot.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    const x = Math.min(Math.max(d.left + d.width / 2 - f.left, 110), Math.max(110, f.width - 110));
    const above = d.top - f.top > 96;
    el.style.left = `${x}px`;
    el.style.top = `${above ? d.top - f.top - 10 : d.bottom - f.top + 10}px`;
    el.style.transform = `translate(-50%, ${above ? "-100%" : "0"})`;
  });
  if (!row) return null;
  return (
    <div ref={tip} className="map-tip" role="status">
      <strong>
        <bdi>{row.iata}</bdi>
      </strong>
      {row.name && <span className="map-pop-soft">{row.name}</span>}
      <span>
        {t.score} {row.score ?? t.na} · {t.groups[groupOf(row)]}
      </span>
      {row.classRank && row.classSize && (
        <span className="map-pop-small">
          {t.hubs[row.hub] ?? row.hub}: {t.rankOf(row.classRank, row.classSize)}
        </span>
      )}
    </div>
  );
}
