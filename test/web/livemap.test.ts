import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { labelsFor } from "../../web/src/labels.js";
import { createHost, type Engine, KEEP_MS, type MapClient, type MapView } from "../../web/src/mapHost.js";
import { CODES, DOTS, GLYPHS, type Palette, RINGS, styleFor, TILES } from "../../web/src/mapStyle.js";
import {
  ALASKA,
  boxOf,
  canGoLive,
  collection,
  dotRadius,
  FOCUS_GROW,
  FOCUS_MIN_RADIUS,
  HAWAII,
  LOAD_TIMEOUT_MS,
  loadOutcome,
  LOWER_48,
  mapMode,
  MAX_ZOOM,
  paddingFor,
  PUERTO_RICO,
  radiusAt,
  radiusExpression,
  radiusScale,
  type Spot,
  spotsOf,
  viewsOf,
} from "../../web/src/mapView.js";
import { overviewRows } from "../../web/src/national.js";
import type { RankedRow } from "../../web/src/types.js";

const row = (iata: string, lat?: number, lon?: number, added = 0): RankedRow =>
  ({ iata, hub: "L", lat, lon, addedBoardingsTo2035: added, score: 50, rule: "watch" }) as RankedRow;
const spots = (...at: [string, number, number, number?][]): Spot[] =>
  spotsOf(at.map(([iata, lat, lon, added]) => row(iata, lat, lon, added)));
const national = spotsOf(overviewRows(JSON.parse(readFileSync(join(import.meta.dirname, "../../web/public/overview.json"), "utf8"))));
const newEngland = spots(["BOS", 42.36, -71.01, 900], ["PVD", 41.72, -71.43, 100], ["BTV", 44.47, -73.15, 50]);

describe("live map: the view", () => {
  it("rows without coordinates have no dot", () => {
    expect(spotsOf([row("AAA"), row("BOS", 42.36, -71.01)]).map((s) => s.row.iata)).toEqual(["BOS"]);
  });
  it("the landing set opens on the lower 48, with Alaska, Hawaii and Puerto Rico one button away", () => {
    expect(viewsOf(national)).toEqual({ home: LOWER_48, national: true, alaska: true, hawaii: true, puertoRico: true });
    // every airport outside the lower 48 that a button promises is inside that button's box
    for (const [iata, box] of [
      ["ANC", ALASKA],
      ["HNL", HAWAII],
      ["SJU", PUERTO_RICO],
      ["STT", PUERTO_RICO],
    ] as const) {
      const s = national.find((n) => n.row.iata === iata)!;
      expect(s.lon >= box[0] && s.lon <= box[2] && s.lat >= box[1] && s.lat <= box[3], iata).toBe(true);
    }
  });
  it("an answer opens on its own airports, and has no state buttons", () => {
    const v = viewsOf(newEngland);
    expect(v).toMatchObject({ national: false, alaska: false, hawaii: false, puertoRico: false });
    expect(v.home).toEqual([-73.15, 41.72, -71.01, 44.47]);
  });
  it("an answer across Alaska and the lower 48 fits them all; twenty lower-48 airports alone are not a national set", () => {
    expect(viewsOf(spots(["ANC", 61.17, -149.99], ["SEA", 47.45, -122.31])).home).toEqual([-149.99, 47.45, -122.31, 61.17]);
    const lower = national.filter((s) => s.lon > -124 && s.lon < -67 && s.lat > 25 && s.lat < 49).slice(0, 25);
    expect(viewsOf(lower).national).toBe(false);
  });
  it("one airport is a box of no size (the fit stops at a state's zoom), no airport is no box", () => {
    expect(boxOf(spots(["HNL", 21.32, -157.92]))).toEqual([-157.92, 21.32, -157.92, 21.32]);
    expect(boxOf([])).toBeUndefined();
    expect(viewsOf([]).home).toBeUndefined();
  });
  it("Guam counts as far west, so a box with it spans the Pacific and not the globe", () => {
    const box = boxOf(spots(["GUM", 13.48, 144.8], ["HNL", 21.32, -157.92]))!;
    expect(box[0]).toBeCloseTo(-215.2);
    expect(box[2] - box[0]).toBeLessThan(180);
  });
  it("a fit keeps clear of what floats on the map: the chips along the top, the legend, buttons and credit line along the bottom", () => {
    const wide = paddingFor(864, 843);
    expect(wide.top).toBeGreaterThanOrEqual(12 + 34 + 12); // the row of view chips, with its margins
    expect(wide.bottom).toBeGreaterThanOrEqual(30 + 34 + 12); // the view buttons, over the credit line
    expect(wide.left).toBe(wide.right); // the page may read either way: both sides keep the same room
    // A phone's band is low: the view fills it. Only the credit line is kept clear, or the country would be a third of the band.
    const low = paddingFor(390, 200);
    expect(low.left).toBeLessThan(wide.left);
    expect(low.bottom).toBeGreaterThanOrEqual(20);
    expect((200 - low.top - low.bottom) / 200).toBeGreaterThan(0.7);
    expect((390 - low.left - low.right) / 390).toBeGreaterThan(0.9);
    expect(paddingFor(390, 600).top).toBe(wide.top); // a tall narrow map is a pane like any other
  });
});

