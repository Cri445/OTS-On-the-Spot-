/*
 * Writes shared/country-shapes.ts: the outline of every country, packed small,
 * so the app can tell which country a pin lies in without asking anybody.
 *
 *   node scripts/build-countries.cjs
 *
 * The outlines are Natural Earth's (public domain), read from the package
 * world-atlas at its finest scale, 1:10 million. That file is far too large
 * to ship, so it is thinned here, and not evenly:
 *
 *  - a border between two countries is what decides the currency, so it keeps
 *    its shape to about 300 m;
 *  - a coast with another country close by (a strait, an island off a foreign
 *    shore) keeps its shape to about 500 m;
 *  - any other coast only has to say "this is still that country", and is
 *    drawn to about 5 km. A pin that ends up just outside it is given to the
 *    nearest country by the look-up (see shared/currencies.ts).
 *
 * The package is only needed to run this script. The server and the web app
 * read the file it writes.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const topo = require(path.join(ROOT, 'node_modules/world-atlas/countries-10m.json'));

/** Steps per degree in the packed file: one step is about 220 m north to south. */
const STEPS = 500;
const BORDER_KM = 0.3;
const NEAR_COAST_KM = 0.5;
const FAR_COAST_KM = 5;
/** A coast is "close to another country" when one lies within this distance. */
const NEIGHBOUR_KM = 25;

// ISO 3166-1: the number world-atlas files each country under, and its two letters.
const BY_NUMBER = Object.fromEntries(
  `004 AF 008 AL 010 AQ 012 DZ 016 AS 020 AD 024 AO 028 AG 031 AZ 032 AR 036 AU 040 AT 044 BS 048 BH 050 BD 051 AM 052 BB 056 BE 060 BM
   064 BT 068 BO 070 BA 072 BW 076 BR 084 BZ 086 IO 090 SB 092 VG 096 BN 100 BG 104 MM 108 BI 112 BY 116 KH 120 CM 124 CA 132 CV 136 KY
   140 CF 144 LK 148 TD 152 CL 156 CN 158 TW 170 CO 174 KM 178 CG 180 CD 184 CK 188 CR 191 HR 192 CU 196 CY 203 CZ 204 BJ 208 DK 212 DM
   214 DO 218 EC 222 SV 226 GQ 231 ET 232 ER 233 EE 234 FO 238 FK 239 GS 242 FJ 246 FI 248 AX 250 FR 258 PF 260 TF 262 DJ 266 GA 268 GE
   270 GM 275 PS 276 DE 288 GH 292 GI 296 KI 300 GR 304 GL 308 GD 316 GU 320 GT 324 GN 328 GY 332 HT 334 HM 336 VA 340 HN 344 HK 348 HU
   352 IS 356 IN 360 ID 364 IR 368 IQ 372 IE 376 IL 380 IT 384 CI 388 JM 392 JP 398 KZ 400 JO 404 KE 408 KP 410 KR 414 KW 417 KG 418 LA
   422 LB 426 LS 428 LV 430 LR 434 LY 438 LI 440 LT 442 LU 446 MO 450 MG 454 MW 458 MY 462 MV 466 ML 470 MT 478 MR 480 MU 484 MX 492 MC
   496 MN 498 MD 499 ME 500 MS 504 MA 508 MZ 512 OM 516 NA 520 NR 524 NP 528 NL 531 CW 533 AW 534 SX 540 NC 548 VU 554 NZ 558 NI 562 NE
   566 NG 570 NU 574 NF 578 NO 580 MP 581 UM 583 FM 584 MH 585 PW 586 PK 591 PA 598 PG 600 PY 604 PE 608 PH 612 PN 616 PL 620 PT 624 GW
   626 TL 630 PR 634 QA 642 RO 643 RU 646 RW 652 BL 654 SH 659 KN 660 AI 662 LC 663 MF 666 PM 670 VC 674 SM 678 ST 682 SA 686 SN 688 RS
   690 SC 694 SL 702 SG 703 SK 704 VN 705 SI 706 SO 710 ZA 716 ZW 724 ES 728 SS 729 SD 732 EH 740 SR 748 SZ 752 SE 756 CH 760 SY 762 TJ
   764 TH 768 TG 776 TO 780 TT 784 AE 788 TN 792 TR 795 TM 796 TC 798 TV 800 UG 804 UA 807 MK 818 EG 826 GB 831 GG 832 JE 833 IM 834 TZ
   840 US 850 VI 854 BF 858 UY 860 UZ 862 VE 876 WF 882 WS 887 YE 894 ZM`
    .trim()
    .split(/\s+/)
    .reduce((pairs, word, i, words) => (i % 2 ? pairs : [...pairs, [word, words[i + 1]]]), []),
);

