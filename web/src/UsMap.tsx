import { useState } from "react";
import { OUTLINE } from "./usOutline";
import { GROUPS, groupOf } from "./mapGroups";
import type { Row } from "./types";

// A plain SVG map: Albers projections for the lower 48 and for Alaska and Hawaii insets. No map library, no tiles.
const W = 960, H = 600;
const rad = Math.PI / 180;

type Region = "lower48" | "alaska" | "hawaii";
// Conic projection: standard parallels, central meridian and latitude of each region. Output is unit-less.
const PARAMS: Record<Region, [number, number, number, number]> = { lower48: [29.5, 45.5, -96, 37.5], alaska: [55, 65, -154, 50], hawaii: [8, 18, -157, 3] };
// Where each region goes on the page (x, y, width, height).
const BOX: Record<Region, [number, number, number, number]> = { lower48: [10, 10, 940, 500], alaska: [10, 430, 190, 160], hawaii: [230, 520, 110, 70] };

function albers([p1, p2, lon0, lat0]: [number, number, number, number]) {
  const n = (Math.sin(p1 * rad) + Math.sin(p2 * rad)) / 2;
  const c = Math.cos(p1 * rad) ** 2 + 2 * n * Math.sin(p1 * rad);
  const rho = (lat: number) => Math.sqrt(c - 2 * n * Math.sin(lat * rad)) / n;
  return (lon: number, lat: number): [number, number] => {
    const t = n * (lon - lon0) * rad;
    return [rho(lat) * Math.sin(t), -(rho(lat0) - rho(lat) * Math.cos(t))];
  };
}

const parseRing = (s: string) => s.split(" ").map((p) => p.split(",").map(Number) as [number, number]);
const REGIONS = (Object.keys(PARAMS) as Region[]).map((name) => {
  const raw = albers(PARAMS[name]);
  const rings = OUTLINE[name].map(parseRing).map((r) => r.map(([lon, lat]) => raw(lon, lat)));
  const xs = rings.flat().map((p) => p[0]), ys = rings.flat().map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [bx, by, bw, bh] = BOX[name];
  const k = Math.min(bw / (x1 - x0), bh / (y1 - y0));
  const place = (p: [number, number]): [number, number] => [bx + (bw - k * (x1 - x0)) / 2 + k * (p[0] - x0), by + (bh - k * (y1 - y0)) / 2 + k * (p[1] - y0)];
  const d = rings.map((r) => "M" + r.map((p) => place(p).map((v) => v.toFixed(1)).join(",")).join("L") + "Z").join("");
  return { name, raw, place, d };
});

/** Page coordinates of a point, or undefined outside the map (Puerto Rico, Guam). */
function locate(lat: number, lon: number): [number, number] | undefined {
  const name: Region | undefined = lat > 51 && lon < -129 ? "alaska" : lat < 23 && lon < -154 && lon > -161 ? "hawaii" : lat > 24 && lat < 50 && lon > -126 && lon < -66 ? "lower48" : undefined;
  const r = REGIONS.find((x) => x.name === name);
  return r && r.place(r.raw(lon, lat));
}

const colorOf = (r: Row) => GROUPS.find((g) => g.id === groupOf(r))!.color;

export function UsMap({ rows, selected, onSelect }: { rows: Row[]; selected?: string; onSelect: (iata: string) => void }) {
  const [hover, setHover] = useState<string>();
  const dots = rows.flatMap((r) => { const at = r.lat !== undefined && r.lon !== undefined ? locate(r.lat, r.lon) : undefined; return at ? [{ row: r, at }] : []; });
  if (!dots.length) return null;
  const maxAdded = Math.max(1, ...dots.map((d) => d.row.addedBoardingsTo2035 ?? 0));
  const radius = (r: Row) => 3 + 11 * Math.sqrt(Math.max(0, r.addedBoardingsTo2035 ?? 0) / maxAdded);
  const tip = dots.find((d) => d.row.iata === hover);
  const label = (r: Row) => `${r.iata}: score ${r.score ?? "n/a"}, ${r.verdict}`;
  return (
    <figure style={{ margin: "8px 0" }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-labelledby="usmap-title usmap-desc" style={{ width: "100%", height: "auto", maxHeight: 520, background: "#f6f8fa", borderRadius: 6 }}>
        <title id="usmap-title">Map of the ranked airports</title>
        <desc id="usmap-desc">Each dot is an airport, coloured by verdict and sized by added boardings to 2035. Select a dot to open its score breakdown.</desc>
        {REGIONS.map((r) => <path key={r.name} d={r.d} fill="#e4e8ec" stroke="#b6bdc6" strokeWidth={1} />)}
        {dots.map(({ row, at }) => (
          <circle key={row.iata} cx={at[0]} cy={at[1]} r={radius(row)} fill={colorOf(row)} fillOpacity={0.85} stroke={row.iata === selected ? "#000" : "#fff"} strokeWidth={row.iata === selected ? 3 : 1}
            tabIndex={0} role="button" aria-label={label(row)} aria-pressed={row.iata === selected} style={{ cursor: "pointer" }}
            onClick={() => onSelect(row.iata)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(row.iata); } }}
            onMouseEnter={() => setHover(row.iata)} onMouseLeave={() => setHover(undefined)} onFocus={() => setHover(row.iata)} onBlur={() => setHover(undefined)} />
        ))}
        {tip && (
          <g pointerEvents="none" transform={`translate(${Math.min(tip.at[0] + 12, W - 250)},${Math.max(tip.at[1] - 40, 4)})`}>
            <rect width={240} height={36} rx={4} fill="#fff" stroke="#555" />
            <text x={8} y={15} fontSize={13} fontWeight={600}>{tip.row.iata}: score {tip.row.score ?? "n/a"}</text>
            <text x={8} y={30} fontSize={12}>{tip.row.verdict.slice(0, 38)}</text>
          </g>
        )}
      </svg>
      <figcaption style={{ fontSize: 12, display: "flex", gap: 12, flexWrap: "wrap" }}>
        {GROUPS.filter((g) => dots.some((d) => groupOf(d.row) === g.id)).map((g) => (
          <span key={g.id}><svg width={10} height={10} aria-hidden="true"><circle cx={5} cy={5} r={5} fill={g.color} /></svg> {g.label}</span>
        ))}
        <span>Dot size: added boardings to 2035</span>
      </figcaption>
    </figure>
  );
}
