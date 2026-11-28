import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Labels, labelsFor } from "./labels";
import { GROUPS, groupOf, offMap } from "./mapGroups";
import type { RankedRow } from "./types";
import { FULL_BOX, locate, MAP_HEIGHT, MAP_WIDTH, REGIONS, zoomBox } from "./usProjection";

const HIT_PX = 12; // radius of the touch target in screen pixels: 24 px across, the usual minimum
const HIT_PX_MOUSE = 9; // with a mouse, a smaller target keeps neighbouring dots apart

export interface MapProps {
  rows: RankedRow[];
  selected?: string;
  onSelect?: (iata: string) => void;
  /** The fixed words, in the answer's language. */
  t?: Labels;
  /**
   * What a click on a dot does, when it does not open a row of a table below ("Ask about"). The map is then one image for the keyboard and
   * for screen readers (hundreds of dots are no way to pick an airport): the dots answer to the pointer only, and the page offers the action elsewhere.
   */
  action?: string;
  /** The name of the map, when it is not the map of a ranking. */
  title?: string;
  /** The text alternative of the map, when the default ("the table below lists the same airports") is not true. */
  desc?: string;
}
/** The live map over the SVG map (AirportMap.tsx). */
interface Cover {
  /** Laid over the SVG, in the same box: the page does not move when it appears. */
  cover?: ReactNode;
  /** The cover is on screen: the SVG under it is out of reach, and so are the controls that belong to the SVG only. */
  covered?: boolean;
  /** The words before the airports the SVG leaves out, when "not on the map" is only true of the SVG. */
  offLabel?: string;
}

/** Dots on a plain SVG map. `onSelect` is given only when the rows can be opened; then the dots are buttons (Tab, Enter, Space) and the table buttons stay as well. */
export function UsMap({ rows, selected, onSelect, t = labelsFor("en"), action, title, desc, cover, covered, offLabel }: MapProps & Cover) {
  const id = useId();
  const [hover, setHover] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const [px, setPx] = useState(MAP_WIDTH); // rendered width of the map in screen pixels
  const [pxHigh, setPxHigh] = useState(MAP_HEIGHT); // and its height: a box that is not the map's own shape (a small phone) is filled by height
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setPx(r.width || MAP_WIDTH);
      setPxHigh(r.height || (r.width || MAP_WIDTH) * (MAP_HEIGHT / MAP_WIDTH));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxAdded = Math.max(1, ...rows.map((r) => r.addedBoardingsTo2035 ?? 0));
  const base = (r: RankedRow) => 3 + 11 * Math.sqrt(Math.max(0, r.addedBoardingsTo2035 ?? 0) / maxAdded);
  const located = useMemo(
    () =>
      rows.flatMap((r) => {
        const at = r.lat !== undefined && r.lon !== undefined ? locate(r.lat, r.lon) : undefined;
        return at ? [{ row: r, at }] : [];
      }),
    [rows],
  );
  // When every airport sits in a small area (New England), zoom to it; the toggle goes back to the whole country.
  const fit = useMemo(() => zoomBox(located.map((d) => d.at)), [located]);
  const zoomed = fit !== FULL_BOX;
  const box = zoomed && !showAll ? fit : FULL_BOX;
  const unit = Math.max(box.w / px, box.h / pxHigh); // page units per screen pixel (the larger of the two: the drawing fits its box both ways)
  const grow = Math.sqrt(box.w / MAP_WIDTH); // dots grow a little as the map zooms, not as much as the map
  const hit = (px < 640 ? HIT_PX : HIT_PX_MOUSE) * unit;
  // big dots first so small ones stay visible on top of them. The order never depends on the selection, so Tab order stays put; the selected dot gets a highlight drawn last.
  const dots = located.map((d) => ({ ...d, r: base(d.row) * grow })).sort((a, b) => b.r - a.r);
  const chosen = dots.find((d) => d.row.iata === selected);
  if (!dots.length) return null;
  const buttons = onSelect !== undefined && !action; // the dots are buttons of their own
  const missing = offMap(rows, locate);
  const tip = rows.find((r) => r.iata === hover);
  return (
    <figure className={covered ? "map is-covered" : "map"}>
      <div className={cover ? "map-frame has-live" : "map-frame"}>
        <div className="map-svg" inert={covered} tabIndex={-1}>
          <svg
            ref={svg}
            className="us-map"
            viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
            role={buttons ? "group" : "img"}
            aria-labelledby={`${id}-title ${id}-desc`}
          >
            <title id={`${id}-title`}>{title ?? t.mapTitle}</title>
            <desc id={`${id}-desc`}>{desc ?? t.mapDesc}</desc>
            {REGIONS.map((region) => (
              <path key={region.name} className="map-land" d={region.d} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {dots.map(({ row, at, r }) => {
              const open = () => onSelect?.(row.iata);
              return (
                <g
                  key={row.iata}
                  className={onSelect ? "map-dot map-dot-open" : "map-dot"}
                  onClick={open}
                  onMouseEnter={() => setHover(row.iata)}
                  onMouseLeave={() => setHover(undefined)}
                  aria-hidden={buttons ? undefined : true}
                  {...(buttons
                    ? {
                        tabIndex: 0,
                        role: "button",
                        "aria-label": `${row.iata}, ${t.score} ${row.score ?? t.na}, ${t.groups[groupOf(row)]}`,
                        "aria-pressed": row.iata === selected,
                        onFocus: () => setHover(row.iata),
                        onBlur: () => setHover(undefined),
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            open();
                          }
                        },
                      }
                    : {})}
                >
                  <circle cx={at[0]} cy={at[1]} r={Math.max(r, hit)} fill="transparent" />
                  <circle
                    className={`dot dot-${groupOf(row)}`}
                    cx={at[0]}
                    cy={at[1]}
                    r={r}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                  <circle className="ring" cx={at[0]} cy={at[1]} r={r + 4 * unit} vectorEffect="non-scaling-stroke" pointerEvents="none" />
                </g>
              );
            })}
            {chosen && (
              <circle
                cx={chosen.at[0]}
                cy={chosen.at[1]}
                r={chosen.r}
                className={`map-chosen dot-${groupOf(chosen.row)}`}
                strokeWidth={3}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
                aria-hidden="true"
              />
            )}
          </svg>
        </div>
        {cover}
      </div>
      <p aria-live="polite" className="map-tip">
        {tip && (
          <>
            <strong>
              <bdi>{tip.iata}</bdi>
            </strong>{" "}
            <bdi>{tip.name}</bdi>: {t.score} {tip.score ?? t.na}, {t.groups[groupOf(tip)]}
            {action && ` - ${action.toLowerCase()} ${tip.iata}`}
          </>
        )}
      </p>
      <figcaption className="legend">
        {GROUPS.filter((g) => dots.some((d) => groupOf(d.row) === g.id)).map((g) => (
          <span key={g.id}>
            <span className={`swatch swatch-${g.id}`} aria-hidden="true" />
            {t.groups[g.id]}
          </span>
        ))}
        <span>{t.dotSize}</span>
        {zoomed && (
          <button type="button" className="btn btn-sm map-svg-only" onClick={() => setShowAll(!showAll)}>
            {showAll ? t.zoomIn : t.zoomOut}
          </button>
        )}
      </figcaption>
      {missing.length > 0 && (
        <p className="small muted">
          {offLabel ?? t.offMap} <bdi>{missing.join(", ")}</bdi>
        </p>
      )}
    </figure>
  );
}