/*
 * Outlines the file carries without a number. Each goes to the country whose
 * money is used there; two reefs nobody lives on are left out.
 */
const BY_NAME = {
  Kosovo: 'XK',
  Somaliland: 'SO',
  'N. Cyprus': 'CY',
  'Cyprus U.N. Buffer Zone': 'CY',
  Akrotiri: 'CY',
  Dhekelia: 'CY',
  Baikonur: 'KZ',
  'Siachen Glacier': 'IN',
  'Indian Ocean Ter.': 'AU',
  'Coral Sea Is.': 'AU',
  'Ashmore and Cartier Is.': 'AU',
  'USNB Guantanamo Bay': 'US',
  'Clipperton I.': 'FR',
  'Bajo Nuevo Bank': 'CO',
  'Serranilla Bank': 'CO',
  'Scarborough Reef': null,
  'Spratly Is.': null,
};

/*
 * Parts of a country that lie overseas and have a code, and sometimes money,
 * of their own. The file draws them as part of the mother country; here each
 * piece is given its own code by where it lies: [south, west, north, east].
 */
const OVERSEAS = {
  NL: [['BQ', 11.9, -68.6, 12.4, -68.1], ['BQ', 17.4, -63.3, 17.7, -62.9]],
  FR: [['GF', 2, -55, 6, -51], ['GP', 15.8, -61.9, 16.6, -60.9], ['MQ', 14.3, -61.3, 14.95, -60.7], ['RE', -21.5, 55, -20.7, 56], ['YT', -13.1, 44.9, -12.5, 45.4]],
  NO: [['SJ', 70.5, -10, 81, 35]],
};

// ---- Read the outlines ------------------------------------------------------

const { scale, translate } = topo.transform;
const arcs = topo.arcs.map((arc) => {
  let x = 0;
  let y = 0;
  return arc.map(([dx, dy]) => {
    x += dx;
    y += dy;
    return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
  });
});

const arcIndex = (i) => (i < 0 ? ~i : i);

/** The country a piece of an outline belongs to: by number, by name, or by where it lies. */
function codeOf(geometry, rings) {
  const name = geometry.properties.name;
  const code = name in BY_NAME ? BY_NAME[name] : BY_NUMBER[geometry.id];
  if (code === undefined) throw new Error(`No country code for "${name}" (${geometry.id})`);
  const pieces = OVERSEAS[code];
  if (!pieces) return code;
  const [lng, lat] = arcs[arcIndex(rings[0][0])][0];
  const piece = pieces.find(([, south, west, north, east]) => lat >= south && lat <= north && lng >= west && lng <= east);
  return piece ? piece[0] : code;
}

/** Which arcs outline each country. An arc two pieces of the same country share is no outline, and is left out. */
const arcsOf = new Map();
for (const geometry of topo.objects.countries.geometries) {
  const polygons = geometry.type === 'Polygon' ? [geometry.arcs] : geometry.arcs;
  for (const rings of polygons) {
    const code = codeOf(geometry, rings);
    if (code === null) continue;
    if (!arcsOf.has(code)) arcsOf.set(code, new Map());
    const counts = arcsOf.get(code);
    for (const ring of rings) for (const i of ring) counts.set(arcIndex(i), (counts.get(arcIndex(i)) ?? 0) + 1);
  }
}
const countries = [...arcsOf.keys()].sort();
const users = arcs.map(() => []);
for (const code of countries) {
  for (const [i, count] of arcsOf.get(code)) if (count % 2 === 1) users[i].push(code);
}

// ---- What lies close to what -------------------------------------------------

