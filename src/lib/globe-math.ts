import type { LatLng } from './format';

/*
 * The arithmetic of the globe the map turns into when it is zoomed far out
 * (src/components/Globe.tsx draws it). Kept apart from the drawing so that the
 * tests can try it without a browser:
 *
 *   - which size of globe shows a place at the same scale as the flat map
 *     does, so the two can hand over to each other without a jump,
 *   - where a place on Earth is on the globe as it is seen, and back,
 *   - how the globe has to be turned so that the place a finger took hold of
 *     stays under that finger,
 *   - which activities lie so close together that they share one mark,
 *   - where the stars around the Earth are.
 *
 * The globe is always seen with north up: it turns about its axis and tips
 * towards the viewer, and never rolls.
 */

/** How the globe is seen: the place in the middle of the disc, and its size as a zoom (see `radiusAt`). */
export interface GlobeView {
  lat: number;
  lng: number;
  zoom: number;
  /** How far in it was when it came to rest, by `depthOf`. A view that is kept for later says with this what it showed, whatever size the map has by then. */
  depth?: number;
}

/** A view of the flat map: the place in its middle and Leaflet's zoom. */
export interface FlatView {
  lat: number;
  lng: number;
  zoom: number;
}

const RAD = Math.PI / 180;
/** The side of one map tile in pixels: at zoom 0 the flat map of the whole world is one of them. */
const TILE = 256;
/** The flat map stretches without end towards the poles. Beyond this latitude the globe stops following it. */
const STEEPEST = 80;
/** A whole Earth takes up this share of the shorter side of the map. */
const WHOLE_EARTH_SHARE = 0.84;
/** A mark this close to the edge of the disc, as a share of its radius towards the viewer, is on the far side for all that can be seen of it. */
export const BEHIND = 0.06;

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** A longitude brought back between -180 and 180. */
export const wrapLng = (lng: number): number => ((((lng + 180) % 360) + 360) % 360) - 180;

/** The radius of the globe in pixels at a zoom: the size at which its equator runs at the scale the flat map has there at the same zoom. */
export const radiusAt = (zoom: number): number => (TILE * 2 ** zoom) / (2 * Math.PI);

export const zoomOfRadius = (radius: number): number => Math.log2((2 * Math.PI * radius) / TILE);

/** How many zoom steps larger than at the equator the flat map draws things at a latitude. */
const stretchAt = (lat: number): number => -Math.log2(Math.cos(clamp(Math.abs(lat), 0, STEEPEST) * RAD));

/** The globe that shows the middle of a view of the flat map at the same scale as the flat map does. */
export function globeViewOf(flat: FlatView): GlobeView {
  return { lat: clamp(flat.lat, -90, 90), lng: wrapLng(flat.lng), zoom: flat.zoom + stretchAt(flat.lat) };
}

/** The other way round: the view of the flat map that shows the middle of the globe at the scale the globe has there. */
export function flatViewOf(globe: GlobeView): FlatView {
  return { lat: globe.lat, lng: globe.lng, zoom: globe.zoom - stretchAt(globe.lat) };
}

/** How far north a place is on the flat map, which is drawn in the Mercator projection: 0 at the equator, and without end towards the poles. */
const northOnFlat = (lat: number): number => Math.asinh(Math.tan(clamp(lat, -89.5, 89.5) * RAD));

/** The place the flat map shows at a point, given in pixels right and down of its middle. */
export function placeOnFlat(flat: FlatView, x: number, y: number): LatLng {
  const world = TILE * 2 ** flat.zoom;
  return { lat: Math.atan(Math.sinh(northOnFlat(flat.lat) - (y / world) * 2 * Math.PI)) / RAD, lng: wrapLng(flat.lng + (x / world) * 360) };
}

/** The view of the flat map at a zoom that shows a place at a point, given in pixels right and down of its middle. */
export function flatWith(place: LatLng, x: number, y: number, zoom: number): FlatView {
  const world = TILE * 2 ** zoom;
  return { lat: Math.atan(Math.sinh(northOnFlat(place.lat) + (y / world) * 2 * Math.PI)) / RAD, lng: wrapLng(place.lng - (x / world) * 360), zoom };
}

