import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BITS, DIAL, HALFTONE } from '../../src/lib/brand-art';

/*
 * The dial of the logo, as scripts/build-halftone.cjs hands it to the app. The owner asked for three things that
 * numbers can hold it to: it starts white, with no triangle on the white; it ends almost black; and in its last
 * fifth, which is also the last of the five pieces it is cut into, no triangle is left. The two bits cut off the
 * T and the S wear the same dial laid out straight, and are held to the same.
 */

type Point = [number, number];
type Triangle = [Point, Point, Point];

/**
 * The triangles of a shape as the script writes them: a start ("M" by its place, "m" as steps from the start of
 * the one before), down the upright side ("v"), across to the tip ("l"), and closed.
 */
function trianglesOf(d: string): Triangle[] {
  const all: Triangle[] = [];
  let start: Point = [0, 0];
  for (const [, move, x, y, down, across, up] of d.matchAll(/([Mm])(-?[\d.]+) ?(-?[\d.]+)v(-?[\d.]+)l(-?[\d.]+) ?(-?[\d.]+)z/g)) {
    start = move === 'M' ? [Number(x), Number(y)] : [start[0] + Number(x), start[1] + Number(y)];
    const foot: Point = [start[0], start[1] + Number(down)];
    all.push([start, foot, [foot[0] + Number(across), foot[1] + Number(up)]]);
  }
  // Nothing of the shape may be left over: every letter of it was a triangle.
  assert.equal(d.replace(/[Mm]-?[\d.]+ ?-?[\d.]+v-?[\d.]+l-?[\d.]+ ?-?[\d.]+z/g, ''), '', 'the shape holds something that is not a triangle');
  return all;
}

function within([a, b, c]: Triangle, [x, y]: Point): boolean {
  const side = (p: Point, q: Point) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
  const [s1, s2, s3] = [side(a, b), side(b, c), side(c, a)];
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}