const KM = 111.32;
const shrinkAt = (lat) => Math.max(0.05, Math.cos((lat * Math.PI) / 180));
const kmBetween = (a, b) => Math.hypot((a[0] - b[0]) * shrinkAt((a[1] + b[1]) / 2) * KM, (a[1] - b[1]) * KM);

const isClosed = (arc) => arc.length > 3 && arc[0][0] === arc[arc.length - 1][0] && arc[0][1] === arc[arc.length - 1][1];

// Every point of every outline, sorted into squares of the map, so that "what is near here" need not look at the whole world.
const SQUARE = 0.5;
const squares = new Map();
arcs.forEach((arc, i) => {
  if (users[i].length === 0) return;
  for (const point of arc) {
    const key = `${Math.floor(point[1] / SQUARE)}:${Math.floor(point[0] / SQUARE)}`;
    if (!squares.has(key)) squares.set(key, { codes: new Set(), points: [] });
    const square = squares.get(key);
    for (const code of users[i]) square.codes.add(code);
    square.points.push([point[0], point[1], i]);
  }
});

/** Is there a point within `km` of this one on an outline that `wanted` accepts? `maybe` can rule a whole square out by the countries in it. */
function isNear(point, km, wanted, maybe) {
  const rows = Math.ceil(km / KM / SQUARE);
  const cols = Math.ceil(km / (KM * shrinkAt(point[1])) / SQUARE);
  const row = Math.floor(point[1] / SQUARE);
  const col = Math.floor(point[0] / SQUARE);
  const around = Math.round(360 / SQUARE);
  for (let r = row - rows; r <= row + rows; r++) {
    for (let c = col - cols; c <= col + cols; c++) {
      // The map goes round: east of 180 degrees lies -180.
      const wrapped = ((((c + around / 2) % around) + around) % around) - around / 2;
      const square = squares.get(`${r}:${wrapped}`);
      if (!square || !maybe(square.codes)) continue;
      const shift = (c - wrapped) * SQUARE;
      for (const [lng, lat, i] of square.points) {
        if (wanted(i) && kmBetween(point, [lng + shift, lat]) <= km) return true;
      }
    }
  }
  return false;
}

const someOther = (own) => (codes) => codes.size > 1 || !codes.has(own);
const neighbourClose = (point, own) => isNear(point, NEIGHBOUR_KM, (i) => users[i].some((code) => code !== own), someOther(own));