describe("live map: the dots", () => {
  it("the radius follows the square root of the added boardings, as on the SVG map", () => {
    expect(dotRadius(0, 100)).toBe(3);
    expect(dotRadius(undefined, 100)).toBe(3);
    expect(dotRadius(100, 100)).toBe(14);
    expect(dotRadius(25, 100)).toBe(8.5);
    expect(dotRadius(-5, 100)).toBe(3);
  });
  it("dots shrink with the width of the map, between two limits", () => {
    expect(radiusScale(960)).toBe(1);
    expect(radiusScale(2000)).toBe(1);
    expect(radiusScale(480)).toBe(0.5);
    expect(radiusScale(324)).toBe(0.42);
    expect(radiusScale(0)).toBe(0.42);
  });
  it("dots grow with the zoom, far less than the map: 16 times the map is twice the dot", () => {
    expect(radiusAt(10, 7.3, 960) / radiusAt(10, 3.3, 960)).toBeCloseTo(2);
    expect(radiusAt(14, 3.3, 480)).toBeCloseTo(7); // the lower 48 on half a desktop: what the SVG map draws
    expect(radiusAt(3, 1.9, 324)).toBe(1.5); // a phone: the smallest dot stays visible
    expect(radiusAt(14, 1.9, 324)).toBeLessThan(5); // and the largest does not crowd the map
  });
  it("the expression MapLibre gets says the same as radiusAt", () => {
    const e = radiusExpression(480) as [string, [string, number], [string], number, unknown[], number, unknown[]];
    expect(e.slice(0, 3)).toEqual(["interpolate", ["exponential", 2 ** 0.25], ["zoom"]]);
    for (const [zoom, stop] of [
      [e[3], e[4]],
      [e[5], e[6]],
    ] as [number, [string, number, [string, unknown, number]]][]) {
      expect(stop[0]).toBe("max");
      expect(Math.max(stop[1], 10 * stop[2][2])).toBeCloseTo(radiusAt(10, zoom, 480));
    }
    expect(e[5]).toBe(MAX_ZOOM);
  });
  it("big dots come first, so small ones are drawn on top; each carries its group", () => {
    const fc = collection(newEngland);
    expect(fc.features.map((f) => f.properties!.iata)).toEqual(["BOS", "PVD", "BTV"]);
    expect(fc.features[0]!.properties).toEqual({ iata: "BOS", group: "watch", r: 14, f: 0, dim: 0 });
    expect(fc.features[0]!.geometry).toEqual({ type: "Point", coordinates: [-71.01, 42.36] });
  });
  it("the airports of the answer on show are marked and never a speck; every other dot steps back", () => {
    const by = Object.fromEntries(collection(newEngland, ["BTV"]).features.map((f) => [f.properties!.iata, f.properties!]));
    expect(by.BTV).toMatchObject({ f: 1, dim: 0 });
    expect(by.BTV!.r).toBeGreaterThanOrEqual(FOCUS_MIN_RADIUS);
    expect(by.BOS).toMatchObject({ f: 0, dim: 1, r: 14 });
    // marked, the largest airport grows too
    expect(collection(newEngland, ["BOS"]).features[0]!.properties!.r).toBeCloseTo(14 * FOCUS_GROW);
  });
});

