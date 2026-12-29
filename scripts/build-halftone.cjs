/*
 * The field of triangles that lies over every fade in the brand, and the dial of the logo.
 *
 * THE FIELD is a halftone, the way a newspaper prints a grey: a sheet of triangles standing on their sides, every one
 * shrunk about its own middle. On the left, where a fade is bright, they are specks with the bright colour all around
 * them. Towards the right they grow until they all but touch, and only hairlines of the bright colour are left
 * between them. So the triangles themselves carry the fade from light to dark, and the pattern shows on all of it.
 * No two are quite the same size, as if the sheet were cut by hand.
 *
 * A strip of that sheet is as wide as whatever it lies on and repeats downwards without a seam. This script draws
 * strips with more or fewer columns, for wide things and narrow ones, and writes them out:
 *
 *   src/halftone.css         the strips as pictures for CSS backgrounds
 *   src/lib/brand-art.ts     the dial, its field and the two cut-off bits of the letters, for the logo drawn in the app
 *
 * THE DIAL is the O of the logo read as a gauge: its colours run round the ring from white at the lower left, over
 * the top, to a navy that is almost black at the lower right, each fading into the next. A picture file cannot say "fade
 * round a circle", so the dial is a fan of slices, each a step further along the colours, and the ring is painted
 * with that fan. The corner cut off the T and the tip cut off the S wear the same colours and the same field, from
 * left to right. This script is the one place that knows the dial and the two bits: it hands them to the app, and
 * draws them and the field into the two pictures that are files of their own, between the marked lines in each:
 *
 *   public/favicon.svg       the icon in the browser tab
 *   docs/ots-logo.svg        the banner at the top of the README
 *
 * Run it with `node scripts/build-halftone.cjs` after changing a number below.
 */
const fs = require('node:fs');
const path = require('node:path');

// ---- The field -----------------------------------------------------------------------------------------------------

const SIDE = 60; // a triangle's side, which stands upright, in the strip's own units
const RISE = 52; // its width: near enough to equilateral, and a whole number

const SMALLEST = 0.1; // how much of its place a triangle fills at the bright end
const LARGEST = 0.93; // and at the dark end: not all of it, so that hairlines of the bright colour stay between them
const WOBBLE = 0.06; // how far one triangle's size may stray from its neighbours'
const LEAST = 0.07; // a triangle smaller than this is left out: it would be a speck of dust
// The strip repeats after this many triangles downwards. The sizes stray differently in each, so the eye finds no repeat.
const ROWS = 4;
// The name of the one layer of a sheet that does not sort its triangles.
const ONE_LAYER = 'all';

const wrap = (n, size) => ((n % size) + size) % size;

