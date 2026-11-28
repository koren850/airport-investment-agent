import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labelsFor } from "../../web/src/labels.js";
import type { Engine, MapView } from "../../web/src/mapHost.js";
import { LOAD_TIMEOUT_MS, spotsOf, viewsOf } from "../../web/src/mapView.js";
import type { RankedRow } from "../../web/src/types.js";

// The engine with a MapLibre that draws nothing: what is tested is the wait around it (the first idle, an error, the time limit).
const maps: FakeMap[] = [];
class FakeMap {
  handlers = new Map<string, Set<(e: unknown) => void>>();
  isLoaded = false;
  removed = false;
  states: [string, boolean][] = [];
  styles = 0;
  touchZoomRotate = { disableRotation() {} };
  keyboard = { disableRotation() {} };
  constructor() {
    maps.push(this);
  }
  on(type: string, fn: (e: unknown) => void) {
    (this.handlers.get(type) ?? this.handlers.set(type, new Set()).get(type)!).add(fn);
    return this;
  }
  once = this.on;
  off(type: string, fn: (e: unknown) => void) {
    this.handlers.get(type)?.delete(fn);
    return this;
  }
  emit(type: string, e: unknown = {}) {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn(e);
  }
  drawn() {
    this.isLoaded = true;
    this.emit("idle");
  }
  loaded = () => this.isLoaded;
  getSource = () => ({ setData() {} });
  getLayer = () => ({});
  setFeatureState(target: { id: string }, state: { hover: boolean }) {
    this.states.push([target.id, state.hover]);
  }
  setStyle() {
    this.styles++;
  }
  queryRenderedFeatures = () => [{ geometry: { type: "Point", coordinates: [-71, 42.4] }, properties: { iata: "BOS" } }];
  project = () => ({ x: 5, y: 5 });
  getCanvas = () => ({ style: {}, setAttribute() {} });
  remove() {
    this.removed = true;
  }
  addControl() {}
  resize() {}
  setFilter() {}
  setPaintProperty() {}
  fitBounds() {}
  triggerRepaint() {}
}
class FakePopup {
  setLngLat = () => this;
  setDOMContent = () => this;
  addTo = () => this;
  remove = () => this;
}
vi.mock("maplibre-gl", () => ({ Map: FakeMap, Popup: FakePopup, NavigationControl: class {}, setWorkerUrl() {} }));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?url", () => ({ default: "/worker.mjs" }));

let size = 400; // of the engine's own element
const element = () => ({
  className: "",
  dir: "",
  textContent: "",
  get clientWidth() {
    return size;
  },
  get clientHeight() {
    return size;
  },
  append() {},
  remove() {},
  querySelectorAll: () => [],
});
let schemeChange: (() => void) | undefined;
const view = (): MapView => {
  const spots = spotsOf([{ iata: "BOS", hub: "L", lat: 42.36, lon: -71.01, score: 31, rule: "airside" } as RankedRow]);
  return { spots, views: viewsOf(spots), t: labelsFor("en") };
};

beforeEach(() => {
  maps.length = 0;
  size = 400;
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: () => element(), documentElement: {}, visibilityState: "visible" });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#123456" }));
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: (_: string, fn: () => void) => (schemeChange = fn),
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("navigator", { platform: "MacIntel" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
// The engine is browser code (CSS and ?url imports, the DOM): it is loaded by a path the Node type check does not follow.
const ENGINE = "../../web/src/libreEngine.ts";
const engineOf = async () => ((await import(/* @vite-ignore */ ENGINE)) as { createEngine: () => Engine }).createEngine();
const host = () => element() as unknown as HTMLElement;

describe("live map engine: the wait for the first full draw", () => {
  it("is shown at the map's idle, and the time limit no longer runs", async () => {
    const engine = await engineOf();
    const shown = engine.show(host(), view());
    expect(vi.getTimerCount()).toBe(1);
    maps[0]!.drawn();
    expect(await shown).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(maps[0]!.handlers.get("idle")!.size).toBe(0);
  });
  it("no idle within the limit: not shown", async () => {
    const engine = await engineOf();
    let result: boolean | undefined;
    void engine.show(host(), view()).then((ok) => (result = ok));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
    maps[0]!.drawn(); // an idle after the limit changes nothing
    expect(vi.getTimerCount()).toBe(0);
  });
  it("a hidden tab's time does not count", async () => {
    const engine = await engineOf();
    let result: boolean | undefined;
    void engine.show(host(), view()).then((ok) => (result = ok));
    (document as { visibilityState: string }).visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS * 2);
    expect(result).toBeUndefined();
    (document as { visibilityState: string }).visibilityState = "visible";
    maps[0]!.drawn();
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(true);
  });
  it("an error before the first draw ends the wait as a failure; after it, a missed tile is only a gap", async () => {
    const engine = await engineOf();
    const first = engine.show(host(), view());
    maps[0]!.emit("error");
    expect(await first).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    const second = engine.show(host(), view());
    maps[0]!.drawn();
    expect(await second).toBe(true);
    const third = engine.show(host(), view());
    maps[0]!.emit("error");
    maps[0]!.drawn();
    expect(await third).toBe(true);
    expect(maps).toHaveLength(1); // the same map throughout
  });
  it("a map of no size, a new show and a release each end the wait as false", async () => {
    const engine = await engineOf();
    size = 0;
    expect(await engine.show(host(), view())).toBe(false);
    expect(maps).toHaveLength(0);
    size = 400;
    const first = engine.show(host(), view());
    const second = engine.show(host(), view());
    expect(await first).toBe(false);
    engine.release();
    expect(await second).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("the hover ring is taken off before the style is replaced, and before the next view", async () => {
    const engine = await engineOf();
    const shown = engine.show(host(), view());
    const map = maps[0]!;
    map.drawn();
    await shown;
    map.emit("mousemove", { point: { x: 5, y: 5 } });
    expect(map.states).toEqual([["BOS", true]]);
    schemeChange!(); // dark mode
    expect(map.states).toEqual([
      ["BOS", true],
      ["BOS", false],
    ]);
    expect(map.styles).toBe(1);
    map.emit("mousemove", { point: { x: 5, y: 5 } });
    void engine.show(host(), view());
    expect(map.states.at(-1)).toEqual(["BOS", false]);
  });
  it("dispose removes the map and ends a pending wait", async () => {
    const engine = await engineOf();
    const shown = engine.show(host(), view());
    engine.dispose();
    expect(await shown).toBe(false);
    expect(maps[0]!.removed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
