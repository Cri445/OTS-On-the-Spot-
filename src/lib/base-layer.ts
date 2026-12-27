import L from 'leaflet';
import { offlineLayer } from './offline-map';
import { TileHealth } from './tile-health';

/*
 * The layer at the bottom of every map: real map tiles where they can be had,
 * and the offline map that ships with the app where they cannot. Which of the
 * two is on show can change during a visit, in both directions: a visitor who
 * loses the network gets the offline map in place of grey squares, and gets
 * the real map back when its tiles arrive again. src/lib/tile-health.ts has
 * the rule for tiles that fail; a tile server that says nothing at all is
 * dealt with here, by the clock.
 */

/** How long the offline map stays before the real tiles are given another try, in milliseconds. Twice as long after every try that fails. */
const FIRST_PAUSE_MS = 8_000;
const LONGEST_PAUSE_MS = 120_000;
/**
 * Tiles that have been asked for, and not a word about any of them for this
 * long: the tile server is not refusing, it is not answering at all. That is
 * how a lost connection looks on a phone, for minutes, before anything fails.
 */
const SILENT_FOR_MS = 10_000;
/** Real tiles that are lost again this soon after they came back were never really back, and the next try waits longer still. */
const STEADY_AFTER_MS = 60_000;

/**
 * Real map tiles, or the offline map: when the app is set to use it
 * (TILE_URL=offline; "sketch" is its older name), or for as long as the tile
 * server cannot be reached (no network, or one that blocks it). One stray
 * failure among tiles that load changes nothing.
 */
export function addBaseLayer(map: L.Map, tileUrl: string, attribution: string): void {
  if (tileUrl === 'offline' || tileUrl === 'sketch') {
    offlineLayer().addTo(map);
    return;
  }

  /** The real tiles: on show, or on trial, fetched on top of the offline map without being seen. */
  let real: L.TileLayer | null = null;
  /** The offline map, for as long as it stands in. */
  let offline: L.GridLayer | null = null;
  let health = new TileHealth();
  let failedTries = 0;
  let nextTryAt = 0;
  let backSince = 0;
  let silence: ReturnType<typeof setTimeout> | undefined;
  /** The map itself has been taken away: nothing may be added to it any more. */
  let gone = false;

  /** The real tiles cannot be had: the offline map takes over, or stays where it is. */
  const lost = (): void => {
    if (gone || !real) return;
    clearTimeout(silence);
    const onTrial = offline !== null;
    real.remove();
    real = null;
    if (onTrial || Date.now() - backSince < STEADY_AFTER_MS) failedTries++;
    else failedTries = 0;
    nextTryAt = Date.now() + Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** failedTries);
    offline ??= offlineLayer().addTo(map);
  };

  /** A whole view of real tiles has arrived behind the offline map's back: they take its place, with their credit line. */
  const back = (): void => {
    if (gone || !real || !offline) return;
    real.options.attribution = attribution;
    map.attributionControl?.addAttribution(attribution);
    real.setOpacity(1);
    offline.remove();
    offline = null;
    backSince = Date.now();
  };

  /** Ask for the real tiles of the view. On trial they are not shown, and not credited, until all of them are there. */
  const ask = (onTrial: boolean): void => {
    const layer = L.tileLayer(tileUrl, { maxZoom: 19, attribution: onTrial ? undefined : attribution, opacity: onTrial ? 0 : 1 });
    health = new TileHealth();
    /** The tiles asked for and not heard of since. */
    const awaited = new Set<HTMLElement>();
    /** Something was heard of a tile: the time allowed for silence starts again, if any tile is still awaited. */
    const heard = (): void => {
      clearTimeout(silence);
      if (real === layer && awaited.size) silence = setTimeout(lost, SILENT_FOR_MS);
    };
    layer.on('tileloadstart', (event: L.TileEvent) => {
      awaited.add(event.tile);
      if (awaited.size === 1) heard();
    });
    layer.on('tileload', (event: L.TileEvent) => {
      awaited.delete(event.tile);
      health.tileLoaded();
      heard();
    });
    layer.on('tileerror', (event: L.TileErrorEvent) => {
      awaited.delete(event.tile);
      heard();
      if (real === layer && health.tileFailed()) lost();
    });
    // A tile that left the map before it arrived, or was called off when the zoom changed, is not awaited any more.
    layer.on('tileunload tileabort', (event) => {
      if (awaited.delete((event as L.TileEvent).tile) && !awaited.size) heard();
    });
    // Every tile of the view has arrived or failed.
    layer.on('load', () => {
      if (real !== layer) return;
      const view = health.settled();
      if (offline) {
        if (view === 'whole') back();
        else lost();
      } else if (view === 'lost') lost();
    });
    real = layer;
    layer.addTo(map);
  };

  /** Give the real tiles another try, if the offline map has stood in for long enough. A browser that knows it is offline is spared the attempt. */
  const tryAgain = (): void => {
    if (gone || real || !offline || Date.now() < nextTryAt || navigator.onLine === false) return;
    ask(true);
  };
  const online = (): void => {
    nextTryAt = 0;
    tryAgain();
  };

  // A try is made when the visitor moves the map or the browser says the network is back, never on a timer: a map nobody looks at fetches nothing.
  map.on('moveend', tryAgain);
  window.addEventListener('online', online);
  map.on('unload', () => {
    gone = true;
    clearTimeout(silence);
    window.removeEventListener('online', online);
  });
  ask(false);
}
