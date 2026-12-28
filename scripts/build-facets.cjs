/*
 * The faint field of pyramids that lies over every fade in the brand.
 *
 * It is a sheet of triangles, no two quite alike. In each one, three lines run
 * from the corners to a point near the middle, which cuts it into three faces;
 * with light falling from the top left, the faces turned to it are a touch
 * lighter and the ones turned away a touch darker. That is all it takes for a
 * flat triangle to read as a low pyramid seen from above.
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

const SIDE = 60; // one side of a triangle before it is pulled out of shape, in the tile's own units
const RISE = 52; // its height: near enough to equilateral, and a whole number so that the tile repeats on whole pixels
// A tile of six by six is large enough that the eye does not find the repeat. Small pictures, such as the icon in
// the browser tab, get a tile of four by four: nobody can see a repeat there, and the file stays small.
const LARGE = 6;
const SMALL = 4; // both even numbers, because every second row is shifted by half a triangle

// No two triangles are alike: every corner of the sheet is pushed a little way off its place, and the point where the
// three lines of a triangle meet sits a little off its middle. Far enough to look cut by hand, not so far that a
// triangle stops reading as one.
const WANDER = 0.2; // how far a corner may stray, as a share of a triangle's side and of its height
const OFF_CENTRE = 0.085; // how far the meeting point may lean towards a corner (a third each is dead centre)

const LIGHT = '#b9e2ff'; // the light itself is baby blue, so that the lit faces stay in the brand's colours instead of greying the fade
const SHADE = '#02051c';
// How strongly a face is tinted when it is turned fully to the light, or fully away. Kept very low: the pyramids are
// meant to be felt more than seen.
const LIT = 0.06;
const SHADED = 0.085;
// The light falls from the top left.
const TO_THE_LIGHT = [-0.6, -0.8];
// No two neighbours are tinted quite alike, which keeps the sheet from looking printed.
const STRENGTHS = [0.55, 0.8, 1, 1.3];
// Tints are rounded to this step, so that faces of the same tint can be drawn as one shape.
const TINT_STEP = 0.004;

const wrap = (n, size) => ((n % size) + size) % size;

/** The same "random" number from 0 to 1 every time for the same three numbers, so the tile never changes between builds. */
function chance(a, b, salt) {
  let n = Math.imul(a + 1, 73856093) ^ Math.imul(b + 1, 19349663) ^ Math.imul(salt + 1, 83492791);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = Math.imul(n ^ (n >>> 15), 2246822519);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

const number = (n) => String(Math.round(n * 10) / 10);
const face = (a, b, c) => `M${number(a[0])} ${number(a[1])}L${number(b[0])} ${number(b[1])}L${number(c[0])} ${number(c[1])}Z`;

/** A tile of the sheet, `COLUMNS` triangles wide and `ROWS` rows high. It repeats without a seam. */
function sheet(COLUMNS, ROWS) {
  const WIDTH = SIDE * COLUMNS;
  const HEIGHT = RISE * ROWS;

  /**
   * A corner of the sheet: number `k` on line `j`. Every second line is shifted by half a triangle. The corner is
   * pushed off its place by an amount that depends only on where it sits within the tile, so the corners on the
   * tile's right and bottom edges are pushed exactly as the ones on its left and top, and the tile repeats without a seam.
   */
  function corner(j, k) {
    const lineInTile = wrap(j, ROWS);
    const placeInTile = wrap(k, COLUMNS);
    const x = (j % 2 === 0 ? SIDE / 2 : 0) + k * SIDE;
    const y = j * RISE;
    return [x + (chance(lineInTile, placeInTile, 1) * 2 - 1) * WANDER * SIDE, y + (chance(lineInTile, placeInTile, 2) * 2 - 1) * WANDER * RISE];
  }

  /** Faces that share a colour and a tint are drawn as one shape. */
  const shapes = new Map();
  function add(fill, opacity, d) {
    const key = `${fill} ${opacity.toFixed(4)}`;
    shapes.set(key, (shapes.get(key) ?? '') + d);
  }

  const ridges = [];

  /**
   * One triangle of the sheet as a low pyramid seen from above. Its three faces meet in a point near its middle; each
   * is tinted by how squarely it is turned to the light, which here is simply the direction it slopes down in.
   */
  function pyramid(a, b, c, row, column, pointsUp) {
    const lean = [0, 1, 2].map((i) => 1 / 3 + (chance(wrap(row, ROWS) * 2 + (pointsUp ? 1 : 0), wrap(column, COLUMNS), 3 + i) * 2 - 1) * OFF_CENTRE);
    const whole = lean[0] + lean[1] + lean[2];
    const middle = [(a[0] * lean[0] + b[0] * lean[1] + c[0] * lean[2]) / whole, (a[1] * lean[0] + b[1] * lean[1] + c[1] * lean[2]) / whole];
    const strength = STRENGTHS[Math.floor(chance(wrap(row, ROWS) * 2 + (pointsUp ? 1 : 0), wrap(column, COLUMNS), 7) * STRENGTHS.length)];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const down = [(p[0] + q[0]) / 2 - middle[0], (p[1] + q[1]) / 2 - middle[1]];
      const length = Math.hypot(down[0], down[1]) || 1;
      const turned = (down[0] * TO_THE_LIGHT[0] + down[1] * TO_THE_LIGHT[1]) / length; // 1: facing the light, -1: facing away
      const tint = Math.round(((turned > 0 ? LIT : SHADED) * Math.abs(turned) * strength) / TINT_STEP) * TINT_STEP;
      if (tint > 0) add(turned > 0 ? LIGHT : SHADE, tint, face(p, q, middle));
    }
    ridges.push([a, middle], [b, middle], [c, middle]);
  }

  // One row and two triangles more on every side: the ones the tile's edge cuts are drawn on both edges, and a corner
  // that strayed across the edge brings its triangles with it.
  for (let row = -1; row <= ROWS; row += 1) {
    // Where the corners of this row's triangles sit on the line above and on the line below.
    const shift = wrap(row, 2) === 0 ? 0 : 1;
    for (let k = -2; k <= COLUMNS + 1; k += 1) {
      // Pointing up: the tip on the upper line, the base along the lower one.
      pyramid(corner(row, k + shift), corner(row + 1, k), corner(row + 1, k + 1), row, k, true);
      // Pointing down: the base along the upper line, the tip on the lower one.
      pyramid(corner(row, k + shift), corner(row, k + shift + 1), corner(row + 1, k + 1), row, k, false);
    }
  }

  const faces = [...shapes.entries()]
    .map(([key, d]) => {
      const [fill, opacity] = key.split(' ');
      return { fill, lit: fill === LIGHT, opacity: Number(opacity), d };
    })
    .sort((a, b) => Number(b.lit) - Number(a.lit) || a.opacity - b.opacity);

  // The three lines that meet in the middle of each triangle, as hairlines of light.
  const ridgePath = ridges.map(([a, b]) => `M${number(a[0])} ${number(a[1])}L${number(b[0])} ${number(b[1])}`).join('');
  return { width: WIDTH, height: HEIGHT, faces, ridges: { stroke: LIGHT, opacity: 0.045, width: 0.6, d: ridgePath } };
}