/** The same "random" number from 0 to 1 every time for the same three numbers, so a strip never changes between builds. */
function chance(a, b, salt) {
  let n = Math.imul(a + 1, 73856093) ^ Math.imul(b + 1, 19349663) ^ Math.imul(salt + 1, 83492791);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = Math.imul(n ^ (n >>> 15), 2246822519);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

// Places are written in tenths of a unit: a twentieth of a pixel or less on any screen.
const tenths = (n) => Math.round(n * 10);
/** Numbers one after the other as a path takes them, as short as they can be written: ".5" for 0.5, and no space before a minus. */
const numbers = (...all) =>
  all
    .map((n) => String(n / 10).replace(/^(-?)0\./, '$1.'))
    .map((text, i) => (i > 0 && !text.startsWith('-') ? ` ${text}` : text))
    .join('');

/**
 * A strip of the field, `columns` triangles wide. It is `columns * RISE` units wide and repeats downwards.
 * `grow` bends how fast the triangles grow on the way: 1 is evenly, more keeps them small for longer.
 *
 * A sheet may say for itself how large the triangle at a place is (`sizeAt`), and which layer it belongs to
 * (`layerAt`: the dial's sheet sorts its triangles by their colour). Each layer is one shape. A sheet that says
 * nothing has one layer, and `d` is its shape.
 */
function strip(columns, { rows = ROWS, grow = 1, from = SMALLEST, to = LARGEST, sizeAt = null, layerAt = null } = {}) {
  const width = columns * RISE;
  const height = rows * SIDE;
  // One shape for every layer. `before` is where the triangle before began: each one is written as steps from
  // there, which takes fewer digits than its place on the strip. The first of a column has nothing before it and is
  // written by its place.
  const shapes = new Map();
  const shapeOf = (layer) => shapes.get(layer) ?? shapes.set(layer, { d: '', before: null }).get(layer);

  function triangle(a, b, c, column, row, kind) {
    const middle = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    const along = middle[0] / width;
    const stray = (chance(wrap(row, rows), column * 2 + kind, 11) * 2 - 1) * WOBBLE;
    // Nothing for a size, or for a layer, means no triangle there.
    const wish = sizeAt ? sizeAt(middle[0], middle[1]) : from + (to - from) * along ** grow;
    const layer = layerAt ? layerAt(middle[0], middle[1]) : ONE_LAYER;
    if (!wish || layer == null) return;
    const size = Math.min(0.97, wish + stray);
    if (size < LEAST) return;
    const [top, foot, tip] = [a, b, c].map((p) => [tenths(middle[0] + (p[0] - middle[0]) * size), tenths(middle[1] + (p[1] - middle[1]) * size)]);
    // Only what shows in the strip is drawn; a triangle the top or bottom edge cuts is drawn at both.
    if (foot[1] <= 0 || top[1] >= height * 10) return;
    // Down its upright side, across to its tip, and closed: "m" and "l" count from where the pen is, and closing puts it back at the start.
    const shape = shapeOf(layer);
    shape.d += `${shape.before ? `m${numbers(top[0] - shape.before[0], top[1] - shape.before[1])}` : `M${numbers(...top)}`}v${numbers(foot[1] - top[1])}l${numbers(tip[0] - foot[0], tip[1] - foot[1])}z`;
    shape.before = top;
  }

  for (let column = 0; column < columns; column += 1) {
    const left = column * RISE;
    const right = left + RISE;
    // Every column starts from its place on the strip again, so that whatever a browser loses in adding up the steps
    // never grows across the strip.
    for (const shape of shapes.values()) shape.before = null;
    // On every second upright line the corners sit half a side lower.
    const onLeft = (column % 2) * (SIDE / 2);
    const onRight = ((column + 1) % 2) * (SIDE / 2);
    for (let row = -1; row <= rows; row += 1) {
      // Pointing right: its side on the left line, its tip on the right one.
      triangle([left, row * SIDE + onLeft], [left, (row + 1) * SIDE + onLeft], [right, row * SIDE + onLeft + SIDE / 2], column, row, 0);
      // Pointing left: its side on the right line, its tip on the left one.
      triangle([right, row * SIDE + onRight], [right, (row + 1) * SIDE + onRight], [left, row * SIDE + onRight + SIDE / 2], column, row, 1);
    }
  }
  return { width, height, d: shapes.get(ONE_LAYER)?.d ?? '', layers: [...shapes].map(([layer, shape]) => ({ layer, d: shape.d })) };
}

/** A strip as a picture, its triangles in one colour. */
const picture = (s, fill, opacity) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${s.width}" height="${s.height}" viewBox="0 0 ${s.width} ${s.height}"><path fill="${fill}" fill-opacity="${opacity}" d="${s.d}"/></svg>`;

const asUrl = (svg) => `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}")`;

// On a dark fade the triangles are the darkest navy; on a light one, the blue the light fade runs into.
const INK = '#02061c';
const SKY = '#2f74e6';
// How strongly they are laid on. Behind whole pages, where text is read on top of them, a little less.
const ON_PAGE = 0.46;
const ON_DARK = 0.5;
const ON_LIGHT = 0.2;

// The page's strip is as wide as the window, so a wider window gets one with more columns: a triangle stays between
// about 36 and 52 pixels wide on every screen up to 3900 pixels, which takes in a 4K monitor at its full width. Each
// strip has about a third more columns than the one before it, so a window that is dragged wider never sees the
// triangles shrink by more than that at once.
// The widest strip repeats after two triangles downwards, not four. It is the largest by far and only the widest
// screens ever show it; with four rows it alone would add a third to this stylesheet, with two it adds a sixth.
const PAGE = [
  { upTo: 450, columns: 9 },
  { upTo: 600, columns: 12 },
  { upTo: 800, columns: 16 },
  { upTo: 1100, columns: 22 },
  { upTo: 1500, columns: 30 },
  { upTo: 2000, columns: 40 },
  { upTo: 2800, columns: 54 },
  { upTo: Infinity, columns: 78, rows: 2 },
];
// Things inside a page are narrower: banners and cards; buttons as wide as their card, which are wide but low, and
// buttons only as wide as their words; and pills, pins and tiles. Each gets the strip that leaves its triangles
// some 9 to 30 pixels wide: smaller ones are dust, larger ones no longer read as a field on so small a thing.
// A wide page stretches a few of them further (a group's clock and the button under it are 734 pixels on a laptop):
// those go up to 60, a little coarser than the page around them, and are too few for a strip of their own.
const MEDIUM = 12;
const WIDE_BUTTON = 14;
const BUTTON = 8;
const SMALL = 6;

const root = path.join(__dirname, '..');
const note = 'Made by scripts/build-halftone.cjs. Change the numbers there and run it again; do not edit this file by hand.';

const pageRule = ({ columns, rows }) => `--tri-page-img: ${asUrl(picture(strip(columns, { rows }), INK, ON_PAGE))};`;
const css =
  `/* ${note} */\n\n:root {\n` +
  `  /* The field of triangles as strips: small on the left, large on the right, repeating downwards. */\n` +
  `  --tri-md-img: ${asUrl(picture(strip(MEDIUM), INK, ON_DARK))};\n` +
  `  --tri-btn-wide-img: ${asUrl(picture(strip(WIDE_BUTTON, { rows: 2 }), INK, ON_DARK))};\n` +
  `  --tri-btn-img: ${asUrl(picture(strip(BUTTON, { rows: 2 }), INK, ON_DARK))};\n` +
  `  --tri-sm-img: ${asUrl(picture(strip(SMALL), INK, ON_DARK))};\n` +
  `  /* The same for light fades. */\n` +
  `  --tri-md-sky-img: ${asUrl(picture(strip(MEDIUM), SKY, ON_LIGHT))};\n` +
  `  --tri-btn-sky-img: ${asUrl(picture(strip(BUTTON, { rows: 2 }), SKY, ON_LIGHT))};\n` +
  `  --tri-sm-sky-img: ${asUrl(picture(strip(SMALL), SKY, ON_LIGHT))};\n` +
  `  /* The strip behind whole pages, by the width of the window. */\n` +
  `  ${pageRule(PAGE[PAGE.length - 1])}\n}\n` +
  PAGE.slice(0, -1)
    .reverse()
    .map((page) => `\n@media (max-width: ${page.upTo}px) {\n  :root {\n    ${pageRule(page)}\n  }\n}\n`)
    .join('');
fs.writeFileSync(path.join(root, 'src/halftone.css'), css);

// ---- The dial ------------------------------------------------------------------------------------------------------

// The ring of the O in its own box of 100 units. A slice of 40 degrees is missing at the bottom.
const RING = { outer: 50, inner: 28, from: 110, to: 430 };
// For the opening the ring is cut into five uneven pieces at these angles.
const CUTS = [RING.from, 172, 238, 297, 365, RING.to];

// The colours round the dial, from its start at the lower left to its end at the lower right, each with how far
// round it stands (0 to 1). The dial starts white and stays white for its first stretch; then it runs through baby
// blue and the blues of the brand and dives, over its last stretch, into a navy that is almost black. The same dial
// is worn everywhere: on the bar, the tiles, the icons, the opening, the banner, and as the sign that something loads.
const DIAL = [
  [0, '#ffffff'],
  [0.24, '#ffffff'],
  [0.4, '#c3e8ff'],
  [0.55, '#74bbfd'],
  [0.69, '#2f74e6'],
  [0.82, '#173a9c'],
  [0.92, '#0a1650'],
  [1, '#03061a'],
];
// The field on the dial follows the dial, not the page, and it runs through all of it, from one end of the ring to
// the other. Every triangle is painted in the dial's own colour from a stretch further on (`ahead`, as a share of
// the dial), so the triangles carry each colour into the one before it, as they carry every fade of the brand. On
// the blues that sets them off strongly. On the white stretch the colour from further on is the palest blue and
// then white itself, so there the pattern thins away and is all but gone at the very end of the white, the dial's
// start. At the other end both the ring and its triangles arrive at the almost black the dial ends in.
// The triangles grow along the dial as on every fade: `smallest` at its start, `largest` from `grown` on.
// The colours come in `steps` steps, each a layer of the sheet.
const ON_DIAL = { columns: 8, smallest: 0.3, largest: 0.93, grown: 0.86, ahead: 0.22, steps: 25, opacity: 1 };
// A hairline of light just inside the ring's outline, like the bezel of a gauge. On the white stretch it cannot be
// seen; round the dark end it is what still draws the O where the ground behind it is as dark as the dial.
const RIM = { inset: 0.7, width: 1.1, stroke: '#b8e3ff', opacity: 0.42 };

const rad = (deg) => (deg * Math.PI) / 180;
const at = (cx, cy, r, deg) => `${(cx + r * Math.cos(rad(deg))).toFixed(2)} ${(cy + r * Math.sin(rad(deg))).toFixed(2)}`;
/** A piece of the ring between two angles (degrees, clockwise, 0 = 3 o'clock). */
function ringPiece(from, to) {
  const { outer, inner } = RING;
  const large = to - from > 180 ? 1 : 0;
  return `M${at(50, 50, outer, from)}A${outer} ${outer} 0 ${large} 1 ${at(50, 50, outer, to)}L${at(50, 50, inner, to)}A${inner} ${inner} 0 ${large} 0 ${at(50, 50, inner, from)}Z`;
}
const WHOLE = ringPiece(RING.from, RING.to);
// The line the rim is drawn along: the ring's outline, moved inwards by the rim's inset on every side.
const RIM_LINE = (() => {
  const [outer, inner] = [RING.outer - RIM.inset, RING.inner + RIM.inset];
  // The two straight ends move inwards by the same distance, which is a wider angle on the small circle than on the large.
  const turn = (r) => (Math.asin(RIM.inset / r) * 180) / Math.PI;
  return `M${at(50, 50, outer, RING.from + turn(outer))}A${outer} ${outer} 0 1 1 ${at(50, 50, outer, RING.to - turn(outer))}L${at(50, 50, inner, RING.to - turn(inner))}A${inner} ${inner} 0 1 0 ${at(50, 50, inner, RING.from + turn(inner))}Z`;
})();
// Each piece runs half a degree under the next, so that no hairline shows where they have met.
const PIECES = CUTS.slice(0, -1).map((from, i) => ringPiece(from, CUTS[i + 1] + (i < CUTS.length - 2 ? 0.5 : 0)));

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The colour a share of the way round the dial (0 to 1). */
function colourAt(share) {
  const s = Math.min(Math.max(share, 0), 1);
  const i = Math.max(1, DIAL.findIndex(([place]) => place >= s));
  const [[from, a], [to, b]] = [DIAL[i - 1], DIAL[i]].map(([place, hex]) => [place, channels(hex)]);
  const along = to > from ? (s - from) / (to - from) : 0;
  return `#${a.map((v, k) => Math.round(v + (b[k] - v) * along).toString(16).padStart(2, '0')).join('')}`;
}

/*
 * The fan. Thin wedges laid side by side let the background through wherever two of them meet: each has a soft edge,
 * and two soft edges do not add up to a whole one. On a small logo that was every pixel of the ring. So the ring is
 * drawn in one piece, with one outline, and the dial is the paint it is filled with: a tile a little larger than the
 * O's box, in which every slice runs on under the slices that follow it. Where two slices meet there is always the
 * earlier one underneath, never the background.
 */
const STEP = 5; // degrees from one slice to the next
const REACH = 30; // how far each runs on: more than a pixel at the smallest size, and less than the gap at the bottom is wide
const EDGE = 10; // how far the tile reaches beyond the O's box, so that the ring's soft outline finds paint under it too
const MIDDLE = 50 + EDGE; // of the tile, where the slices meet
const SLICE = `M${MIDDLE} ${MIDDLE}h70L${at(MIDDLE, MIDDLE, 70, REACH)}Z`;
// The first slices lie in the gap in front of the ring's start, the last one runs on into the gap behind its end.
const LEAD = 3;
const START = RING.from - LEAD * STEP;
const SLICES = Math.round((RING.to - START) / STEP);

/** The colours of the slices, in the order they are laid down. */
const FAN = Array.from({ length: SLICES }, (_, i) => colourAt(((i - LEAD + 0.5) * STEP) / (RING.to - RING.from)));
/** What the ring is filled with should its paint ever not be found: the colour halfway round. */
const PLAIN = colourAt(0.5);

/** How large a triangle is a share of the way along the dial's colours (0 to 1). Beyond its two ends there is none. */
function sizeAlong(share) {
  if (share < 0 || share > 1) return 0;
  return ON_DIAL.smallest + (ON_DIAL.largest - ON_DIAL.smallest) * Math.min(share / ON_DIAL.grown, 1);
}
/** The colour it is painted in there: the dial's own from a stretch further on. Also the name of its layer. */
const inkAlong = (share) => colourAt(Math.round(share * ON_DIAL.steps) / ON_DIAL.steps + ON_DIAL.ahead);

/**
 * The field for the dial: the same sheet of triangles as a strip's, as wide and as high as the ring's box, but a
 * triangle's size and colour go by how far round the dial its middle lies, not by how far to the right.
 */
function dialField() {
  const across = ON_DIAL.columns * RISE;
  const middle = across / 2;
  const round = (x, y) => {
    // The angle of the place as the ring counts it: clockwise from 3 o'clock, starting at the ring's own start.
    let angle = (Math.atan2(y - middle, x - middle) * 180) / Math.PI;
    while (angle < RING.from) angle += 360;
    return (angle - RING.from) / (RING.to - RING.from);
  };
  return strip(ON_DIAL.columns, { rows: Math.ceil(across / SIDE), sizeAt: (x, y) => sizeAlong(round(x, y)), layerAt: (x, y) => inkAlong(round(x, y)) });
}
const dialStrip = dialField();
/** The shapes of the dial's kind of sheet, each with the colour it is painted in, for the app. */
const layersOf = (sheet) => sheet.layers.map(({ layer, d }) => ({ fill: layer, d }));
// In the logo's box the field is 100 units wide, as the ring is.
const DIAL_SCALE = Number((100 / dialStrip.width).toFixed(5));

/*
 * The two bits. The foot of the T's stem is cut off on a slant and the tip of the S's upper end is cut off, and
 * each piece lies a little way out from its letter (the letters themselves are drawn in src/components/Logo.tsx and
 * in the banner). The bits wear what the dial wears, from their left edge to their right: its colours, its
 * triangles all the way along, and its rim, which draws the dark end of a bit on a dark ground.
 */
const BIT_COLUMNS = 5; // triangles across a bit: small as it is, it shows a few of each size
const BIT_SHAPES = [
  // The T's: a corner with its upright side on the left.
  { corners: [[134, 79], [156, 107], [134, 107]] },
  // The S's: the last 26 degrees of the ring its upper bow is part of, moved up and to the right.
  { bow: { cx: 232.5, cy: 30.5, outer: 30.5, inner: 8.5, from: -61, to: -35 }, move: [6, -4] },
];

const two = (n) => Number(n.toFixed(2));
/** The outline of a shape with straight sides and corners turning the same way, moved inwards by `by` on every side. */
function inwards(corners, by) {
  const n = corners.length;
  // Twice the area, with its sign: which way round the corners go.
  const way = Math.sign(corners.reduce((sum, [x, y], i) => sum + x * corners[(i + 1) % n][1] - corners[(i + 1) % n][0] * y, 0));
  // Each side as a point on it and its direction, moved towards the inside.
  const sides = corners.map(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % n];
    const length = Math.hypot(nx - x, ny - y);
    const [dx, dy] = [(nx - x) / length, (ny - y) / length];
    return { x: x - dy * by * way, y: y + dx * by * way, dx, dy };
  });
  // A corner of the new outline is where two neighbouring sides now cross.
  return sides.map((a, i) => {
    const b = sides[(i + n - 1) % n];
    const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / (a.dx * b.dy - a.dy * b.dx);
    return [a.x + a.dx * t, a.y + a.dy * t];
  });
}
const outline = (corners) => `M${corners.map(([x, y]) => `${two(x)} ${two(y)}`).join('L')}Z`;
/** A piece of a ring about any middle, moved inwards by `by` on every side (nothing for the piece itself). */
function bowPiece({ cx, cy, outer, inner, from, to }, by = 0) {
  const [o, i] = [outer - by, inner + by];
  const turn = (r) => (Math.asin(by / r) * 180) / Math.PI;
  return `M${at(cx, cy, o, from + turn(o))}A${o} ${o} 0 0 1 ${at(cx, cy, o, to - turn(o))}L${at(cx, cy, i, to - turn(i))}A${i} ${i} 0 0 0 ${at(cx, cy, i, from + turn(i))}Z`;
}
/** The box a bit lies in, from its corners. */
function boxOf(shape) {
  const corners = shape.corners ?? [shape.bow.from, shape.bow.to].flatMap((deg) => [shape.bow.outer, shape.bow.inner].map((r) => at(shape.bow.cx, shape.bow.cy, r, deg).split(' ').map(Number)));
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const [x, y] = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys))];
  return { x, y, width: Math.ceil(Math.max(...xs)) - x, height: Math.ceil(Math.max(...ys)) - y };
}

