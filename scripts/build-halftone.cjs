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
 *   src/lib/brand-art.ts     one strip as shapes, and the colours of the dial, for the logo drawn in the app
 *
 * THE DIAL is the O of the logo read as a gauge: its colours run round the ring from the lightest blue at the lower
 * left, over the top, to a deep blue at the lower right, each fading into the next. A picture file cannot say "fade
 * round a circle", so the ring is drawn as many thin wedges, each a step further along. This script draws the dial
 * and the field into the two pictures that are files of their own, between the marked lines in each:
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
 */
function strip(columns, { rows = ROWS, grow = 1, from = SMALLEST, to = LARGEST } = {}) {
  const width = columns * RISE;
  const height = rows * SIDE;
  let d = '';
  // Where the triangle before began: each one is written as steps from there, which takes fewer digits than its place
  // on the strip. The first of a column has nothing before it and is written by its place.
  let before = null;

  function triangle(a, b, c, column, row, kind) {
    const middle = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    const along = middle[0] / width;
    const stray = (chance(wrap(row, rows), column * 2 + kind, 11) * 2 - 1) * WOBBLE;
    const size = Math.min(0.97, from + (to - from) * along ** grow + stray);
    if (size < LEAST) return;
    const [top, foot, tip] = [a, b, c].map((p) => [tenths(middle[0] + (p[0] - middle[0]) * size), tenths(middle[1] + (p[1] - middle[1]) * size)]);
    // Only what shows in the strip is drawn; a triangle the top or bottom edge cuts is drawn at both.
    if (foot[1] <= 0 || top[1] >= height * 10) return;
    // Down its upright side, across to its tip, and closed: "m" and "l" count from where the pen is, and closing puts it back at the start.
    d += `${before ? `m${numbers(top[0] - before[0], top[1] - before[1])}` : `M${numbers(...top)}`}v${numbers(foot[1] - top[1])}l${numbers(tip[0] - foot[0], tip[1] - foot[1])}z`;
    before = top;
  }

  for (let column = 0; column < columns; column += 1) {
    const left = column * RISE;
    const right = left + RISE;
    // Every column starts from its place on the strip again, so that whatever a browser loses in adding up the steps
    // never grows across the strip.
    before = null;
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
  return { width, height, d };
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
// about 36 and 50 pixels wide on every screen up to 2700 pixels. Each strip has about a third more columns than the
// one before it, so a window that is dragged wider never sees the triangles shrink by more than that at once.
const PAGE = [
  { upTo: 450, columns: 9 },
  { upTo: 600, columns: 12 },
  { upTo: 800, columns: 16 },
  { upTo: 1100, columns: 22 },
  { upTo: 1500, columns: 30 },
  { upTo: 2000, columns: 40 },
  { upTo: Infinity, columns: 54 },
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

const pageRule = (columns) => `--tri-page-img: ${asUrl(picture(strip(columns), INK, ON_PAGE))};`;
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
  `  ${pageRule(PAGE[PAGE.length - 1].columns)}\n}\n` +
  PAGE.slice(0, -1)
    .reverse()
    .map(({ upTo, columns }) => `\n@media (max-width: ${upTo}px) {\n  :root {\n    ${pageRule(columns)}\n  }\n}\n`)
    .join('');
fs.writeFileSync(path.join(root, 'src/halftone.css'), css);

// ---- The dial ------------------------------------------------------------------------------------------------------

// The ring of the O in its own box of 100 units, as Logo.tsx draws it: open at the bottom.
const RING = { outer: 50, inner: 28, from: 110, to: 430 };

// The colours round the dial, from its start at the lower left to its end at the lower right.
const DIAL = {
  /** On the dark bar and tiles: nearly white, through baby blue, into a blue that still stands out from the dark. */
  sky: ['#f4fbff', '#cdebff', '#9fd8ff', '#62b1fb', '#2f74e6'],
  /** On the opening's own blue and on the banner, where the whole dial has to stay light. */
  ice: ['#ffffff', '#f0f9ff', '#d5edff', '#aedcff', '#7fc3ff'],
};
// The field on the dial: a strip as wide as the ring, in the blue the dial ends in.
const ON_DIAL = { columns: 8, fill: '#1c4fc0', opacity: 0.3 };

const rad = (deg) => (deg * Math.PI) / 180;
const at = (cx, cy, r, deg) => `${(cx + r * Math.cos(rad(deg))).toFixed(2)} ${(cy + r * Math.sin(rad(deg))).toFixed(2)}`;
/** A piece of a ring between two angles (degrees, clockwise, 0 = 3 o'clock). */
function ringPiece(cx, cy, outer, inner, from, to) {
  const large = to - from > 180 ? 1 : 0;
  return `M${at(cx, cy, outer, from)}A${outer} ${outer} 0 ${large} 1 ${at(cx, cy, outer, to)}L${at(cx, cy, inner, to)}A${inner} ${inner} 0 ${large} 0 ${at(cx, cy, inner, from)}Z`;
}

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The colour a share of the way round the dial (0 to 1). */
function colourAt(stops, share) {
  const place = Math.min(Math.max(share, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(place), stops.length - 2);
  const [a, b] = [channels(stops[i]), channels(stops[i + 1])];
  return `#${a.map((v, k) => Math.round(v + (b[k] - v) * (place - i)).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The dial between two angles as thin wedges, each a step further along the colours. Each wedge runs a little under
 * the next, so that no hairline shows between them.
 */
function wedges(stops, from = RING.from, to = RING.to, step = 5, cx = 50, cy = 50, outer = RING.outer, inner = RING.inner) {
  const all = [];
  for (let a = from; a < to - 0.01; a += step) {
    const b = Math.min(a + step, to);
    const share = ((a + b) / 2 - RING.from) / (RING.to - RING.from);
    all.push(`<path fill="${colourAt(stops, share)}" d="${ringPiece(cx, cy, outer, inner, a, Math.min(b + 0.6, to))}"/>`);
  }
  return all.join('');
}

const dialStrip = strip(ON_DIAL.columns, { rows: 2 });
// In the logo's box the strip is 100 units wide, as the ring is.
const DIAL_SCALE = 100 / dialStrip.width;

fs.writeFileSync(
  path.join(root, 'src/lib/brand-art.ts'),
  `// ${note}\n\n` +
    '/** The colours round the dial of the O, from its start at the lower left to its end at the lower right. */\n' +
    `export const DIAL = ${JSON.stringify(DIAL)} as const;\n\n` +
    '/** One strip of the field of triangles, for the O: as wide as the ring once drawn at `scale`, repeating downwards. */\n' +
    `export const HALFTONE = ${JSON.stringify({ width: dialStrip.width, height: dialStrip.height, scale: Number(DIAL_SCALE.toFixed(5)), fill: ON_DIAL.fill, opacity: ON_DIAL.opacity, d: dialStrip.d })};\n`,
);

/** The field as an SVG pattern that fills a box `across` units wide starting at `x`, `y`. */
function pattern(id, s, across, fill, opacity, x = 0, y = 0) {
  const scale = across / s.width;
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${s.width}" height="${s.height}" patternTransform="translate(${x} ${y}) scale(${Number(scale.toFixed(5))})"><path fill="${fill}" fill-opacity="${opacity}" d="${s.d}"/></pattern>`;
}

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
drawInto('public/favicon.svg', 'halftone', [pattern('tile-halftone', strip(7, { rows: 2 }), 64, INK, 0.55), pattern('mark-halftone', dialStrip, 40, ON_DIAL.fill, ON_DIAL.opacity, 12, 12)]);
drawInto('public/favicon.svg', 'dial', [`<g transform="translate(12 12) scale(0.4)">${wedges(DIAL.sky)}</g>`]);

// The README's banner, 1200 units wide: the field at full strength over the whole of it, and the dial in five pieces
// that fly together.
const PIECES = [RING.from, 172, 238, 297, 365, RING.to];
const FLIGHTS = ['--x:-150px;--y:-70px;--r:-160deg', '--x:120px;--y:-95px;--r:200deg', '--x:210px;--y:40px;--r:-230deg', '--x:-60px;--y:120px;--r:150deg', '--x:-230px;--y:60px;--r:260deg'];
drawInto('docs/ots-logo.svg', 'halftone', [pattern('sky-halftone', strip(26), 1200, INK, 0.82), pattern('mark-halftone', dialStrip, 100, '#3f8bf5', 0.3)]);
drawInto(
  'docs/ots-logo.svg',
  'dial',
  PIECES.slice(0, -1)
    .map((from, i) => `<g style="${FLIGHTS[i]};animation-delay:${(i * 0.07).toFixed(2)}s">${wedges(DIAL.ice, from, PIECES[i + 1])}</g>`)
    .concat([`<g class="whole">${wedges(DIAL.ice)}<path fill="url(#mark-halftone)" d="${ringPiece(50, 50, RING.outer, RING.inner, RING.from, RING.to)}"/></g>`]),
);

console.log(`Halftone written: ${css.length} bytes of CSS, strips of ${[...PAGE.map((p) => p.columns), MEDIUM, WIDE_BUTTON, BUTTON, SMALL].join(', ')} columns.`);
