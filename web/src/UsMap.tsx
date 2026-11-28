import { useEffect, useId, useMemo, useRef, useState } from "react";
import { GROUPS, groupFor, groupOf, offMap } from "./mapGroups";
import type { RankedRow } from "./types";
import { FULL_BOX, locate, MAP_HEIGHT, MAP_WIDTH, REGIONS, zoomBox } from "./usProjection";

const HIT_PX = 12; // radius of the touch target in screen pixels: 24 px across, the usual minimum
const HIT_PX_MOUSE = 9; // with a mouse, a smaller target keeps neighbouring dots apart

/** Dots on a plain SVG map. `onSelect` is given only when the rows can be opened; then the dots are buttons (Tab, Enter, Space) and the table buttons stay as well. */
export function UsMap({ rows, selected, onSelect }: { rows: RankedRow[]; selected?: string; onSelect?: (iata: string) => void }) {
  const id = useId();
  const [hover, setHover] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const [px, setPx] = useState(MAP_WIDTH); // rendered width of the map in screen pixels
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setPx(el.getBoundingClientRect().width || MAP_WIDTH));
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
  const unit = Math.max(box.w / px, box.h / (px * (MAP_HEIGHT / MAP_WIDTH))); // page units per screen pixel (the larger of the two, if the box is not the page shape)
  const grow = Math.sqrt(box.w / MAP_WIDTH); // dots grow a little as the map zooms, not as much as the map
  const hit = (px < 640 ? HIT_PX : HIT_PX_MOUSE) * unit;
  // big dots first so small ones stay visible on top of them. The order never depends on the selection, so Tab order stays put; the selected dot gets a highlight drawn last.
  const dots = located.map((d) => ({ ...d, r: base(d.row) * grow })).sort((a, b) => b.r - a.r);
  const chosen = dots.find((d) => d.row.iata === selected);
  if (!dots.length) return null;
  const missing = offMap(rows, locate);
  const tip = rows.find((r) => r.iata === hover);
  return (
    <figure className="map">
      <svg
        ref={svg}
        className="us-map"
        viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        role={onSelect ? "group" : "img"}
        aria-labelledby={`${id}-title ${id}-desc`}
      >
        <title id={`${id}-title`}>Map of the ranked airports</title>
        <desc id={`${id}-desc`}>
          Each dot is an airport, coloured by verdict and sized by added boardings to 2035. The table below lists the same airports.
        </desc>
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
              {...(onSelect
                ? {
                    tabIndex: 0,
                    role: "button",
                    "aria-label": `${row.iata}, score ${row.score ?? "n/a"}, ${groupFor(row).label}`,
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
      <p aria-live="polite" className="map-tip">
        {tip && (
          <>
            <strong>{tip.iata}</strong>: score {tip.score ?? "n/a"}, {groupFor(tip).label}
          </>
        )}
      </p>
      <figcaption className="legend">
        {GROUPS.filter((g) => dots.some((d) => groupOf(d.row) === g.id)).map((g) => (
          <span key={g.id}>
            <span className={`swatch swatch-${g.id}`} aria-hidden="true" />
            {g.label}
          </span>
        ))}
        <span>Dot size: added boardings to 2035</span>
        {zoomed && (
          <button type="button" className="btn btn-sm" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Zoom to these airports" : "Show all US"}
          </button>
        )}
      </figcaption>
      {missing.length > 0 && <p className="small muted">Not on the map: {missing.join(", ")}</p>}
    </figure>
  );
}