/**
 * The flat map shows this zoom and every closer one; zoomed out beyond it, the globe takes over. It is the
 * furthest zoom at which a globe of the same scale still fills a map of this size to its corners, wherever on
 * Earth the middle is. So the hand-over swaps one full picture for another, and the edge of the Earth only bends
 * into sight when the visitor zooms out further. On a phone and a laptop that is zoom 4, about where a continent
 * fills the screen; a large monitor shows as much of the world one zoom closer.
 */
export function flatFrom(width: number, height: number): number {
  const toCorner = Math.hypot(width, height) / 2;
  return clamp(Math.ceil(zoomOfRadius(Math.max(1, toCorner))), 3, 6);
}

/** The zoom of the globe at which the whole Earth is in view on a map of this size, with a little air around it. */
export function wholeEarthZoom(width: number, height: number): number {
  return zoomOfRadius(Math.max(60, (WHOLE_EARTH_SHARE * Math.min(width, height)) / 2));
}

/**
 * How far in a globe is: 0 with the whole Earth in view, 1 at the scale at which the flat map takes over, and
 * evenly in between. When the map changes its size both ends move, and a globe that keeps its depth shows as
 * much of the Earth in its new box as it did in the old one: a whole Earth is whole again, and never cropped.
 */
export const depthOf = (zoom: number, whole: number, ceiling: number): number => (zoom - whole) / Math.max(0.01, ceiling - whole);

/** The zoom of a globe that is so far in, by `depthOf`, on a map with these two ends. */
export const zoomAtDepth = (depth: number, whole: number, ceiling: number): number => whole + depth * Math.max(0.01, ceiling - whole);

/** A point on the unit sphere: x through 0°N 0°E, y through 0°N 90°E, z through the north pole. */
type Vector = [number, number, number];

const vectorOf = (place: LatLng): Vector => {
  const cos = Math.cos(place.lat * RAD);
  return [cos * Math.cos(place.lng * RAD), cos * Math.sin(place.lng * RAD), Math.sin(place.lat * RAD)];
};

/**
 * Where a place is on the globe as it is seen: `x` to the right and `y` down from the middle of the disc, both in
 * radii, and how squarely it faces the viewer: 1 in the middle of the disc, 0 on its edge, less on the far side.
 */
export function onGlobe(view: LatLng, place: LatLng): { x: number; y: number; facing: number } {
  const turn = (place.lng - view.lng) * RAD;
  const [sin, cos] = [Math.sin(place.lat * RAD), Math.cos(place.lat * RAD)];
  const [sin0, cos0] = [Math.sin(view.lat * RAD), Math.cos(view.lat * RAD)];
  return {
    x: cos * Math.sin(turn),
    y: -(cos0 * sin - sin0 * cos * Math.cos(turn)),
    facing: sin0 * sin + cos0 * cos * Math.cos(turn),
  };
}

/** The place on Earth under a point of the disc, given like `onGlobe` gives it. Nothing where the point is beside the disc. */
export function placeAt(view: LatLng, x: number, y: number): LatLng | null {
  const far = x * x + y * y;
  if (far > 1) return null;
  const z = Math.sqrt(1 - far);
  const [sin0, cos0] = [Math.sin(view.lat * RAD), Math.cos(view.lat * RAD)];
  const up = -y;
  const lat = Math.asin(clamp(z * sin0 + up * cos0, -1, 1)) / RAD;
  const lng = view.lng + Math.atan2(x, z * cos0 - up * sin0) / RAD;
  return { lat, lng: wrapLng(lng) };
}

/**
 * How the globe has to be turned so that a place is seen at a point of the disc: what a finger that took hold of
 * the place and moved to that point asks for. The answer keeps north up and never tips the globe over a pole, so
 * close to the poles the place may fall a little short of the finger. Of the two ways there can be to get it
 * there, the one that turns the globe least from how it is seen now is taken.
 */