describe("live map: when the SVG map stays", () => {
  it("?map=svg keeps the SVG map; anything else tries the live map", () => {
    expect(mapMode("?map=svg")).toBe("svg");
    expect(mapMode("?x=1&map=svg")).toBe("svg");
    expect(mapMode("")).toBe("live");
    expect(mapMode("?map=libre")).toBe("live");
    expect(mapMode("?map=SVG")).toBe("live");
  });
  it("no WebGL, no live map", () => {
    expect(canGoLive({ mode: "live", webgl: true })).toBe(true);
    expect(canGoLive({ mode: "live", webgl: false })).toBe(false);
    expect(canGoLive({ mode: "svg", webgl: true })).toBe(false);
  });
  it("the live map is shown at its first idle, and given up on an error or after the time limit", () => {
    expect(loadOutcome({ idle: false, error: false, elapsedMs: 100 })).toBe("wait");
    expect(loadOutcome({ idle: true, error: false, elapsedMs: 100 })).toBe("show");
    expect(loadOutcome({ idle: true, error: false, elapsedMs: LOAD_TIMEOUT_MS + 1 })).toBe("show");
    expect(loadOutcome({ idle: false, error: false, elapsedMs: LOAD_TIMEOUT_MS })).toBe("fallback");
    expect(loadOutcome({ idle: true, error: true, elapsedMs: 100 })).toBe("fallback");
    expect(LOAD_TIMEOUT_MS).toBe(4000);
  });
});

