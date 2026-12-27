/*
 * The faint field of pyramids that lies over every fade in the brand.
 *
 * It is a sheet of triangles. In each one, three lines run from the corners to
 * the middle, which cuts it into three faces; with light falling from the top
 * left, one face is a touch lighter, one a touch darker and one is left alone.
 * That is all it takes for a flat triangle to read as a low pyramid seen from
 * above.
 *
 * This script draws one tile of that sheet (it repeats without a seam) and
 * writes it out twice:
 *
 *   src/facets.css           the tile as a picture for CSS backgrounds
 *   src/lib/facets-tile.ts   the same shapes for the logo, which is drawn in SVG
 *
 * and it draws the field into the two pictures that are files of their own,
 * between the lines marked "pyramids" in each:
 *
 *   public/favicon.svg       the icon in the browser tab
 *   docs/ots-logo.svg        the banner at the top of the README
 *
 * Run it with `node scripts/build-facets.cjs` after changing a number below.
 */
const fs = require('node:fs');
const path = require('node:path');

const SIDE = 60; // one side of a triangle, in the tile's own units
const RISE = 52; // its height: near enough to equilateral, and a whole number so that the tile repeats on whole pixels
const COLUMNS = 4;
const ROWS = 4; // an even number, because every second row is shifted by half a triangle
const WIDTH = SIDE * COLUMNS;
const HEIGHT = RISE * ROWS;

const LIGHT = '#b9e2ff'; // the light itself is baby blue, so that the lit faces stay in the brand's colours instead of greying the fade
const SHADE = '#02051c';
// How strongly each face is tinted. Kept very low: the pyramids are meant to be felt more than seen.
const LIT = 0.055;
const HALF_LIT = 0.02;
const SHADED = 0.08;
// No two neighbours are tinted quite alike, which keeps the sheet from looking printed.
const STRENGTHS = [0.55, 0.8, 1, 1.3];

/** The same "random" strength every time for the same triangle, so the tile never changes between builds. */
function strengthOf(row, column, pointsUp) {
  let n = (row * 73856093) ^ (column * 19349663) ^ (pointsUp ? 83492791 : 2971215073);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return STRENGTHS[Math.abs(n) % STRENGTHS.length];
}

const number = (n) => String(Math.round(n * 100) / 100);
const face = (a, b, c) => `M${number(a[0])} ${number(a[1])}L${number(b[0])} ${number(b[1])}L${number(c[0])} ${number(c[1])}Z`;

/** Faces that share a colour and a strength are drawn as one shape. */
const shapes = new Map();
function add(fill, opacity, d) {
  const key = `${fill} ${opacity.toFixed(4)}`;
  shapes.set(key, (shapes.get(key) ?? '') + d);
}

const ridges = [];

for (let row = 0; row < ROWS; row += 1) {
  const top = row * RISE;
  const foot = top + RISE;
  const shift = row % 2 === 0 ? 0 : SIDE / 2;
  // One extra triangle on each side: the ones cut by the tile's edge are drawn on both edges.
  for (let k = -1; k <= COLUMNS; k += 1) {
    const column = ((k % COLUMNS) + COLUMNS) % COLUMNS;
    const x = shift + k * SIDE;

    // Pointing up: the tip at the top, the base along the foot of the row.
    {
      const tip = [x + SIDE / 2, top];
      const left = [x, foot];
      const right = [x + SIDE, foot];
      const middle = [(tip[0] + left[0] + right[0]) / 3, (tip[1] + left[1] + right[1]) / 3];
      const strength = strengthOf(row, column, true);
      add(LIGHT, LIT * strength, face(tip, left, middle)); // the face turned to the light
      add(SHADE, SHADED * strength, face(tip, right, middle)); // the face turned away
      add(LIGHT, HALF_LIT * strength, face(left, right, middle));
      ridges.push([tip, middle], [left, middle], [right, middle]);
    }

    // Pointing down: the base along the top of the row, the tip at the foot.
    {
      const left = [x + SIDE / 2, top];
      const right = [x + SIDE * 1.5, top];
      const tip = [x + SIDE, foot];
      const middle = [(tip[0] + left[0] + right[0]) / 3, (tip[1] + left[1] + right[1]) / 3];
      const strength = strengthOf(row, column, false);
      add(LIGHT, LIT * strength, face(left, right, middle));
      add(LIGHT, HALF_LIT * strength, face(left, tip, middle));
      add(SHADE, SHADED * strength, face(right, tip, middle));
      ridges.push([tip, middle], [left, middle], [right, middle]);
    }
  }
}

