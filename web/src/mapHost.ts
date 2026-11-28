import type { Labels } from "./labels.js";
import type { Box, Spot, Views } from "./mapView.js";

// One live map for the whole page. Every map on the page is an SVG map first; the live map (MapLibre, one WebGL context) is lent to
// the one the reader is looking at and laid over its SVG. A new answer does not build a map: it borrows this one.
// This file knows nothing of MapLibre: the engine arrives in a chunk of its own, after the page has painted.

/** What a map on the page shows. */
export interface MapView {
  spots: Spot[];
  views: Views;
  selected?: string;
  onSelect?: (iata: string) => void;
  t: Labels;
  action?: string;
}
/** A map on the page: where the live map goes, what it shows there, and how the page hears that it is on screen. */
export interface MapClient {
  host: HTMLElement;
  view: MapView;
  shown: (on: boolean) => void;
}
/** The live map itself (libreEngine.ts). */
export interface Engine {
  /** Move into `host` and draw `view`. True once everything is drawn; false on an error or when the time is up. */
  show: (host: HTMLElement, view: MapView) => Promise<boolean>;
  /** The same host, new props. */
  update: (view: MapView) => void;
  go: (box: Box) => void;
  /** Leave the host; the map stays alive for the next one. */
  release: () => void;
  dispose: () => void;
}

export const KEEP_MS = 120_000; // with no map on the page (a question is on its way), the live map waits this long before it is disposed

export interface HostDeps {
  /** The engine's chunk. A rejection means the SVG map stays. */
  load: () => Promise<Engine>;
  /** Whether to try at all (the `?map=svg` switch, WebGL). Asked once. */
  usable: () => boolean;
  /** Run when the browser is idle. */
  whenIdle: (run: () => void) => void;
  later: (run: () => void, ms: number) => () => void;
  mark?: (name: string) => void;
}

export function createHost({ load, usable, whenIdle, later, mark }: HostDeps) {
  const clients = new Set<MapClient>();
  const seen: MapClient[] = []; // the maps on screen, the latest last
  let engine: Promise<Engine | undefined> | undefined;
  let ready: Engine | undefined;
  let owner: MapClient | undefined;
  let dead: boolean | undefined; // undefined until asked
  let cancelDispose: (() => void) | undefined;
  let marked = false;

  const alive = () => (dead ??= !usable()) === false;
  const giveUp = () => {
    dead = true;
    owner?.shown(false);
    owner = undefined;
    ready?.dispose();
    ready = undefined;
    engine = undefined;
  };
  /** Start fetching the engine. Called when the browser is idle and when a map nears the viewport, whichever comes first. */
  const start = () => {
    if (!alive()) return undefined;
    return (engine ??= load().then(
      (e) => (dead ? (e.dispose(), undefined) : (ready = e)),
      () => (giveUp(), undefined),
    ));
  };
  const lend = async (client: MapClient | undefined) => {
    if (client === owner) return;
    owner?.shown(false);
    owner = client;
    if (!client) return void ready?.release();
    const e = await start();
    if (!e || owner !== client) return; // gone, or lent on to another map meanwhile
    const ok = await e.show(client.host, client.view);
    if (owner !== client || dead) return;
    if (!ok) return giveUp();
    client.shown(true);
    if (!marked) mark?.("map:live");
    marked = true;
  };

  return {
    start,
    add(client: MapClient) {
      cancelDispose?.();
      cancelDispose = undefined;
      if (!clients.size && !marked) mark?.("map:svg");
      clients.add(client);
      whenIdle(start);
    },
    remove(client: MapClient) {
      clients.delete(client);
      const at = seen.indexOf(client);
      if (at >= 0) seen.splice(at, 1);
      if (owner === client) void lend(seen.at(-1));
      if (!clients.size)
        cancelDispose = later(() => {
          ready?.dispose();
          ready = undefined;
          engine = undefined;
        }, KEEP_MS);
    },
    /** A map came on screen or left it. The map that came on screen last has the live map; when it leaves, the one before it. */
    visible(client: MapClient, on: boolean) {
      const at = seen.indexOf(client);
      if (at >= 0) seen.splice(at, 1);
      if (on) seen.push(client);
      void lend(seen.at(-1) ?? owner); // with none on screen the last owner keeps it
    },
    /** The client's view changed (new rows, a selection, another language). */
    changed(client: MapClient) {
      if (client === owner && ready) ready.update(client.view);
    },
    go(client: MapClient, box: Box) {
      if (client === owner) ready?.go(box);
    },
    owner: () => owner,
  };
}
export type MapHost = ReturnType<typeof createHost>;