const BITS = BIT_SHAPES.map((shape) => {
  const box = boxOf(shape);
  // The sheet of triangles for the bit: as wide as its box, and its triangles go by how far across they lie.
  const scale = Number((box.width / (BIT_COLUMNS * RISE)).toFixed(5));
  const across = BIT_COLUMNS * RISE;
  const sheet = strip(BIT_COLUMNS, { rows: Math.ceil(box.height / scale / SIDE), sizeAt: (x) => sizeAlong(x / across), layerAt: (x) => inkAlong(x / across) });
  return {
    d: shape.corners ? outline(shape.corners) : bowPiece(shape.bow),
    rim: shape.corners ? outline(inwards(shape.corners, RIM.inset)) : bowPiece(shape.bow, RIM.inset),
    move: shape.move ?? null,
    // The colours run from the left edge of the box to its right edge.
    fade: { from: box.x, to: box.x + box.width },
    // Where the sheet lies, in its own measure: drawn at `scale` its corner is the corner of the box.
    field: { x: two(box.x / scale), y: two(box.y / scale), width: sheet.width, height: sheet.height, scale, sheet },
  };
});

fs.writeFileSync(
  path.join(root, 'src/lib/brand-art.ts'),
  `// ${note}\n\n` +
    '/**\n' +
    ' * The dial of the O in its box of 100 units: the ring whole and in the five pieces of the opening, and the fan of\n' +
    ' * slices it is painted with. The fan is a tile that reaches `edge` units beyond the box on every side; slice number\n' +
    ' * i is `slice` turned by `start + i * step` degrees about the middle of the tile, in the i-th colour. `plain` is\n' +
    ' * what the ring falls back on should that paint ever not be found. `rim` is the hairline of light just inside the\n' +
    ' * outline of the whole ring. `stops` are the colours of the dial with how far along each stands, for a fade that\n' +
    ' * runs straight.\n' +
    ' */\n' +
    `export const DIAL = ${JSON.stringify({ ring: WHOLE, pieces: PIECES, edge: EDGE, slice: SLICE, start: START, step: STEP, colours: FAN, plain: PLAIN, rim: { d: RIM_LINE, width: RIM.width, stroke: RIM.stroke, opacity: RIM.opacity }, stops: DIAL })} as const;\n\n` +
    '/**\n' +
    ' * The field of triangles for the O, which runs round the whole dial: as wide as the ring once drawn at `scale`.\n' +
    ' * Its triangles come in layers, each painted in the colour the dial has a stretch further on.\n' +
    ' */\n' +
    `export const HALFTONE = ${JSON.stringify({ width: dialStrip.width, height: dialStrip.height, scale: DIAL_SCALE, opacity: ON_DIAL.opacity, layers: layersOf(dialStrip) })} as const;\n\n` +
    '/**\n' +
    ' * The corner cut off the T and the tip cut off the S, in the measure of the whole word (the O is its first 100\n' +
    ' * units). Each wears the dial from left to right: its colours from `fade.from` to `fade.to`, a field of its own\n' +
    ' * whose corner lies at `field.x`, `field.y` before it is drawn at `field.scale`, and a rim like the ring\'s, along\n' +
    ' * `rim`. `move` is how far the bit lies out from its letter.\n' +
    ' */\n' +
    `export const BITS = ${JSON.stringify(BITS.map(({ field: { sheet, ...field }, ...bit }) => ({ ...bit, field: { ...field, layers: layersOf(sheet) } })))} as const;\n`,
);