const luminance = (hex: string): number => {
  const linear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((at) => linear(parseInt(hex.slice(at, at + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// The ring of the O in its box of 100 units: a slice of 40 degrees is missing at the bottom, and its colours run
// clockwise from 110 degrees (lower left) to 430 (lower right).
const RING = { outer: 50, inner: 28, from: 110, to: 430 };
/** A place on the ring: a share of the way round its colours, and how far out between its inner and outer edge. */
function onRing(share: number, out: number): Point {
  const angle = ((RING.from + share * (RING.to - RING.from)) * Math.PI) / 180;
  const r = RING.inner + out * (RING.outer - RING.inner);
  return [50 + r * Math.cos(angle), 50 + r * Math.sin(angle)];
}
/** Places all over a stretch of the ring, a third of a unit apart or closer. */
function placesOnRing(from: number, to: number): Point[] {
  const places: Point[] = [];
  for (let share = from; share <= to; share += 0.001) for (let out = 0; out <= 1; out += 0.015) places.push(onRing(share, out));
  return places;
}

/** The corners of an outline of straight sides and bows: where each "M", "L" and "A" of it ends. */
const cornersOf = (d: string): Point[] => [...d.matchAll(/(?:[ML]|A[\d.]+ [\d.]+ 0 [01] [01] )(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

const dialTriangles = HALFTONE.layers.flatMap((layer) => trianglesOf(layer.d).map((t) => t.map(([x, y]) => [x * HALFTONE.scale, y * HALFTONE.scale]) as Triangle));
const covered = (triangles: Triangle[], places: Point[]) => places.filter((place) => triangles.some((t) => within(t, place))).length;

test('the dial starts white, stays white for its first stretch and ends almost black', () => {
  const first = DIAL.stops[0];
  const last = DIAL.stops[DIAL.stops.length - 1];
  assert.deepEqual([first[0], first[1]], [0, '#ffffff']);
  assert.equal(last[0], 1);
  assert.ok(luminance(last[1]) < 0.005, `the dial ends in ${last[1]}, which is not almost black`);
  // White for the first fifth of the way at the least.
  const stillWhite = DIAL.stops.filter(([, colour]) => colour === '#ffffff').map(([place]) => place);
  assert.ok(Math.max(...stillWhite) >= 0.2, 'the white stretch is shorter than a fifth of the dial');
  // Never lighter again once it has begun to darken.
  const lights = DIAL.stops.map(([, colour]) => luminance(colour));
  lights.forEach((light, i) => assert.ok(i === 0 || light <= lights[i - 1], `the dial gets lighter again at its stop number ${i}`));
  // The slices it is painted with run the same way: the first white, the last almost black.
  assert.equal(DIAL.colours[0], '#ffffff');
  assert.ok(luminance(DIAL.colours[DIAL.colours.length - 1]) < 0.01);
});

test('the triangles of the dial lie on its blues only: none on the white, and none in its last fifth', () => {
  assert.ok(dialTriangles.length > 12, `only ${dialTriangles.length} triangles on the dial`);
  // The white stretch and the palest blue after it.
  assert.equal(covered(dialTriangles, placesOnRing(0, 0.45)), 0, 'a triangle lies on the light start of the dial');
  // The last fifth by length, and the last of the five pieces, which begins at 365 degrees.
  const lastPiece = (365 - RING.from) / (RING.to - RING.from);
  assert.ok(lastPiece < 0.8);
  assert.equal(covered(dialTriangles, placesOnRing(lastPiece, 1)), 0, 'a triangle lies in the last fifth of the dial');
  // And they are there in between.
  const blues = placesOnRing(0.55, 0.72);
  const share = covered(dialTriangles, blues) / blues.length;
  assert.ok(share > 0.15, `the triangles cover only ${(share * 100).toFixed(1)} percent of the blues`);
});

test('the triangles of the dial are laid on ever more faintly towards the dark, never more strongly', () => {
  const strengths = HALFTONE.layers.map((layer) => layer.opacity);
  assert.ok(strengths.length >= 4, 'the triangles leave in fewer than four steps');
  assert.deepEqual(strengths, [...strengths].sort((a, b) => b - a));
  assert.ok(strengths.every((s) => s > 0 && s <= 0.5));
  // How far round the dial the triangles of each layer lie, by their middles: the fainter, the further.
  const furthest = HALFTONE.layers.map((layer) => {
    const shares = trianglesOf(layer.d)
      .map((t) => [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3].map((n) => n * HALFTONE.scale))
      .filter(([x, y]) => Math.hypot(x - 50, y - 50) >= RING.inner && Math.hypot(x - 50, y - 50) <= RING.outer)
      .map(([x, y]) => {
        let angle = (Math.atan2(y - 50, x - 50) * 180) / Math.PI;
        while (angle < RING.from) angle += 360;
        return (angle - RING.from) / (RING.to - RING.from);
      });
    return shares.length ? Math.max(...shares) : null;
  });
  const seen = furthest.filter((share): share is number => share !== null);
  assert.ok(seen.length >= 3);
  assert.ok(seen.every((share) => share < 0.78), 'the middle of a triangle lies where the dial should be clean');
});

test('the rim of the dial follows the ring just inside its outline', () => {
  const numbers = DIAL.rim.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  assert.ok(numbers.every((n) => n >= 0 && n <= 100), 'the rim leaves the box of the O');
  assert.ok(DIAL.rim.width <= 1.5 && DIAL.rim.opacity < 0.6, 'the rim is no hairline');
});

test('the bits cut off the T and the S wear the dial from left to right, with no triangle on their white or in their last fifth', () => {
  assert.equal(BITS.length, 2);
  for (const [i, bit] of BITS.entries()) {
    const which = i === 0 ? 'the bit of the T' : 'the bit of the S';
    const width = bit.fade.to - bit.fade.from;
    assert.ok(width > 10, `${which} is no wider than ${width}`);
    // Its outline lies between the two edges its colours run between.
    const xs = cornersOf(bit.d).map(([x]) => x);
    assert.ok(xs.length >= 3 && xs.every((x) => x >= bit.fade.from - 0.01 && x <= bit.fade.to + 0.01), `${which} reaches beyond its colours`);
    // The sheet of triangles covers the whole bit and starts at its left edge.
    const { field } = bit;
    assert.ok(Math.abs(field.x * field.scale - bit.fade.from) < 0.05, `the triangles of ${which} do not start at its left edge`);
    assert.ok(Math.abs(field.width * field.scale - width) < 0.05, `the triangles of ${which} are not as wide as it is`);
    const ys = cornersOf(bit.d).map(([, y]) => y);
    assert.ok(field.y * field.scale <= Math.min(...ys) + 0.01 && (field.y + field.height) * field.scale >= Math.max(...ys) - 0.01, `the triangles of ${which} do not cover its height`);
    // Where they lie, as shares of the way across.
    const triangles = field.layers.flatMap((layer) => trianglesOf(layer.d));
    assert.ok(triangles.length >= 6, `${which} has only ${triangles.length} triangles`);
    const reach = triangles.flatMap((t) => t.map(([x]) => x / field.width));
    assert.ok(Math.min(...reach) > 0.45, `a triangle lies on the light start of ${which}`);
    assert.ok(Math.max(...reach) < 0.8, `a triangle lies in the last fifth of ${which}`);
    // The rim lies inside the outline.
    const rim = cornersOf(bit.rim);
    assert.ok(rim.length >= 3 && rim.every(([x, y]) => x > bit.fade.from && x < bit.fade.to && y > Math.min(...ys) && y < Math.max(...ys)), `the rim of ${which} leaves it`);
  }
  // Only the S's lies moved out from where it was cut; the T's is drawn where it lies.
  assert.equal(BITS[0].move, null);
  assert.deepEqual(BITS[1].move, [6, -4]);
});
