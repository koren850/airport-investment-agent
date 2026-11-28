import type { Labels } from "./labels.js";
import type { Box, Spot, Views } from "./mapView.js";

// One live map for the whole page. The map pane is an SVG map first; the live map (MapLibre, one WebGL context) is lent to
// it and laid over its SVG. A new answer does not build a map: it is a new view of this one.
// This file knows nothing of MapLibre: the engine arrives in a chunk of its own, after the page has painted.

/** What a map on the page shows. */
export interface MapView {
  spots: Spot[];
  views: Views;
  selected?: string;
  onSelect?: (iata: string) => void;
  /** The pointer came onto a dot of the live map, or left it. */
  onHover?: (iata: string | undefined) => void;
  /** The airports of the answer on show: marked, and the others dimmed. */
  focus?: readonly string[];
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
  /** Mark an airport as if the pointer were on its dot (a row of a table is hovered), or take the mark off. */
  point: (iata: string | undefined) => void;
  /** One step in (1) or out (-1). */
  zoom: (step: number) => void;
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
  let turns = 0;

  const alive = () => (dead ??= !usable()) === false;
  const giveUp = () => {
    dead = true;
    owner?.shown(false);
    owner = undefined;
    drop();
  };
  /** Start fetching the engine. Called when the browser is idle and when a map nears the viewport, whichever comes first. */
  const start = () => {
    if (!alive()) return undefined;
    if (engine) return engine;
    // An engine that arrives after its load was dropped (the dispose timer, a give-up) is nobody's: it is disposed, not kept.
    const mine: Promise<Engine | undefined> = load().then(
      (e) => {
        if (dead || engine !== mine) {
          e.dispose();
          return undefined;
        }
        return (ready = e);
      },
      () => {
        if (engine === mine) giveUp();
        return undefined;
      },
    );
    return (engine = mine);
  };
  const drop = () => {
    ready?.dispose();
    ready = undefined;
    engine = undefined;
  };
  const lend = async (client: MapClient | undefined) => {
    if (client === owner) return;
    const turn = ++turns; // a later lend makes this one stale, even when the map comes back to the same client (A, B, A)
    owner?.shown(false);
    owner = client;
    if (!client) return void ready?.release();
    const e = await start();
    if (!e || turn !== turns) return; // gone, or lent on meanwhile
    const ok = await e.show(client.host, client.view);
    if (turn !== turns || dead) return; // a show that a later one ended does not count, whatever it says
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
      if (!clients.size) {
        cancelDispose?.();
        cancelDispose = later(drop, KEEP_MS);
      }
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
    point(client: MapClient, iata: string | undefined) {
      if (client === owner) ready?.point(iata);
    },
    zoom(client: MapClient, step: number) {
      if (client === owner) ready?.zoom(step);
    },
    owner: () => owner,
  };
}