/** The triangles of a sheet as shapes: in the one colour given, or each layer in its own where the sheet sorts them by colour. */
const triangles = (s, fill, opacity) => s.layers.map(({ layer, d }) => `<path fill="${layer === ONE_LAYER ? fill : layer}"${opacity === 1 ? '' : ` fill-opacity="${opacity}"`} d="${d}"/>`).join('');

/** The field as an SVG pattern that fills a box `across` units wide. */
function pattern(id, s, across, fill, opacity) {
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${s.width}" height="${s.height}" patternTransform="scale(${Number((across / s.width).toFixed(5))})">${triangles(s, fill, opacity)}</pattern>`;
}

/** The fan as an SVG pattern, for a ring in its own box of 100 units. */
function fanPattern(id) {
  const size = 100 + 2 * EDGE;
  const slices = FAN.map((fill, i) => `<path fill="${fill}" d="${SLICE}" transform="rotate(${START + i * STEP} ${MIDDLE} ${MIDDLE})"/>`);
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${-EDGE}" y="${-EDGE}" width="${size}" height="${size}">${slices.join('')}</pattern>`;
}

// The paints of a dial in a picture file: the fan, and the field of triangles that lies over it.
const PAINTS = [fanPattern('dial'), pattern('dial-halftone', dialStrip, 100, null, ON_DIAL.opacity)];
/** A piece of the dial, or all of it, wearing both. */
const painted = (d) => `<path fill="url(#dial) ${PLAIN}" d="${d}"/><path fill="url(#dial-halftone) none" d="${d}"/>`;
/** A rim along a line. */
const rimAlong = (d) => `<path fill="none" stroke="${RIM.stroke}" stroke-opacity="${RIM.opacity}" stroke-width="${RIM.width}" stroke-linejoin="round" d="${d}"/>`;
/** The rim of the dial, which only the ring in one piece wears. */
const rim = rimAlong(RIM_LINE);