const list = [...shapes.entries()].map(([key, d]) => {
  const [fill, opacity] = key.split(' ');
  return { fill, opacity: Number(opacity), d };
});

// The three lines that meet in the middle of each triangle, as hairlines of light.
const ridgePath = ridges.map(([a, b]) => `M${number(a[0])} ${number(a[1])}L${number(b[0])} ${number(b[1])}`).join('');
const RIDGE = { stroke: LIGHT, opacity: 0.045, width: 0.6, d: ridgePath };

/** The tile as a picture. `strength` scales every tint: 1 is the field as designed. */
function picture(strength) {
  const opacity = (n) => Number((n * strength).toFixed(4));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">` +
    list.map((s) => `<path fill="${s.fill}" fill-opacity="${opacity(s.opacity)}" d="${s.d}"/>`).join('') +
    `<path fill="none" stroke="${RIDGE.stroke}" stroke-opacity="${opacity(RIDGE.opacity)}" stroke-width="${RIDGE.width}" d="${RIDGE.d}"/>` +
    '</svg>'
  );
}

const asUrl = (svg) => `url("data:image/svg+xml,${svg.replace(/"/g, "'").replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}")`;

const svg = picture(1);
// Behind whole pages the field is fainter still: text is read on top of it.
const FAINT = 0.6;

const root = path.join(__dirname, '..');
const note = 'Made by scripts/build-facets.cjs. Change the numbers there and run it again; do not edit this file by hand.';

fs.writeFileSync(
  path.join(root, 'src/facets.css'),
  `/* ${note} */\n\n:root {\n  /* One tile of the pyramid field, ${WIDTH} by ${HEIGHT} units. */\n  --facets-img: ${asUrl(svg)};\n  /* The same, fainter, for the page behind everything. */\n  --facets-faint-img: ${asUrl(picture(FAINT))};\n}\n`,
);

fs.writeFileSync(
  path.join(root, 'src/lib/facets-tile.ts'),
  `// ${note}\n\n` +
    '/** One tile of the pyramid field that lies over the brand\'s fades: it repeats without a seam. */\n' +
    `export const FACETS = {\n  width: ${WIDTH},\n  height: ${HEIGHT},\n  faces: ${JSON.stringify(list.map((s) => ({ fill: s.fill, opacity: Number(s.opacity.toFixed(4)), d: s.d })))},\n  ridges: ${JSON.stringify(RIDGE)},\n} as const;\n`,
);

/**
 * The field as an SVG pattern. `scale` sets the size of a triangle in the picture's own units,
 * `strength` scales the tints, and `light` is the colour of the lit faces (white on the light blue mark).
 */
function pattern(id, scale, strength, light = LIGHT) {
  const opacity = (n) => Number(Math.min(1, n * strength).toFixed(4));
  return (
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${WIDTH}" height="${HEIGHT}" patternTransform="scale(${scale})">` +
    list.map((s) => `<path fill="${s.fill === LIGHT ? light : s.fill}" fill-opacity="${opacity(s.opacity)}" d="${s.d}"/>`).join('') +
    `<path fill="none" stroke="${light}" stroke-opacity="${opacity(RIDGE.opacity)}" stroke-width="${RIDGE.width}" d="${RIDGE.d}"/>` +
    '</pattern>'
  );
}

/** Put the patterns between the two marker lines of a hand-drawn SVG file. */
function drawInto(file, patterns) {
  const full = path.join(root, file);
  const before = fs.readFileSync(full, 'utf8');
  const open = '<!-- pyramids: made by scripts/build-facets.cjs -->';
  const close = '<!-- /pyramids -->';
  const from = before.indexOf(open);
  const to = before.indexOf(close);
  if (from < 0 || to < from) throw new Error(`${file} has no pair of "pyramids" marker lines.`);
  fs.writeFileSync(full, `${before.slice(0, from + open.length)}\n    ${patterns.join('\n    ')}\n    ${before.slice(to)}`);
}

// The mark is drawn at 0.4 of its size in the tab icon, and the triangles with it.
drawInto('public/favicon.svg', [pattern('tile-pyramids', 0.2, 1.3), pattern('mark-pyramids', 0.168, 1.35, '#ffffff')]);
drawInto('docs/ots-logo.svg', [pattern('sky-pyramids', 1.1, 1.15), pattern('mark-pyramids', 0.42, 1.35, '#ffffff')]);

if (process.argv.includes('--print')) process.stdout.write(svg);
else console.log(`Pyramid tile written: ${list.length} shapes, ${svg.length} bytes.`);