export function turnedTo(now: LatLng, place: LatLng, x: number, y: number): LatLng {
  // A finger beside the disc pulls as one on its edge would.
  const far = Math.hypot(x, y);
  if (far > 0.985) [x, y] = [(x / far) * 0.985, (y / far) * 0.985];
  const up = -y;
  const [sin, cos] = [Math.sin(place.lat * RAD), Math.cos(place.lat * RAD)];
  // How far east of the middle the place has to be, by its distance from the axis: on this side of the axis, or beyond it.
  const east = Math.asin(clamp(cos > 1e-9 ? x / cos : 0, -1, 1));
  let best: LatLng = now;
  let bestOff = Infinity;
  for (const turn of [east, Math.PI - east]) {
    // Tipping the globe moves the place up and down along a circle: `reach` is its radius, `rise` where on it the place is with the globe upright.
    const [a, b] = [sin, cos * Math.cos(turn)];
    const reach = Math.hypot(a, b);
    const rise = Math.atan2(a, b);
    const lat = clamp((rise - Math.asin(clamp(reach > 1e-9 ? up / reach : 0, -1, 1))) / RAD, -90, 90);
    const candidate = { lat, lng: wrapLng(place.lng - turn / RAD) };
    const seen = onGlobe(candidate, place);
    // First of all the place has to end up under the finger, on the side that is seen. Among ways that do that, the smaller turn wins.
    const miss = Math.hypot(seen.x - x, seen.y - y) + (seen.facing < 0 ? 1 : 0);
    const off = miss * 1000 + angleBetween(now, candidate);
    if (off < bestOff) [best, bestOff] = [candidate, off];
  }
  return best;
}

/** The angle between two places as seen from the middle of the Earth, in radians. */
export function angleBetween(a: LatLng, b: LatLng): number {
  const [p, q] = [vectorOf(a), vectorOf(b)];
  return Math.acos(clamp(p[0] * q[0] + p[1] * q[1] + p[2] * q[2], -1, 1));
}

/** A place that faces the viewer at least this squarely, as `onGlobe` counts it, is seen well: its mark stands clear of the edge of the disc, close to its full size. */
export const WELL_SEEN = 0.3;

/**
 * Where to turn the globe to see what was found: to the place around which most of it lies, within a third of
 * the way to the far side, and where two places have as much around them, to the one the globe turns least
 * for. The answer is the middle of what lies around that place. Nothing where nothing was found.
 */
export function facingMost(now: LatLng, places: ReadonlyArray<LatLng>): LatLng | null {
  if (!places.length) return null;
  const vectors = places.map(vectorOf);
  const here = vectorOf(now);
  const along = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const around = Math.cos(60 * RAD);
  let best = vectors[0];
  let [most, nearest] = [0, -Infinity];
  for (const middle of vectors) {
    const count = vectors.filter((other) => along(middle, other) >= around).length;
    const near = along(here, middle);
    if (count > most || (count === most && near > nearest)) [best, most, nearest] = [middle, count, near];
  }
  const sum: Vector = [0, 0, 0];
  for (const other of vectors) {
    if (along(best, other) >= around) for (const axis of [0, 1, 2]) sum[axis] += other[axis];
  }
  const length = Math.hypot(sum[0], sum[1], sum[2]);
  const [x, y, z] = length > 1e-9 ? [sum[0] / length, sum[1] / length, sum[2] / length] : best;
  return { lat: Math.asin(clamp(z, -1, 1)) / RAD, lng: Math.atan2(y, x) / RAD };
}

/**
 * The order in which the list beside the globe names what is on in the world: what is featured first, and within
 * that and after it whatever is nearest to the place in the middle of the globe, so the list begins with what
 * the visitor is looking at and goes on round the Earth from there. Equally near, the sooner comes first. The
 * same title never follows itself where another could: a sample that is on in four cities is not the first
 * four lines of the world.
 */