// The paints of the two bits in a picture file: for each the dial's colours laid out straight, and its own field.
const BIT_PAINTS = BITS.flatMap(({ fade, field }, i) => [
  `<linearGradient id="bit-${i}" gradientUnits="userSpaceOnUse" x1="${fade.from}" y1="0" x2="${fade.to}" y2="0">${DIAL.map(([place, colour]) => `<stop offset="${place}" stop-color="${colour}"/>`).join('')}</linearGradient>`,
  `<pattern id="bit-${i}-halftone" patternUnits="userSpaceOnUse" x="${field.x}" y="${field.y}" width="${field.width}" height="${field.height}" patternTransform="scale(${field.scale})">${triangles(field.sheet, null, ON_DIAL.opacity)}</pattern>`,
]);
/** The two bits, each wearing its paints and its rim. */
const BIT_LINES = BITS.map(({ d, rim: line, move }, i) => `<g${move ? ` transform="translate(${move.join(' ')})"` : ''}><path fill="url(#bit-${i}) ${PLAIN}" d="${d}"/><path fill="url(#bit-${i}-halftone) none" d="${d}"/>${rimAlong(line)}</g>`);

/** Put lines between a pair of marker lines of a hand-drawn SVG file. */
function drawInto(file, name, lines) {
  const full = path.join(root, file);
  const before = fs.readFileSync(full, 'utf8');
  const open = `<!-- ${name}: made by scripts/build-halftone.cjs -->`;
  const close = `<!-- /${name} -->`;
  const from = before.indexOf(open);
  const to = before.indexOf(close);
  if (from < 0 || to < from) throw new Error(`${file} has no pair of "${name}" marker lines.`);
  const indent = before.slice(before.lastIndexOf('\n', from) + 1, from);
  fs.writeFileSync(full, `${before.slice(0, from + open.length)}\n${lines.map((line) => indent + line).join('\n')}\n${indent}${before.slice(to)}`);
}