const { width: WIDTH, height: HEIGHT, faces: list, ridges: RIDGE } = sheet(LARGE, LARGE);
const small = sheet(SMALL, SMALL);

// The size of a tile on screen, for the three sizes of triangle the interface uses: 60, 37.5 and 22.5 pixels a side.
const sizeAt = (side) => `${(WIDTH * side) / SIDE}px ${(HEIGHT * side) / SIDE}px`;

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
  `/* ${note} */\n\n:root {\n  /* One tile of the pyramid field, ${WIDTH} by ${HEIGHT} units. */\n  --facets-img: ${asUrl(svg)};\n  /* The same, fainter, for the page behind everything. */\n  --facets-faint-img: ${asUrl(picture(FAINT))};\n  /* How large a tile is drawn for triangles of 60, 37.5 and 22.5 pixels a side. */\n  --facets-size-lg: ${sizeAt(60)};\n  --facets-size-md: ${sizeAt(37.5)};\n  --facets-size-sm: ${sizeAt(22.5)};\n}\n`,
);

fs.writeFileSync(
  path.join(root, 'src/lib/facets-tile.ts'),
  `// ${note}\n\n` +
    '/** One tile of the pyramid field that lies over the brand\'s fades: it repeats without a seam. */\n' +
    `export const FACETS = {\n  width: ${WIDTH},\n  height: ${HEIGHT},\n  faces: ${JSON.stringify(list.map((s) => ({ fill: s.fill, lit: s.lit, opacity: Number(s.opacity.toFixed(4)), d: s.d })))},\n  ridges: ${JSON.stringify(RIDGE)},\n} as const;\n`,
);

/**
 * The field as an SVG pattern. `scale` sets the size of a triangle in the picture's own units,
 * `strength` scales the tints, and `light` is the colour of the lit faces (white on the light blue mark).
 */
function pattern(id, scale, strength, light = LIGHT, tile = small) {
  const opacity = (n) => Number(Math.min(1, n * strength).toFixed(4));
  return (
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${tile.width}" height="${tile.height}" patternTransform="scale(${scale})">` +
    tile.faces.map((s) => `<path fill="${s.lit ? light : s.fill}" fill-opacity="${opacity(s.opacity)}" d="${s.d}"/>`).join('') +
    `<path fill="none" stroke="${light}" stroke-opacity="${opacity(tile.ridges.opacity)}" stroke-width="${tile.ridges.width}" d="${tile.ridges.d}"/>` +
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