/** Douglas-Peucker: the points of a line that are needed to stay within `km` of it. Both ends always stay. */
function thin(points, km) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const todo = [[0, points.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    if (b - a < 2) continue;
    const shrink = Math.cos((((points[a][1] + points[b][1]) / 2) * Math.PI) / 180);
    const ax = points[a][0] * shrink * KM;
    const ay = points[a][1] * KM;
    const dx = points[b][0] * shrink * KM - ax;
    const dy = points[b][1] * KM - ay;
    const length = dx * dx + dy * dy;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] * shrink * KM - ax;
      const py = points[i][1] * KM - ay;
      const t = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > km) {
      keep[at] = 1;
      todo.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** A coast, thinned finely where a neighbour is close and coarsely where none is. */
function thinCoast(points, own) {
  const close = points.map((point) => neighbourClose(point, own));
  const out = [points[0]];
  let from = 0;
  for (let i = 1; i < points.length; i++) {
    const last = i === points.length - 1;
    // A stretch ends where the next segment is of the other kind. A segment is "close" when either of its ends is.
    const kind = close[i - 1] || close[i];
    const next = last ? null : close[i] || close[i + 1];
    if (!last && next === kind) continue;
    const part = thin(points.slice(from, i + 1), kind ? NEAR_COAST_KM : FAR_COAST_KM).slice(1);
    kept[kind ? 'nearCoast' : 'farCoast'] += part.length;
    out.push(...part);
    from = i;
  }
  return out;
}

const quantize = ([lng, lat]) => [Math.round(lng * STEPS), Math.round(lat * STEPS)];
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

/** An island that thinning would flatten to nothing keeps three corners, so it is still there to be found. */
function keepIsland(points, thinned) {
  const distinct = (list) => new Set(list.map((p) => quantize(p).join())).size;
  if (distinct(thinned) >= 3 || distinct(points) < 3) return thinned;
  const far = (from) => points.reduce((best, p, i) => (Math.hypot(p[0] - from[0], p[1] - from[1]) > Math.hypot(points[best][0] - from[0], points[best][1] - from[1]) ? i : best), 0);
  const a = far(points[0]);
  const side = (p) => Math.abs((points[a][0] - points[0][0]) * (p[1] - points[0][1]) - (points[a][1] - points[0][1]) * (p[0] - points[0][0]));
  const b = points.reduce((best, p, i) => (side(p) > side(points[best]) ? i : best), 0);
  const corners = [...new Set([0, a, b, points.length - 1])].sort((x, y) => x - y);
  return corners.map((i) => points[i]);
}

const kept = { border: 0, nearCoast: 0, farCoast: 0, islands: 0 };
const packed = [];
const newIndex = new Map();
let before = 0;
arcs.forEach((arc, i) => {
  if (users[i].length === 0) return;
  before += arc.length;
  let line = users[i].length > 1 ? thin(arc, BORDER_KM) : thinCoast(arc, users[i][0]);
  if (isClosed(arc)) line = keepIsland(arc, line);
  if (users[i].length > 1) kept.border += line.length;
  if (isClosed(arc)) kept.islands++;
  const steps = line.map(quantize).filter((p, n, all) => n === 0 || !samePoint(p, all[n - 1]));
  if (steps.length < 2) return;
  newIndex.set(i, packed.length);
  packed.push(steps);
});

// ---- Pack -------------------------------------------------------------------

const bytes = [];
const put = (n) => {
  let rest = n;
  while (rest >= 0x80) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
};
const putSigned = (n) => put(n < 0 ? -2 * n - 1 : 2 * n);

put(1); // version of this layout
put(STEPS);
put(countries.length);
for (const code of countries) {
  bytes.push(code.charCodeAt(0), code.charCodeAt(1));
  const own = users.flatMap((codes, i) => (codes.includes(code) && newIndex.has(i) ? [newIndex.get(i)] : [])).sort((a, b) => a - b);
  put(own.length);
  own.forEach((index, n) => put(n === 0 ? index : index - own[n - 1]));
}
put(packed.length);
for (const line of packed) {
  put(line.length);
  line.forEach(([x, y], n) => {
    putSigned(n === 0 ? x : x - line[n - 1][0]);
    putSigned(n === 0 ? y : y - line[n - 1][1]);
  });
}

// As text: four bytes become five characters out of 85, a sixteenth shorter than base64. The characters are ones a
// script and a page take as they are: no quote, no backslash, and no "<" that could end the script tag of the one-file demo.
// The last group is filled up with zeros; the reader stops when it has every line, so they are never looked at.
const ALPHABET = '#%()*+,-./0123456789:;=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}';
if (ALPHABET.length !== 85 || new Set(ALPHABET).size !== 85) throw new Error('The alphabet needs 85 different characters.');
while (bytes.length % 4) bytes.push(0);
let text = '';
for (let i = 0; i < bytes.length; i += 4) {
  let group = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
  let five = '';
  for (let k = 0; k < 5; k++) {
    five = ALPHABET[group % 85] + five;
    group = Math.floor(group / 85);
  }
  text += five;
}
const points = packed.reduce((sum, line) => sum + line.length, 0);
const out = path.join(ROOT, 'shared/country-shapes.ts');
fs.writeFileSync(
  out,
  `// Written by scripts/build-countries.cjs. Do not edit by hand: change the script and run it again.
//
// The outline of every country, from Natural Earth (public domain, naturalearthdata.com) by way of the
// package world-atlas. ${countries.length} countries and territories, ${packed.length} lines, ${points} points. shared/currencies.ts reads it.

/** Steps per degree and lines as differences from point to point, as text: five characters of SHAPES_ALPHABET for four bytes. The layout is in scripts/build-countries.cjs. */
export const SHAPES_ALPHABET = '${ALPHABET}';
export const COUNTRY_SHAPES =
  '${text}';
`,
);
console.log(`${countries.length} countries, ${packed.length} lines, ${before} points thinned to ${points}`);
console.log(JSON.stringify(kept));
console.log(`${bytes.length} bytes packed, ${text.length} characters written to ${path.relative(ROOT, out)}`);
