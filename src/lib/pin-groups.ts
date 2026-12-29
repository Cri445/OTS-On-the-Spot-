import type { LatLng } from './format';

/*
 * Which places on the flat map stand so close together that they share one
 * round mark with their number on it (ExploreMap in src/components/maps.tsx
 * draws the marks). Kept apart from the drawing so that the tests can try it
 * without a browser, and so that the list beside the map counts by the same
 * marks the map shows.
 *
 * The rule is about what is seen: every place is a dot of a size, every group
 * a disc of a size, and no two of them may come closer than a gap a finger
 * can still tell apart. The two that stand closest are joined first, the mark
 * of what was joined stands in the middle of its places, and that goes on
 * until nothing is too close to anything any more. So the marks depend on the
 * places and on the zoom, never on how the map is slid about: moving it
 * regroups nothing.
 */

const RAD = Math.PI / 180;
/** The side of one map tile in pixels: at zoom 0 the flat map of the whole world is one of them. */
const TILE = 256;
/** The flat map ends at this latitude, north and south: where the projection it is drawn in makes the world a square. */
const FLAT_ENDS = 85.0511287798;

/** How far the dot a single place can stand as reaches from the point of that place, in pixels (styles.css). */
export const DOT_RADIUS = 9;

/** How far the round mark of a group reaches from its middle, in pixels: it grows with the digits of its number (styles.css draws it this size). */
export const groupRadius = (count: number): number => 12 + 2 * String(count).length;

/** Where a place is on the flat map of the whole world at a zoom, in pixels right and down of its top left corner, as Leaflet counts them. */
export function pointAt(place: LatLng, zoom: number): { x: number; y: number } {
  const world = TILE * 2 ** zoom;
  const lat = Math.min(FLAT_ENDS, Math.max(-FLAT_ENDS, place.lat)) * RAD;
  return { x: ((place.lng + 180) / 360) * world, y: (0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI)) * world };
}

/** The other way round: the place at a point of that map. */
export function placeAtPoint(x: number, y: number, zoom: number): LatLng {
  const world = TILE * 2 ** zoom;
  return { lat: (2 * Math.atan(Math.exp((0.5 - y / world) * 2 * Math.PI)) - Math.PI / 2) / RAD, lng: (x / world) * 360 - 180 };
}

/** Something to mark on the map. */
export interface Place extends LatLng {
  id: number;
}

/** Several places under one mark: where the mark stands, and the places it stands for, in the order they were given. */
export interface PinGroup extends LatLng {
  ids: number[];
}

export interface Gathered {
  groups: PinGroup[];
  /** The places that keep a mark of their own, in the order they were given. */
  single: number[];
}

export interface GatherRule {
  /** Two single places whose points are closer together than this, in pixels, share a mark: twice what a dot reaches, and the gap a finger needs between two of them. */
  apart: number;
  /** A place that is never gathered, whatever stands near it: the one that is selected. */
  keep?: number | null;
}

interface Item {
  /** Its place among the others: that of its first place in the order they were given. */
  order: number;
  x: number;
  y: number;
  /** Where its places are, added up: their middle is these two divided by how many they are. */
  sumX: number;
  sumY: number;
  /** The places it stands for, by their place in the order they were given. */
  members: number[];
  /** How far its mark reaches, with half the gap that has to stay free around it. */
  room: number;
  /** The nearest other mark that is too close to it, and the square of how far away that is. */
  near: Item | null;
  far: number;
}

/**
 * Gather the places that would lie on one another, or closer together than a finger can tell apart, at a zoom of
 * the flat map. The places that come first get their say first where two pairs are equally close, and name the
 * order of what comes back; apart from that the answer depends only on where the places are.
 */
