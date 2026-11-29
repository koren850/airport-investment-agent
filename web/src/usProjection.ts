import { OUTLINE } from "./usOutline.js";
import BOUNDS from "./usRegions.json" with { type: "json" };

// Albers projections for the lower 48 and for Alaska and Hawaii insets, placed on a 960 x 600 page. No map library.
export const MAP_WIDTH = 960;
export const MAP_HEIGHT = 600;
const rad = Math.PI / 180;

/** The parts the SVG map draws, each with its own projection: lower48, alaska, hawaii. */
export type Region = keyof typeof BOUNDS;
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Conic {
  parallel1: number;
  parallel2: number;
  lon0: number;
  lat0: number;
}

// Conic projection of each region: standard parallels, central meridian and latitude.
const CONIC: Record<Region, Conic> = {
  lower48: { parallel1: 29.5, parallel2: 45.5, lon0: -96, lat0: 37.5 },
  alaska: { parallel1: 55, parallel2: 65, lon0: -154, lat0: 50 },
  hawaii: { parallel1: 8, parallel2: 18, lon0: -157, lat0: 3 },
};
// Where each region goes on the page.
const BOX: Record<Region, Box> = {
  lower48: { x: 10, y: 10, w: 940, h: 500 },
  alaska: { x: 10, y: 430, w: 190, h: 160 },
  hawaii: { x: 230, y: 520, w: 110, h: 70 },
};

type Point = [number, number];

/** An Albers equal-area conic projection: degrees in, unscaled x and y out, with y growing downwards as on a page. */
function albers({ parallel1, parallel2, lon0, lat0 }: Conic) {
  const n = (Math.sin(parallel1 * rad) + Math.sin(parallel2 * rad)) / 2;
  const c = Math.cos(parallel1 * rad) ** 2 + 2 * n * Math.sin(parallel1 * rad);
  const rho = (lat: number) => Math.sqrt(c - 2 * n * Math.sin(lat * rad)) / n;
  return (lon: number, lat: number): Point => {
    const t = n * (lon - lon0) * rad;
    return [rho(lat) * Math.sin(t), -(rho(lat0) - rho(lat) * Math.cos(t))];
  };
}

/** Scale and offset that fit projected points with these extents into a box, centred and keeping the shape. */
function fitToBox(ext: { x0: number; x1: number; y0: number; y1: number }, box: Box) {
  const k = Math.min(box.w / (ext.x1 - ext.x0), box.h / (ext.y1 - ext.y0));
  return { k, ox: box.x + (box.w - k * (ext.x1 - ext.x0)) / 2 - k * ext.x0, oy: box.y + (box.h - k * (ext.y1 - ext.y0)) / 2 - k * ext.y0 };
}

const parseRing = (s: string) => s.split(" ").map((p) => p.split(",").map(Number) as Point);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Each region ready to draw: its projection, `place` (a projected point to page coordinates, kept inside the region's box) and its outline as an SVG path. */
export const REGIONS = (Object.keys(CONIC) as Region[]).map((name) => {
  const project = albers(CONIC[name]);
  const rings = OUTLINE[name].map(parseRing).map((r) => r.map(([lon, lat]) => project(lon, lat)));
  const xs = rings.flat().map((p) => p[0]),
    ys = rings.flat().map((p) => p[1]);
  const { k, ox, oy } = fitToBox({ x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }, BOX[name]);
  const box = BOX[name];
  // a point that falls just outside the outline's extent (a far island) still stays inside the region's box
  const place = (p: Point): Point => [clamp(ox + k * p[0], box.x, box.x + box.w), clamp(oy + k * p[1], box.y, box.y + box.h)];
  const d = rings
    .map(
      (r) =>
        "M" +
        r
          .map((p) =>
            place(p)
              .map((v) => v.toFixed(1))
              .join(","),
          )
          .join("L") +
        "Z",
    )
    .join("");
  return { name, project, place, d };
});

const inside = (b: (typeof BOUNDS)[Region], lat: number, lon: number) =>
  lat >= b.latMin && lat <= b.latMax && lon >= b.lonMin && lon <= b.lonMax;

/** Page coordinates of a point, or undefined outside the three regions (Puerto Rico, Guam). */
export function locate(lat: number, lon: number): Point | undefined {
  const name = (Object.keys(BOUNDS) as Region[]).find((r) => inside(BOUNDS[r], lat, lon));
  const r = REGIONS.find((x) => x.name === name);
  return r && r.place(r.project(lon, lat));
}

/** A part of the page, as an SVG viewBox. */
export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Whether two boxes are the same numbers (a new object of the same values is not a new view). */
export const sameBox = (a: ViewBox, b: ViewBox): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
/** The whole page: the view of the country. */
export const FULL_BOX: ViewBox = { x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT };

/**
 * The part of the page to show: the bounding box of the points plus padding, with the page's aspect ratio, never smaller than `minWidth` (one airport must not fill the screen) and moved inside the page.
 * Returns the whole page when there is no point or the box would cover more than `maxShare` of the width (zooming would gain nothing).
 */
export function zoomBox(
  points: Point[],
  { pad = 0.2, minWidth = 220, maxShare = 0.75 }: { pad?: number; minWidth?: number; maxShare?: number } = {},
): ViewBox {
  if (!points.length) return FULL_BOX;
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  const ratio = MAP_HEIGHT / MAP_WIDTH;
  // width that holds the box plus padding on both sides, in both directions
  const w = Math.max(minWidth, (x1 - x0) * (1 + 2 * pad), ((y1 - y0) * (1 + 2 * pad)) / ratio);
  if (w > MAP_WIDTH * maxShare) return FULL_BOX;
  const h = w * ratio;
  const x = clamp((x0 + x1) / 2 - w / 2, 0, MAP_WIDTH - w);
  const y = clamp((y0 + y1) / 2 - h / 2, 0, MAP_HEIGHT - h);
  return { x, y, w, h };
}
