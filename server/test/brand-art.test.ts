import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BITS, DIAL, HALFTONE } from '../../src/lib/brand-art';

/*
 * The dial of the logo, as scripts/build-halftone.cjs hands it to the app. The owner asked for things that numbers
 * can hold it to: it starts white and ends almost black; its pattern of triangles runs through the whole arch; and
 * the pattern is all but gone only at the very end of the white. The two bits cut off the T and the S wear the same
 * dial laid out straight, and are held to the same.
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

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
/** The colour of the dial a share of the way round (0 to 1), from its stops. */
function colourAt(share: number): string {
  const s = Math.min(Math.max(share, 0), 1);
  const i = Math.max(1, DIAL.stops.findIndex(([place]) => place >= s));
  const [from, a] = [DIAL.stops[i - 1][0], channels(DIAL.stops[i - 1][1])];
  const [to, b] = [DIAL.stops[i][0], channels(DIAL.stops[i][1])];
  const along = to > from ? (s - from) / (to - from) : 0;
  return `#${a.map((v, k) => Math.round(v + (b[k] - v) * along).toString(16).padStart(2, '0')).join('')}`;
}
/** How far apart two colours are for the eye: from 1 (the same) to 21 (black on white). */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const mean = (all: number[]) => all.reduce((sum, n) => sum + n, 0) / all.length;

/** A triangle of the dial in the ring's own measure, with its colour, how far round the dial its middle lies and how well it shows there. */
type OnDial = { corners: Triangle; fill: string; share: number; shows: number; area: number };
const onDial: OnDial[] = HALFTONE.layers
  .flatMap((layer) => trianglesOf(layer.d).map((t) => ({ fill: layer.fill, corners: t.map(([x, y]) => [x * HALFTONE.scale, y * HALFTONE.scale]) as Triangle })))
  .map(({ fill, corners }) => {
    const [x, y] = [mean(corners.map((c) => c[0])), mean(corners.map((c) => c[1]))];
    let angle = (Math.atan2(y - 50, x - 50) * 180) / Math.PI;
    while (angle < RING.from) angle += 360;
    const share = (angle - RING.from) / (RING.to - RING.from);
    const out = Math.hypot(x - 50, y - 50);
    const area = (Math.abs(corners[1][1] - corners[0][1]) * Math.abs(corners[2][0] - corners[1][0])) / 2;
    return { corners, fill, share, shows: contrast(fill, colourAt(share)), area, out };
  })
  // Only those whose middle lies on the ring: the sheet is a square, and the ring is cut out of it.
  .filter(({ share, out }) => share <= 1 && out >= RING.inner && out <= RING.outer);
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

test('the pattern of triangles runs through the whole arch of the dial', () => {
  assert.ok(onDial.length >= 40, `only ${onDial.length} triangles on the dial`);
  const all = HALFTONE.layers.flatMap((layer) => trianglesOf(layer.d).map((t) => t.map(([x, y]) => [x * HALFTONE.scale, y * HALFTONE.scale]) as Triangle));
  // Every tenth of the way round has triangles of its own, and they take up a fair part of the ring there.
  for (let tenth = 0; tenth < 10; tenth++) {
    const [from, to] = [tenth / 10, (tenth + 1) / 10];
    const here = onDial.filter(({ share }) => share >= from && share < to);
    assert.ok(here.length >= 3, `only ${here.length} triangles lie between ${from} and ${to} of the way round the dial`);
    const places = placesOnRing(from + 0.005, to - 0.005);
    const part = covered(all, places) / places.length;
    assert.ok(part > 0.07, `triangles take up only ${(part * 100).toFixed(1)} percent of the ring between ${from} and ${to} of the way round`);
  }
  // They grow along it, as on every fade: at its dark end they are several times the size they have at its start.
  const [start, end] = [onDial.filter(({ share }) => share < 0.2), onDial.filter(({ share }) => share > 0.8)].map((part) => mean(part.map(({ area }) => area)));
  assert.ok(end > 3 * start, `at the dark end a triangle covers ${end.toFixed(1)}, at the start ${start.toFixed(1)}: they hardly grow`);
});