export function gatherPins(places: ReadonlyArray<Place>, zoom: number, { apart, keep = null }: GatherRule): Gathered {
  // The gap between two dots that stand `apart` is the gap every two marks keep.
  const gap = apart - 2 * DOT_RADIUS;
  const points = places.map((place) => pointAt(place, zoom));
  // Places at the very same point are one mark before anything is measured: an address with a hundred activities is no more work than one with two.
  const spots = new Map<string, Item>();
  places.forEach((place, i) => {
    if (place.id === keep) return;
    const { x, y } = points[i];
    const there = spots.get(`${x} ${y}`);
    if (there) there.members.push(i);
    else spots.set(`${x} ${y}`, { order: i, x, y, sumX: 0, sumY: 0, members: [i], room: apart / 2, near: null, far: Infinity });
  });
  const items = [...spots.values()];
  for (const item of items) {
    const count = item.members.length;
    [item.sumX, item.sumY] = [item.x * count, item.y * count];
    if (count > 1) item.room = groupRadius(count) + gap / 2;
  }

  /**
   * One mark looks at another: if that one is too close to it, and nearer than the nearest it has seen so far,
   * it is its nearest from now on. Of two that are equally near, the one whose place came first. Distances are
   * compared by their squares, which is all a comparison needs. (This runs for every pair of marks, many times
   * over: it is written plainly, with nothing made on the way.)
   */
  const see = (item: Item, other: Item): void => {
    const dx = other.x - item.x;
    const dy = other.y - item.y;
    const reach = item.room + other.room;
    const far = dx * dx + dy * dy;
    if (far >= reach * reach) return;
    if (far < item.far || (far === item.far && item.near !== null && other.order < item.near.order)) {
      item.near = other;
      item.far = far;
    }
  };
  /** Find the nearest mark that is too close to this one. */
  const look = (item: Item): void => {
    item.near = null;
    item.far = Infinity;
    for (let i = 0; i < items.length; i++) if (items[i] !== item) see(item, items[i]);
  };
  for (const item of items) look(item);

  for (;;) {
    // The two that stand closest of all; among pairs that are equally close, the pair whose place came first.
    let first: Item | null = null;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.near && (!first || item.far < first.far || (item.far === first.far && item.order < first.order))) first = item;
    }
    if (!first?.near) break;
    const second = first.near;
    const members = first.members.concat(second.members);
    // The mark of a group stands in the middle of its places.
    const [sumX, sumY] = [first.sumX + second.sumX, first.sumY + second.sumY];
    const joined: Item = { order: Math.min(first.order, second.order), x: sumX / members.length, y: sumY / members.length, sumX, sumY, members, room: groupRadius(members.length) + gap / 2, near: null, far: Infinity };
    // The joined mark takes the place of the first of the two in the list, and the last of the list that of the second.
    items[items.indexOf(first)] = joined;
    const last = items.pop()!;
    if (last !== second) items[items.indexOf(second)] = last;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item === joined) continue;
      // Whoever had one of the two for its nearest looks again; for the others the new mark may be nearer than what they had.
      if (item.near === first || item.near === second) look(item);
      else see(item, joined);
    }
    look(joined);
  }

  items.sort((a, b) => a.order - b.order);
  const alone = new Set(items.filter((item) => item.members.length === 1).map((item) => places[item.members[0]].id));
  // The kept place has a mark of its own whatever stands near it.
  if (keep !== null) alone.add(keep);
  return {
    groups: items.filter((item) => item.members.length > 1).map((item) => ({ ...placeAtPoint(item.x, item.y, zoom), ids: item.members.sort((a, b) => a - b).map((i) => places[i].id) })),
    single: places.filter((place) => alone.has(place.id)).map((place) => place.id),
  };
}

/** Whether some places are all under one mark at a zoom, with nothing else about. */
export function underOneMark(places: ReadonlyArray<Place>, zoom: number, rule: GatherRule): boolean {
  if (places.length < 2) return false;
  const { groups, single } = gatherPins(places, zoom, { ...rule, keep: null });
  return groups.length === 1 && single.length === 0;
}

/** A round mark on the map: its middle and how far it reaches, in pixels. */
export interface Disc {
  x: number;
  y: number;
  radius: number;
}

/**
 * How far from its middle each of some round marks takes a press. Each takes one as far as it reaches and then
 * half-way across the gap to the mark that stands nearest, so two marks that stand close together share the room
 * between them, and a press in it goes to the nearer one. In whole pixels, and never less than the mark is seen.
 */
export function pressReach(discs: ReadonlyArray<Disc>): number[] {
  return discs.map((disc, i) => {
    let gap = Infinity;
    discs.forEach((other, j) => {
      if (j !== i) gap = Math.min(gap, Math.hypot(other.x - disc.x, other.y - disc.y) - disc.radius - other.radius);
    });
    return Number.isFinite(gap) ? disc.radius + Math.max(0, Math.floor(gap / 2)) : Infinity;
  });
}