// The tab icon: the dial on a dark tile of 64 units, at 0.4 of its size, 12 units in from the corner.
drawInto('public/favicon.svg', 'halftone', [pattern('tile-halftone', strip(7, { rows: 2 }), 64, INK, 0.55), ...PAINTS]);
drawInto('public/favicon.svg', 'dial', [`<g transform="translate(12 12) scale(0.4)">${painted(WHOLE)}${rim}</g>`]);

// The README's banner, 1200 units wide: the field at full strength over the whole of it, and the dial in five pieces
// that fly together. Once they have met, the ring in one piece takes their place.
//
// Where each piece starts, measured from its place in the ring, and how far it is turned there. All five start
// inside the picture, the light ones over the mid blue and the deep ones over the navy; none over the baby blue at
// the far left, where no blue of the dial stands out.
const FLIGHTS = ['--x:-110px;--y:-45px;--r:-160deg', '--x:-78px;--y:36px;--r:200deg', '--x:118px;--y:-90px;--r:-230deg', '--x:369px;--y:-52px;--r:150deg', '--x:230px;--y:109px;--r:260deg'];
drawInto('docs/ots-logo.svg', 'halftone', [pattern('sky-halftone', strip(26), 1200, INK, 0.82), ...PAINTS, ...BIT_PAINTS]);
drawInto('docs/ots-logo.svg', 'bits', BIT_LINES);
drawInto('docs/ots-logo.svg', 'dial', [
  '<g class="pieces">',
  ...PIECES.map((d, i) => `  <g style="${FLIGHTS[i]};animation-delay:${(i * 0.07).toFixed(2)}s">${painted(d)}</g>`),
  '</g>',
  `<g class="whole">${painted(WHOLE)}${rim}</g>`,
]);

console.log(`Halftone written: ${css.length} bytes of CSS, strips of ${[...PAGE.map((p) => p.columns), MEDIUM, WIDE_BUTTON, BUTTON, SMALL].join(', ')} columns.`);