export function worldOrder<T extends LatLng & { id: number; title: string; featured: boolean; startsAt: string }>(all: ReadonlyArray<T>, middle: LatLng): T[] {
  const left = all
    .map((one) => ({ one, far: angleBetween(middle, one) }))
    .sort((a, b) => Number(b.one.featured) - Number(a.one.featured) || a.far - b.far || a.one.startsAt.localeCompare(b.one.startsAt) || a.one.id - b.one.id)
    .map(({ one }) => one);
  const ordered: T[] = [];
  while (left.length) {
    const last = ordered[ordered.length - 1];
    // The next of another title, as long as it is of the same kind as the one whose turn it is: nothing jumps ahead of what is featured.
    const next = last ? left.findIndex((one) => one.title !== last.title && one.featured === left[0].featured) : 0;
    ordered.push(...left.splice(Math.max(0, next), 1));
  }
  return ordered;
}

/** A view part of the way from one to another, the short way round the globe. `share` runs from 0 to 1. */
export function viewBetween(from: GlobeView, to: GlobeView, share: number): GlobeView {
  const turn = wrapLng(to.lng - from.lng);
  return { lat: from.lat + (to.lat - from.lat) * share, lng: wrapLng(from.lng + turn * share), zoom: from.zoom + (to.zoom - from.zoom) * share };
}

/** Something to mark on the globe. */
export interface Spot extends LatLng {
  id: number;
}

/** One mark on the globe: where it stands, and everything it stands for, in the order it was given. */
export interface Mark extends LatLng {
  ids: number[];
}

/**
 * Join what would lie on one another into one mark. Two spots share a mark when the angle between them, seen from
 * the middle of the Earth, is within `reach` (in radians) of the first spot of that mark. So the marks depend on
 * how large the globe is and not on how it is turned: turning it never regroups them. The spots that come first
 * get their marks first; a mark stands in the middle of what it stands for.
 */
export function joinSpots(spots: ReadonlyArray<Spot>, reach: number): Mark[] {
  const near = Math.cos(reach);
  const groups: { first: Vector; sum: Vector; ids: number[] }[] = [];
  for (const spot of spots) {
    const at = vectorOf(spot);
    let home: (typeof groups)[number] | null = null;
    let closest = near;
    for (const group of groups) {
      const along = at[0] * group.first[0] + at[1] * group.first[1] + at[2] * group.first[2];
      if (along >= closest) [home, closest] = [group, along];
    }
    if (home) {
      home.sum = [home.sum[0] + at[0], home.sum[1] + at[1], home.sum[2] + at[2]];
      home.ids.push(spot.id);
    } else {
      groups.push({ first: at, sum: at, ids: [spot.id] });
    }
  }
  return groups.map(({ first, sum, ids }) => {
    // Spots on opposite sides of the Earth have no middle; they cannot share a mark either, but the first spot is a safe answer.
    const length = Math.hypot(sum[0], sum[1], sum[2]);
    const [x, y, z] = length > 1e-9 ? [sum[0] / length, sum[1] / length, sum[2] / length] : first;
    return { lat: Math.asin(clamp(z, -1, 1)) / RAD, lng: Math.atan2(y, x) / RAD, ids };
  });
}

/**
 * Of some points, the one an arrow key steps to from one of them: the nearest of those that lie more in the
 * direction of the arrow than beside it, with a point straight ahead counting as nearer than one as far off to
 * the side. Answers its place among the points, or -1 where nothing lies that way. The points are in pixels,
 * `null` for one that is not to be seen; the direction is (1, 0) for right, (0, 1) for down, and so on.
 */
export function stepTowards(points: ReadonlyArray<readonly [number, number] | null>, from: number, right: number, down: number): number {
  const start = points[from];
  if (!start) return -1;
  let best = -1;
  let nearest = Infinity;
  points.forEach((point, i) => {
    if (!point || i === from) return;
    const [x, y] = [point[0] - start[0], point[1] - start[1]];
    const ahead = x * right + y * down;
    const beside = Math.abs(x * down - y * right);
    if (ahead <= 0.5 || beside > ahead) return;
    const far = Math.hypot(ahead, 2 * beside);
    if (far < nearest) [best, nearest] = [i, far];
  });
  return best;
}

