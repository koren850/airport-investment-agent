import type { FeatureCollection } from "geojson";
import { groupOf } from "./mapGroups.js";
import type { RankedRow } from "./types.js";

// What the live map (MapLibre) shows, as plain functions: which airports, which view, how big a dot, and when the SVG map stays instead.
// Nothing here touches MapLibre or the DOM, so the tests run it as it is.

export type Box = [west: number, south: number, east: number, north: number];
export const LOWER_48: Box = [-124.8, 24.4, -66.9, 49.4];
export const ALASKA: Box = [-170, 53, -129.5, 71.5];
export const HAWAII: Box = [-160.6, 18.6, -154.5, 22.5];
export const PUERTO_RICO: Box = [-67.6, 17.5, -64.4, 18.7]; // with the US Virgin Islands

export const MAX_ZOOM = 10; // a metro area; closer is of no use for airports and only fetches more tiles
export const FIT_MAX_ZOOM = 7; // a fit never goes closer than a state, even for one airport
export const LOAD_TIMEOUT_MS = 4000; // no map after this long: the SVG map stays

export interface Spot {
  row: RankedRow;
  lat: number;
  lon: number;
}
export const spotsOf = (rows: RankedRow[]): Spot[] =>
  rows.flatMap((row) => (row.lat !== undefined && row.lon !== undefined ? [{ row, lat: row.lat, lon: row.lon }] : []));

const inside = (b: Box, s: Spot) => s.lon >= b[0] && s.lon <= b[2] && s.lat >= b[1] && s.lat <= b[3];
/** East of the date line (Guam, Saipan) counts as far west, so a box around US airports spans the Pacific and not the whole globe. */
const westward = (lon: number) => (lon > 0 ? lon - 360 : lon);

/** The smallest box around the airports. */
export function boxOf(spots: Spot[]): Box | undefined {
  if (!spots.length) return undefined;
  const lons = spots.map((s) => westward(s.lon));
  const lats = spots.map((s) => s.lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

export interface Views {
  /** Where the map opens, and where it returns when the airports change. */
  home: Box | undefined;
  /** A country-wide set: it opens on the lower 48, and Alaska, Hawaii and Puerto Rico are one button away. */
  national: boolean;
  alaska: boolean;
  hawaii: boolean;
  puertoRico: boolean;
}
const NATIONAL_FROM = 20; // this many airports in the lower 48, with others outside it, make a country-wide set

/** A national set opens on the lower 48 (Mercator would give most of the frame to the Pacific otherwise); an answer opens on its own airports. */
export function viewsOf(spots: Spot[]): Views {
  const lower = spots.filter((s) => inside(LOWER_48, s)).length;
  const national = lower >= NATIONAL_FROM && lower < spots.length;
  const has = (b: Box) => national && spots.some((s) => inside(b, s));
  return { home: national ? LOWER_48 : boxOf(spots), national, alaska: has(ALASKA), hawaii: has(HAWAII), puertoRico: has(PUERTO_RICO) };
}

const TWO_ROW_CREDIT = 300; // under this width (a 320 px phone) the credit line itself takes two rows
const STACKED = 520; // under this width the view buttons sit above the credit line, not beside it (the container query in styles.css)
const NARROW = 420; // under this width the credit line and the view buttons do not fit on one row
/**
 * Room around a fit, in pixels: a dot on the edge stays whole, and the view buttons sit at the bottom left and the credit at the bottom right,
 * on two rows when the map is narrow. A narrow map is a phone: its buttons are 44 px (styles.css), so the view buttons need more room below
 * and the zoom buttons a column on the right, or a dot would lie under them.
 */
export function paddingFor(width: number) {
  if (width < TWO_ROW_CREDIT) return { top: 18, left: 18, right: 62, bottom: 86 };
  if (width < NARROW) return { top: 18, left: 18, right: 62, bottom: 72 };
  return { top: 18, left: 18, right: 18, bottom: width < STACKED ? 52 : 40 };
}

/** The radius of a dot before any scaling, as on the SVG map: the square root of the added boardings, so the area follows the number. */
export const dotRadius = (added: number | undefined, maxAdded: number) =>
  3 + 11 * Math.sqrt(Math.max(0, added ?? 0) / Math.max(1, maxAdded));

const SVG_WIDTH = 960; // the SVG map draws those radii on a page this wide
/** Dots shrink with the map, as they do on the SVG, but not below what a finger or an eye can find. */
export const radiusScale = (width: number) => Math.min(1, Math.max(0.42, width / SVG_WIDTH));

const ZOOM_0 = 3.3; // the zoom of the lower 48 on a map half a desktop wide: there a dot is the size the SVG map gives it
const GROWTH = 2 ** 0.25; // per zoom level: dots grow as the map zooms in, far less than the map does
const MIN_RADIUS = 1.5;
/** The radius on screen, in pixels. `radiusExpression` says the same to MapLibre; the tests hold the two together. */
export const radiusAt = (r: number, zoom: number, width: number) =>
  Math.max(MIN_RADIUS, r * radiusScale(width) * GROWTH ** (zoom - ZOOM_0));
export function radiusExpression(width: number): unknown[] {
  const at = (zoom: number) => ["max", MIN_RADIUS, ["*", ["get", "r"], radiusScale(width) * GROWTH ** (zoom - ZOOM_0)]];
  return ["interpolate", ["exponential", GROWTH], ["zoom"], 0, at(0), MAX_ZOOM, at(MAX_ZOOM)];
}

/** The airports as GeoJSON. Big dots first, so the small ones are drawn on top of them. */
export function collection(spots: Spot[]): FeatureCollection {
  const maxAdded = Math.max(1, ...spots.map((s) => s.row.addedBoardingsTo2035 ?? 0));
  return {
    type: "FeatureCollection",
    features: spots
      .map(({ row, lat, lon }) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [lon, lat] },
        properties: { iata: row.iata, group: groupOf(row), r: dotRadius(row.addedBoardingsTo2035, maxAdded) },
      }))
      .sort((a, b) => b.properties.r - a.properties.r),
  };
}

export type MapMode = "live" | "svg";
/** `?map=svg` keeps the SVG map: a switch for a demo on a bad network, and for comparing the two. */
export const mapMode = (search: string): MapMode => (new URLSearchParams(search).get("map") === "svg" ? "svg" : "live");

/** Whether the live map is tried at all. */
export const canGoLive = (o: { mode: MapMode; webgl: boolean }) => o.mode === "live" && o.webgl;

/**
 * What to do while the live map loads behind the SVG map: show it once it has drawn everything (its first `idle`),
 * give up on an error (the style, a tile, lost WebGL) or when the time is up, and wait otherwise.
 */
export function loadOutcome(o: { idle: boolean; error: boolean; elapsedMs: number }): "show" | "fallback" | "wait" {
  if (o.error) return "fallback";
  if (o.idle) return "show";
  return o.elapsedMs >= LOAD_TIMEOUT_MS ? "fallback" : "wait";
}
