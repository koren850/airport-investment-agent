import type { FeatureCollection } from "geojson";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { GROUPS } from "./mapGroups.js";
import { MAX_ZOOM, radiusExpression } from "./mapView.js";

// The style of the live map: ours, not OpenFreeMap's. It is drawn in the page's own colours (the land and water of the SVG map),
// it has no sprite, and its labels use one font in Latin script. From OpenFreeMap come the tile index, the tiles and one glyph file.

export const TILES = "https://tiles.openfreemap.org/planet"; // TileJSON: it names the current tile set and carries the credit line
/** Where the label font comes from. */
export const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
/** The id of the airports source; the ids below are its layers. The engine uses them to update the data, the filter and the radii. */
export const AIRPORTS = "airports";
export const DOTS = "airport-dots";
export const CHOSEN = "airport-chosen";
export const RINGS = "airport-rings"; // the airports of the answer on show: a ring around each
export const CODES = "airport-codes"; // and its code next to it
// The expressions are put together here, so the layers are cast to MapLibre's types; test/web/livemap.test.ts runs MapLibre's own validator on the result.
const FONT = ["Noto Sans Regular"];
// English or romanised names only: a name in another script would fetch a glyph file of its own.
const NAME = ["coalesce", ["get", "name:en"], ["get", "name:latin"]];

/** The colours, read from the page's CSS tokens (light or dark). */
export interface Palette {
  land: string;
  accent: string;
  water: string;
  line: string;
  text: string;
  textSoft: string;
  dotStroke: string;
  groups: Record<string, string>;
}

/** A layer of place names from the base tiles: `filter` picks the places, `o` gives the zoom range, the size and the tone. */
const label = (id: string, filter: unknown, p: Palette, o: { min?: number; max?: number; size: number; soft?: boolean; caps?: boolean }) =>
  ({
    id,
    type: "symbol",
    source: "base",
    "source-layer": "place",
    filter,
    ...(o.min !== undefined && { minzoom: o.min }),
    ...(o.max !== undefined && { maxzoom: o.max }),
    layout: {
      "text-field": NAME,
      "text-font": FONT,
      "text-size": o.size,
      "text-max-width": 8,
      "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
      ...(o.caps && { "text-transform": "uppercase", "text-letter-spacing": 0.12 }),
    },
    paint: { "text-color": o.soft ? p.textSoft : p.text, "text-halo-color": p.land, "text-halo-width": 1.2 },
  }) as unknown as LayerSpecification;