/**
 * The smallest stretch of flat map that holds some places, or nothing where there are none. Longitudes are
 * counted on from the first place the short way round, so neighbours across the date line stay neighbours:
 * the box may then reach beyond 180° east or west, which a flat map that repeats sideways takes as it is.
 */
export function boxAround(places: ReadonlyArray<LatLng>): { south: number; west: number; north: number; east: number } | null {
  if (!places.length) return null;
  const lats = places.map((p) => p.lat);
  const lngs = places.map((p) => places[0].lng + wrapLng(p.lng - places[0].lng));
  return { south: Math.min(...lats), west: Math.min(...lngs), north: Math.max(...lats), east: Math.max(...lngs) };
}

/** Something that starts fast and comes to rest: how far along it is when `share` of its time has passed. */
export const easeOut = (share: number): number => 1 - (1 - clamp(share, 0, 1)) ** 3;

// ---- The stars around the Earth ----

/** One star: where it is, in pixels right and down of the middle of the map, how large and how bright. */
export interface Star {
  x: number;
  y: number;
  radius: number;
  /** From 0, not there, to 1, as bright as a star gets. */
  light: number;
  /** Which of the colours of the stars it has, from 0 to 1. */
  tint: number;
  /** The few brightest have a faint halo, this many times their own size. */
  halo: number;
}

/** The sky is laid out in squares of this many pixels, counted from the middle of the map. A square holds one star or none. */
const STAR_CELL = 54;
/** The share of the squares that hold a star: few enough that the field is felt more than seen. */
const STAR_SHARE = 0.4;

/** The same "random" number from 0 to 1 every time for the same three numbers, so the sky is the same for every visitor on every visit. */
function chance(a: number, b: number, salt: number): number {
  let n = Math.imul(a + 7919, 73856093) ^ Math.imul(b + 104729, 19349663) ^ Math.imul(salt + 1, 83492791);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = Math.imul(n ^ (n >>> 15), 2246822519);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

/**
 * The stars of a map of a size. They are counted from the middle of the map, so a larger map shows more sky
 * around the same stars and none of them moves when the window is resized. `covered` is the radius the Earth
 * never falls short of: what lies inside it is never seen, and is left out.
 */
export function starsFor(width: number, height: number, covered = 0): Star[] {
  const stars: Star[] = [];
  const [across, down] = [Math.ceil(width / 2 / STAR_CELL), Math.ceil(height / 2 / STAR_CELL)];
  for (let j = -down; j < down; j++) {
    for (let i = -across; i < across; i++) {
      if (chance(i, j, 0) >= STAR_SHARE) continue;
      // Anywhere in its square but right at the edge, so that no two stars of neighbouring squares touch.
      const x = (i + 0.1 + 0.8 * chance(i, j, 1)) * STAR_CELL;
      const y = (j + 0.1 + 0.8 * chance(i, j, 2)) * STAR_CELL;
      if (Math.abs(x) > width / 2 || Math.abs(y) > height / 2 || Math.hypot(x, y) < covered) continue;
      const kind = chance(i, j, 3);
      const shade = chance(i, j, 4);
      const tint = chance(i, j, 5);
      // Most are faint points, some are plain to see, and one in a dozen is bright enough to have a halo.
      if (kind < 0.58) stars.push({ x, y, radius: 0.65 + 0.2 * shade, light: 0.3 + 0.22 * shade, tint, halo: 0 });
      else if (kind < 0.91) stars.push({ x, y, radius: 0.85 + 0.25 * shade, light: 0.52 + 0.26 * shade, tint, halo: 0 });
      else stars.push({ x, y, radius: 1.2 + 0.4 * shade, light: 0.82 + 0.16 * shade, tint, halo: 3.6 });
    }
  }
  return stars;
}