test('the pattern is all but gone at the very end of the white, and shows from there on until the dial itself is almost black', () => {
  // At the very end of the white, the start of the dial, a triangle can hardly be told from the ring.
  const veryEnd = onDial.filter(({ share }) => share < 0.05);
  assert.ok(veryEnd.length >= 2);
  veryEnd.forEach(({ fill, shows }) => assert.ok(shows <= 1.06, `at the very end of the white a triangle in ${fill} stands out ${shows.toFixed(2)} to 1`));
  // Along the white it comes up little by little: every stretch shows more than the one before.
  const stretches = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4].map((from, i, all) => onDial.filter(({ share }) => share >= from && share < (all[i + 1] ?? 0.5)));
  const showing = [mean(veryEnd.map(({ shows }) => shows)), ...stretches.map((part) => mean(part.map(({ shows }) => shows)))];
  showing.forEach((shows, i) => assert.ok(i === 0 || shows > showing[i - 1], `the pattern does not come up steadily along the white: ${showing.map((n) => n.toFixed(2)).join(', ')}`));
  // From a tenth of the way on it is there to be seen, and on the blues it stands out strongly.
  onDial.filter(({ share }) => share >= 0.1 && share <= 0.88).forEach(({ fill, share, shows }) => assert.ok(shows >= 1.15, `${share.toFixed(2)} of the way round a triangle in ${fill} stands out only ${shows.toFixed(2)} to 1`));
  onDial.filter(({ share }) => share >= 0.45 && share <= 0.75).forEach(({ fill, share, shows }) => assert.ok(shows >= 2.4, `on the blues, ${share.toFixed(2)} of the way round, a triangle in ${fill} stands out only ${shows.toFixed(2)} to 1`));
  // Every triangle is painted in a colour of the dial itself, from further on: never lighter than the ring under it.
  onDial.forEach(({ fill, share }) => assert.ok(luminance(fill) <= luminance(colourAt(share)) + 0.0001, `${share.toFixed(2)} of the way round a triangle in ${fill} is lighter than the dial there`));
});

test('the rim of the dial follows the ring just inside its outline', () => {
  const numbers = DIAL.rim.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  assert.ok(numbers.every((n) => n >= 0 && n <= 100), 'the rim leaves the box of the O');
  assert.ok(DIAL.rim.width <= 1.5 && DIAL.rim.opacity < 0.6, 'the rim is no hairline');
});

test('the bits cut off the T and the S wear the dial from left to right, pattern and all', () => {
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
    // The pattern runs all the way across, in the dial's own colours, and is all but gone at the white end only.
    const triangles = field.layers.flatMap((layer) => trianglesOf(layer.d).map((t) => ({ fill: layer.fill, share: mean(t.map(([x]) => x)) / field.width })));
    assert.ok(triangles.length >= 30, `${which} has only ${triangles.length} triangles`);
    for (let fifth = 0; fifth < 5; fifth++) assert.ok(triangles.some(({ share }) => share >= fifth / 5 && share < (fifth + 1) / 5), `no triangle lies in fifth number ${fifth + 1} of ${which}`);
    triangles.filter(({ share }) => share < 0.05).forEach(({ fill, share }) => assert.ok(contrast(fill, colourAt(share)) <= 1.06, `at the white end of ${which} a triangle stands out`));
    triangles.filter(({ share }) => share >= 0.1 && share <= 0.88).forEach(({ fill, share }) => assert.ok(contrast(fill, colourAt(share)) >= 1.15, `${share.toFixed(2)} of the way across ${which} a triangle in ${fill} can hardly be seen`));
    // The rim lies inside the outline.
    const rim = cornersOf(bit.rim);
    assert.ok(rim.length >= 3 && rim.every(([x, y]) => x > bit.fade.from && x < bit.fade.to && y > Math.min(...ys) && y < Math.max(...ys)), `the rim of ${which} leaves it`);
  }
  // Only the S's lies moved out from where it was cut; the T's is drawn where it lies.
  assert.equal(BITS[0].move, null);
  assert.deepEqual(BITS[1].move, [6, -4]);
});