describe("live map: the style", () => {
  const palette: Palette = {
    land: "#dfe4ea",
    accent: "#1f5ae0",
    water: "#f1f4f8",
    line: "#b4bcc7",
    text: "#111111",
    textSoft: "#555555",
    dotStroke: "#ffffff",
    groups: { strong: "#1a7f37", watch: "#c98600", low: "#7b8594", airside: "#7b3fa0", law: "#d1242f", other: "#aab2bd" },
  };
  const style = styleFor(palette, collection(newEngland), "BOS", 480);
  it("is a valid MapLibre style", () => {
    expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
  });
  it("asks OpenFreeMap for the tile index, tiles and one font only: no sprite, no second font, no name in another script", () => {
    expect(style.sprite).toBeUndefined();
    expect(style.glyphs).toBe(GLYPHS);
    expect(Object.values(style.sources).flatMap((s) => ("url" in s ? [s.url] : []))).toEqual([TILES]);
    const text = style.layers.flatMap((l) => (l.type === "symbol" ? [l.layout!] : []));
    expect(text.length).toBeGreaterThan(3);
    for (const layout of text) {
      expect(layout["text-font"]).toEqual(["Noto Sans Regular"]);
      // a place name in Latin script, or the code of a marked airport: capitals, already in the same glyph file
      expect([JSON.stringify(["coalesce", ["get", "name:en"], ["get", "name:latin"]]), JSON.stringify(["get", "iata"])]).toContain(
        JSON.stringify(layout["text-field"]),
      );
      expect(layout["icon-image"]).toBeUndefined();
    }
    expect(JSON.stringify(style)).not.toMatch(/https?:\/\/(?!tiles\.openfreemap\.org\/)/);
  });
  it("marks the airports of the answer: a ring and a code for each, and the other dots faded", () => {
    const ids = style.layers.map((l) => l.id);
    expect(ids.indexOf(RINGS)).toBeGreaterThan(ids.indexOf(DOTS));
    expect(ids.at(-1)).toBe(CODES); // the codes are on top of everything
    const marked = ["==", ["get", "f"], 1];
    for (const id of [RINGS, CODES]) expect((style.layers.find((l) => l.id === id) as { filter: unknown }).filter).toEqual(marked);
    const dots = style.layers.find((l) => l.id === DOTS) as { paint: Record<string, unknown> };
    expect(dots.paint["circle-opacity"]).toEqual(["case", ["==", ["get", "dim"], 1], 0.3, 0.9]);
  });
  it("draws the airports under the place names, in the verdict colours, with the selected one ringed", () => {
    const ids = style.layers.map((l) => l.id);
    expect(ids.indexOf(DOTS)).toBeGreaterThan(ids.indexOf("states"));
    expect(ids.indexOf(DOTS)).toBeLessThan(ids.indexOf("cities-large"));
    const dots = style.layers.find((l) => l.id === DOTS) as { paint: Record<string, unknown> };
    expect(dots.paint["circle-color"]).toEqual(expect.arrayContaining(["strong", "#1a7f37", "law", "#d1242f"]));
    expect(style.layers.find((l) => l.id === "airport-chosen")).toMatchObject({ filter: ["==", ["get", "iata"], "BOS"] });
  });
  it("the page's CSP lets the map reach OpenFreeMap, and nothing else", () => {
    const headers = readFileSync(join(import.meta.dirname, "../../web/public/_headers"), "utf8");
    expect(headers).toMatch(/connect-src 'self' https:\/\/tiles\.openfreemap\.org;/);
    expect(headers).toMatch(/\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  });
});

describe("live map: one map, lent to the map on screen", () => {
  const view = (): MapView => ({ spots: newEngland, views: viewsOf(newEngland), t: labelsFor("en") });
  function setup(o: { usable?: boolean; show?: () => Promise<boolean>; load?: () => Promise<Engine> } = {}) {
    const calls: string[] = [];
    const engine: Engine = {
      show: vi.fn(async (host) => (calls.push(`show ${(host as unknown as { id: string }).id}`), o.show ? o.show() : true)),
      update: vi.fn(() => calls.push("update")),
      go: vi.fn(),
      point: vi.fn((iata) => calls.push(`point ${iata}`)),
      zoom: vi.fn((step) => calls.push(`zoom ${step}`)),
      release: vi.fn(() => calls.push("release")),
      dispose: vi.fn(() => calls.push("dispose")),
    };
    const timers: { run: () => void; ms: number; off: boolean }[] = [];
    const load = vi.fn(o.load ?? (async () => engine));
    const host = createHost({
      load,
      usable: () => o.usable ?? true,
      whenIdle: () => {},
      later: (run, ms) => {
        const timer = { run, ms, off: false };
        timers.push(timer);
        return () => (timer.off = true);
      },
    });
    const client = (id: string): MapClient & { on: boolean[] } => {
      const on: boolean[] = [];
      return { host: { id } as unknown as HTMLElement, view: view(), shown: (now) => on.push(now), on };
    };
    return { host, engine, load, calls, timers, client };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("the engine is fetched once, and the map on screen gets it", async () => {
    const { host, load, client, calls } = setup();
    const a = client("a");
    host.add(a);
    void host.start();
    void host.start();
    host.visible(a, true);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["show a"]);
    expect(a.on).toEqual([true]);
  });
  it("a newer map on screen takes the live map over; when it leaves, the one before gets it back", async () => {
    const { host, client, calls } = setup();
    const [a, b] = [client("a"), client("b")];
    host.add(a);
    host.add(b);
    host.visible(a, true);
    await settle();
    host.visible(b, true);
    await settle();
    expect(a.on).toEqual([true, false]);
    expect(b.on).toEqual([true]);
    host.visible(b, false);
    await settle();
    expect(calls).toEqual(["show a", "show b", "show a"]);
    expect(a.on).toEqual([true, false, true]);
    host.visible(a, false); // nothing on screen: the last owner keeps the map
    await settle();
    expect(host.owner()).toBe(a);
  });
  it("only the owner's changes reach the engine", async () => {
    const { host, client, engine } = setup();
    const [a, b] = [client("a"), client("b")];
    host.add(a);
    host.add(b);
    host.visible(a, true);
    await settle();
    host.changed(b);
    host.go(b, LOWER_48);
    expect(engine.update).not.toHaveBeenCalled();
    expect(engine.go).not.toHaveBeenCalled();
    host.changed(a);
    host.go(a, LOWER_48);
    expect(engine.update).toHaveBeenCalledWith(a.view);
    expect(engine.go).toHaveBeenCalledWith(LOWER_48);
  });
  it("a hovered row and the zoom buttons reach the engine only from the map that has it", async () => {
    const { host, client, calls } = setup();
    const a = client("a");
    const b = client("b");
    host.add(a);
    host.add(b);
    host.visible(a, true);
    await settle();
    host.point(b, "BOS");
    host.zoom(b, 1);
    host.point(a, "BOS");
    host.point(a, undefined);
    host.zoom(a, -1);
    expect(calls.filter((c) => /point|zoom/.test(c))).toEqual(["point BOS", "point undefined", "zoom -1"]);
  });
  it("?map=svg or no WebGL: the engine is never fetched", async () => {
    const { host, load, client } = setup({ usable: false });
    const a = client("a");
    host.add(a);
    host.visible(a, true);
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(a.on).toEqual([]);
  });
  it("a chunk that does not arrive, or a map that does not draw in time, leaves the SVG map for good", async () => {
    const lost = setup({ load: () => Promise.reject(new Error("offline")) });
    const a = lost.client("a");
    lost.host.add(a);
    lost.host.visible(a, true);
    await settle();
    expect(a.on.includes(true)).toBe(false);
    void lost.host.start();
    expect(lost.load).toHaveBeenCalledTimes(1);

    const slow = setup({ show: async () => false });
    const [b, c] = [slow.client("b"), slow.client("c")];
    slow.host.add(b);
    slow.host.visible(b, true);
    await settle();
    expect(b.on.includes(true)).toBe(false);
    expect(slow.calls).toEqual(["show b", "dispose"]);
    slow.host.add(c);
    slow.host.visible(c, true);
    await settle();
    expect(slow.calls).toEqual(["show b", "dispose"]);
    expect(c.on.includes(true)).toBe(false);
  });
  it("a map lent on while it was still drawing is not shown on the first one", async () => {
    let done!: (ok: boolean) => void;
    const first = new Promise<boolean>((r) => (done = r));
    let n = 0;
    const { host, client } = setup({ show: () => (n++ ? Promise.resolve(true) : first) });
    const [a, b] = [client("a"), client("b")];
    host.add(a);
    host.add(b);
    host.visible(a, true);
    await settle();
    host.visible(b, true);
    await settle();
    done(false); // the first show ends late, as a failure: it no longer counts
    await settle();
    expect(a.on.includes(true)).toBe(false);
    expect(b.on).toEqual([true]);
  });
  it("A, B, A while the engine is still on its way: one show counts, and the one it ended does not kill the map", async () => {
    // like the real engine: a new show() ends the one before it as false
    let endLast: ((ok: boolean) => void) | undefined;
    const shows: string[] = [];
    const engine = {
      show: (host: HTMLElement) => {
        endLast?.(false);
        shows.push((host as unknown as { id: string }).id);
        return new Promise<boolean>((r) => (endLast = r));
      },
      update: () => {},
      go: () => {},
      point: () => {},
      zoom: () => {},
      release: () => {},
      dispose: vi.fn(),
    } satisfies Engine;
    let arrive!: (e: Engine) => void;
    const { host, client } = setup({ load: () => new Promise<Engine>((r) => (arrive = r)) });
    const [a, b] = [client("a"), client("b")];
    host.add(a);
    host.add(b);
    host.visible(a, true);
    host.visible(b, true);
    host.visible(b, false); // back to a, and the chunk has still not arrived
    arrive(engine);
    await settle();
    expect(shows).toEqual(["a"]);
    endLast!(true);
    await settle();
    expect(a.on.at(-1)).toBe(true);
    expect(b.on.includes(true)).toBe(false);
    expect(engine.dispose).not.toHaveBeenCalled();
    // and with the engine there: b's show is ended by a's (false), which gives nothing up
    host.visible(b, true);
    await settle();
    host.visible(b, false);
    await settle();
    endLast!(true);
    await settle();
    expect(shows).toEqual(["a", "b", "a"]);
    expect(engine.dispose).not.toHaveBeenCalled();
    expect(a.on.at(-1)).toBe(true);
  });
  it("an engine that arrives after the dispose timer ran is disposed, not kept beside the next one", async () => {
    const arrivals: ((e: Engine) => void)[] = [];
    const made: Engine[] = [];
    const { host, client, timers, load } = setup({ load: () => new Promise<Engine>((r) => arrivals.push(r)) });
    const fake = (): Engine => {
      const e = {
        show: async () => true,
        update: () => {},
        go: () => {},
        point: () => {},
        zoom: () => {},
        release: () => {},
        dispose: vi.fn(),
      };
      made.push(e);
      return e;
    };
    const a = client("a");
    host.add(a);
    void host.start();
    host.remove(a);
    timers.at(-1)!.run(); // two minutes with no map, the chunk still on its way
    const b = client("b");
    host.add(b);
    host.visible(b, true);
    expect(load).toHaveBeenCalledTimes(2);
    arrivals[0]!(fake());
    arrivals[1]!(fake());
    await settle();
    expect(made[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(made[1]!.dispose).not.toHaveBeenCalled();
    expect(b.on).toEqual([true]);
  });
  it("the last map gone: the live map waits for the next answer, then is disposed", async () => {
    const { host, client, calls, timers, load } = setup();
    const a = client("a");
    host.add(a);
    host.visible(a, true);
    await settle();
    host.remove(a);
    await settle();
    expect(calls).toEqual(["show a", "release"]);
    expect(timers.map((t) => t.ms)).toEqual([KEEP_MS]);
    const b = client("b"); // the answer arrived in time: the same map
    host.add(b);
    expect(timers[0]!.off).toBe(true);
    host.visible(b, true);
    await settle();
    expect(calls).toEqual(["show a", "release", "show b"]);
    expect(load).toHaveBeenCalledTimes(1);
    host.remove(b);
    timers.at(-1)!.run();
    expect(calls.at(-1)).toBe("dispose");
    const c = client("c"); // a later map builds a new one
    host.add(c);
    host.visible(c, true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
