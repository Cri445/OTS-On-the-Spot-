import type { MapArea } from '../../shared/types';
import type { LatLng } from './format';

/** Somewhere for the map to go: a point, and for a demo city the stretch of map that holds its sample activities. */
export type Place = LatLng & { area?: MapArea };

// A way for other screens (the demo guide's "other cities") to send the map
// somewhere, whether or not the map is on screen at that moment.

const EVENT = 'ots:fly-to';
let pending: Place | null = null;

/** Ask the map to go to a place. If the map is not open, it starts there when it next opens. */
export function requestFlyTo(place: Place): void {
  pending = place;
  window.dispatchEvent(new Event(EVENT));
}

/** The place the map was last asked to go to, handed out once. */
export function takeFlyTo(): Place | null {
  const place = pending;
  pending = null;
  return place;
}

/** Be told when a new place has been asked for. Returns the function that stops listening. */
export function onFlyTo(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
