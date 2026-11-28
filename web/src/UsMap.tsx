import { useId, useState } from "react";
import { GROUPS, groupFor, groupOf, offMap } from "./mapGroups";
import type { RankedRow } from "./types";
import { locate, MAP_HEIGHT, MAP_WIDTH, REGIONS } from "./usProjection";

const HIT_RADIUS = 12; // a dot is always at least this easy to hit, however small it is drawn

/** Dots on a plain SVG map. `onSelect` is given only when the rows can be opened; the table buttons are the keyboard way to a row. */
export function UsMap({ rows, selected, onSelect }: { rows: RankedRow[]; selected?: string; onSelect?: (iata: string) => void }) {
  const id = useId();
  const [hover, setHover] = useState<string>();
  const maxAdded = Math.max(1, ...rows.map((r) => r.addedBoardingsTo2035 ?? 0));
  const radius = (r: RankedRow) => 3 + 11 * Math.sqrt(Math.max(0, r.addedBoardingsTo2035 ?? 0) / maxAdded);
  // big dots first so small ones stay visible on top of them; the selected one last
  const dots = rows
    .flatMap((r) => { const at = r.lat !== undefined && r.lon !== undefined ? locate(r.lat, r.lon) : undefined; return at ? [{ row: r, at, r: radius(r) }] : []; })
    .sort((a, b) => Number(a.row.iata === selected) - Number(b.row.iata === selected) || b.r - a.r);
  if (!dots.length) return null;
  const missing = offMap(rows, locate);
  const tip = rows.find((r) => r.iata === hover);
  return (
    <figure style={{ margin: "8px 0" }}>
      <svg viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="img" aria-labelledby={`${id}-title ${id}-desc`} style={{ width: "100%", height: "auto", maxHeight: 520, background: "#f6f8fa", borderRadius: 6 }}>
        <title id={`${id}-title`}>Map of the ranked airports</title>
        <desc id={`${id}-desc`}>Each dot is an airport, coloured by verdict and sized by added boardings to 2035. The table below lists the same airports.</desc>
        {REGIONS.map((region) => <path key={region.name} d={region.d} fill="#e4e8ec" stroke="#b6bdc6" strokeWidth={1} />)}
        {dots.map(({ row, at, r }) => (
          <g key={row.iata} style={{ cursor: onSelect ? "pointer" : undefined }} onClick={() => onSelect?.(row.iata)} onMouseEnter={() => setHover(row.iata)} onMouseLeave={() => setHover(undefined)}>
            <circle cx={at[0]} cy={at[1]} r={Math.max(r, HIT_RADIUS)} fill="transparent" />
            <circle cx={at[0]} cy={at[1]} r={r} fill={groupFor(row).color} fillOpacity={0.85} stroke={row.iata === selected ? "#000" : "#fff"} strokeWidth={row.iata === selected ? 3 : 1} pointerEvents="none" />
          </g>
        ))}
      </svg>
      <p aria-live="polite" style={{ fontSize: 13, margin: "4px 0", minHeight: "1.4em" }}>
        {tip && <><strong>{tip.iata}</strong>: score {tip.score ?? "n/a"}, {groupFor(tip).label}</>}
      </p>
      <figcaption style={{ fontSize: 12, display: "flex", gap: 12, flexWrap: "wrap" }}>
        {GROUPS.filter((g) => dots.some((d) => groupOf(d.row) === g.id)).map((g) => (
          <span key={g.id}><svg width={10} height={10} aria-hidden="true"><circle cx={5} cy={5} r={5} fill={g.color} /></svg> {g.label}</span>
        ))}
        <span>Dot size: added boardings to 2035</span>
      </figcaption>
      {missing.length > 0 && <p style={{ fontSize: 12, margin: "4px 0" }}>Not on the map: {missing.join(", ")}</p>}
    </figure>
  );
}