/** The whole style: the quiet base map, then the airports, then the place names on top so a dot never hides a city's name. */
export function styleFor(p: Palette, airports: FeatureCollection, selected: string | undefined, width: number): StyleSpecification {
  const dim = ["==", ["get", "dim"], 1];
  const marked = ["==", ["get", "f"], 1];
  const colour = ["match", ["get", "group"], ...GROUPS.flatMap((g) => [g.id, p.groups[g.id]]), p.groups.other];
  const radius = radiusExpression(width);
  const roads = (id: string, classes: string[], min: number, w: number): LayerSpecification =>
    ({
      id,
      type: "line",
      source: "base",
      "source-layer": "transportation",
      minzoom: min,
      filter: ["match", ["get", "class"], classes, true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": p.line, "line-opacity": 0.5, "line-width": ["interpolate", ["linear"], ["zoom"], min, 0.3, MAX_ZOOM, w] },
    }) as unknown as LayerSpecification;
  const border = (id: string, level: number, min: number, w: number, dash?: number[]): LayerSpecification =>
    ({
      id,
      type: "line",
      source: "base",
      "source-layer": "boundary",
      minzoom: min,
      filter: ["all", ["==", ["get", "admin_level"], level], ["!=", ["get", "maritime"], 1]],
      paint: {
        "line-color": p.line,
        "line-width": ["interpolate", ["linear"], ["zoom"], 2, w, MAX_ZOOM, w * 2],
        ...(dash && { "line-dasharray": dash }),
      },
    }) as unknown as LayerSpecification;
  const place = (cls: string, ...more: unknown[]) => ["all", ["==", ["get", "class"], cls], ...more];
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      base: { type: "vector", url: TILES },
      [AIRPORTS]: { type: "geojson", data: airports, promoteId: "iata" },
    },
    layers: [
      { id: "land", type: "background", paint: { "background-color": p.land } },
      { id: "water", type: "fill", source: "base", "source-layer": "water", paint: { "fill-color": p.water } },
      {
        id: "rivers",
        type: "line",
        source: "base",
        "source-layer": "waterway",
        minzoom: 6,
        filter: ["==", ["get", "class"], "river"],
        paint: { "line-color": p.water, "line-width": 1 },
      },
      roads("roads-main", ["motorway", "trunk"], 5, 1.6),
      roads("roads", ["primary"], 8, 1),
      border("states", 4, 2, 0.5, [3, 2]),
      border("countries", 2, 0, 0.9),
      {
        id: DOTS,
        type: "circle",
        source: AIRPORTS,
        paint: {
          "circle-color": colour,
          "circle-opacity": ["case", dim, 0.3, 0.9],
          "circle-radius": radius,
          "circle-stroke-color": p.dotStroke,
          "circle-stroke-opacity": ["case", dim, 0.35, 1],
          "circle-stroke-width": ["case", ["boolean", ["feature-state", "hover"], false], 2.5, width < 480 ? 0.75 : 1],
        },
      },
      {
        id: CHOSEN,
        type: "circle",
        source: AIRPORTS,
        filter: chosenFilter(selected),
        paint: { "circle-color": colour, "circle-radius": radius, "circle-stroke-color": p.text, "circle-stroke-width": 3 },
      },
      {
        id: RINGS,
        type: "circle",
        source: AIRPORTS,
        filter: marked,
        paint: {
          "circle-color": "rgba(0,0,0,0)",
          "circle-radius": radiusExpression(width, 4),
          "circle-stroke-color": p.accent,
          "circle-stroke-width": 1.75,
          "circle-stroke-opacity": 0.9,
        },
      },
      label("towns", place("town"), p, { min: 8.5, size: 11, soft: true }),
      label("cities-small", place("city", [">", ["coalesce", ["get", "rank"], 99], 6]), p, { min: 7, size: 11.5 }),
      label("cities", place("city", [">", ["get", "rank"], 3], ["<=", ["get", "rank"], 6]), p, { min: 5.5, size: 12 }),
      label("cities-large", place("city", ["<=", ["get", "rank"], 3]), p, { min: 4.2, size: 12.5 }),
      label("state-names", place("state"), p, { min: 4.5, max: 8, size: 10, soft: true, caps: true }),
      // the neighbours are named; "United States" across the middle of the dots is not
      label("countries-named", place("country", ["!=", ["get", "iso_a2"], "US"]), p, { max: 6, size: 11, soft: true }),
      {
        id: CODES,
        type: "symbol",
        source: AIRPORTS,
        filter: marked,
        layout: {
          "text-field": ["get", "iata"],
          "text-font": FONT, // the one font the place names use: no second glyph file
          "text-size": 11.5,
          "text-letter-spacing": 0.04,
          "text-variable-anchor": ["top", "bottom", "left", "right"],
          // clear of the dot, which is `r` wide before the zoom makes it grow: a larger airport holds its code further out
          "text-radial-offset": ["+", 0.7, ["*", ["get", "r"], 0.16]],
          "text-optional": true,
          "symbol-sort-key": ["-", 0, ["get", "r"]], // where codes would collide, the larger airport keeps its own
        },
        paint: { "text-color": p.text, "text-halo-color": p.land, "text-halo-width": 1.6 },
      },
    ] as unknown as LayerSpecification[],
  };
}

/** The filter of the CHOSEN layer: the selected airport only. With none selected it asks for an empty code. */
export const chosenFilter = (selected: string | undefined) => ["==", ["get", "iata"], selected ?? ""] as never;
