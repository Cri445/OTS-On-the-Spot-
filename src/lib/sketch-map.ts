import L from 'leaflet';

/*
 * The sketch map: a stand-in for real map tiles, drawn in the browser.
 *
 * It shows an invented city — blocks, streets, parks, a river, a railway — so
 * the map is never an empty rectangle when real tiles cannot load (offline, or
 * a network that blocks the tile server). The same kind of city covers the
 * whole Earth; it has nothing to do with what is really there.
 *
 * Everything is worked out from position alone. The plan lives on a grid in
 * world coordinates, and each feature is decided by hashing its place on that
 * grid. So a spot looks the same on every visit, neighbouring tiles line up
 * without knowing about each other, and zooming in shows the same streets
 * bigger rather than a different city.
 */

export const SKETCH_ATTRIBUTION = 'Sketch map — not real streets';

/** Quiet colours, so the price pins stay the loudest thing on the map. */
const COLOURS = {
  land: '#f1efe7',
  building: '#e8e4d8',
  buildingEdge: '#ddd8cb',
  park: '#d6e7c5',
  water: '#bdd9ea',
  quay: '#e6e2d6',
  street: '#ffffff',
  streetCasing: '#dbd7cb',
  avenue: '#fbe9a8',
  avenueCasing: '#e6d08a',
  bridgeCasing: '#c8c3b5',
  railBed: '#e9e6dc',
  rail: '#bdb9ae',
  railTies: '#f6f4ee',
};

// ---------- The plan ----------
//
// Distances are in "units": one unit is one screen pixel at zoom 18, roughly
// half a metre. Streets follow the lines of a grid: column i runs "down" at
// u = columnAt(i), row j runs "across" at v = rowAt(j), and block (i, j) lies
// between columns i and i+1 and rows j and j+1.

const UNIT_ZOOM = 18;
const BLOCK = { u: 300, v: 420 };
/** How far a grid line may stray from its regular place, as a share of a block. Makes blocks differ in size. */
const STRAY = 0.4;

const NONE = -1;
const SIDE = 0;
const MAIN = 1;
const AVENUE = 2;

/** A different seed for every decision, so that they do not move in step. */
const SEED = {
  column: 1,
  row: 2,
  columnRank: 3,
  rowRank: 4,
  park: 5,
  parkI: 6,
  parkJ: 7,
  columnGap: 8,
  rowGap: 9,
  pondI: 10,
  pondJ: 11,
  pondShape: 12,
  pondTurn: 13,
  river: 14,
  railway: 15,
  diagonal: 16,
  lot: 100,
  houseDepth: 300,
  houseLuck: 500,
};

/** A repeatable pseudo-random number from 0 up to (not including) 1 for a pair of whole numbers. */
function hash(a: number, b: number, seed: number): number {
  let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const columnAt = (i: number) => (i + (hash(i, 0, SEED.column) - 0.5) * STRAY) * BLOCK.u;
const rowAt = (j: number) => (j + (hash(j, 0, SEED.row) - 0.5) * STRAY) * BLOCK.v;

/** Lines come in groups; one line of each group is a main street. */
const COLUMN_GROUP = 5;
const ROW_GROUP = 4;
/** Groups come in districts; the main street of one group per district is an avenue. */
const DISTRICT = 4;

const mainLineOf = (group: number, size: number, seed: number) => group * size + 1 + Math.floor(hash(group, 0, seed) * (size - 2));
const avenueGroupOf = (district: number, seed: number) => district * DISTRICT + Math.floor(hash(district, 1, seed) * DISTRICT);

function lineRank(n: number, groupSize: number, seed: number): number {
  const group = Math.floor(n / groupSize);
  if (n !== mainLineOf(group, groupSize, seed)) return SIDE;
  return group === avenueGroupOf(Math.floor(group / DISTRICT), seed) ? AVENUE : MAIN;
}

const columnRank = (i: number) => lineRank(i, COLUMN_GROUP, SEED.columnRank);
const rowRank = (j: number) => lineRank(j, ROW_GROUP, SEED.rowRank);
/** The one avenue among the columns of a district. */
const avenueColumn = (district: number) => mainLineOf(avenueGroupOf(district, SEED.columnRank), COLUMN_GROUP, SEED.columnRank);

/** Parks: the grid is cut into regions of this many blocks, and a region holds at most one park. */
const PARK_REGION = { i: 6, j: 5 };
const PARK_SIZES = [
  { upTo: 0.18, i: 1, j: 1 },
  { upTo: 0.3, i: 2, j: 1 },
  { upTo: 0.42, i: 1, j: 2 },
  { upTo: 0.54, i: 2, j: 2 },
  { upTo: 0.6, i: 3, j: 2 },
  { upTo: 0.64, i: 4, j: 3 },
];

interface Park {
  /** First and last block, both included. */
  i0: number;
  j0: number;
  i1: number;
  j1: number;
}

function parkIn(regionI: number, regionJ: number): Park | null {
  const pick = hash(regionI, regionJ, SEED.park);
  const size = PARK_SIZES.find((s) => pick < s.upTo);
  if (!size) return null;
  const i0 = regionI * PARK_REGION.i + Math.floor(hash(regionI, regionJ, SEED.parkI) * (PARK_REGION.i - size.i + 1));
  const j0 = regionJ * PARK_REGION.j + Math.floor(hash(regionI, regionJ, SEED.parkJ) * (PARK_REGION.j - size.j + 1));
  return { i0, j0, i1: i0 + size.i - 1, j1: j0 + size.j - 1 };
}

function inPark(i: number, j: number): boolean {
  const park = parkIn(Math.floor(i / PARK_REGION.i), Math.floor(j / PARK_REGION.j));
  return park !== null && i >= park.i0 && i <= park.i1 && j >= park.j0 && j <= park.j1;
}

/**
 * Side streets are left out inside parks, and here and there between two
 * blocks — that is what makes blocks merge and streets end in T-junctions.
 */
function sideStreetOrNone(rank: number, parkBothSides: boolean, luck: number): number {
  if (rank !== SIDE) return rank;
  return parkBothSides || luck < 0.16 ? NONE : SIDE;
}

/** The rank of the street on column i between rows j and j+1 — or NONE where there is no street. */
const columnStreet = (i: number, j: number) => sideStreetOrNone(columnRank(i), inPark(i - 1, j) && inPark(i, j), hash(i, j, SEED.columnGap));
/** The rank of the street on row j between columns i and i+1. */
const rowStreet = (i: number, j: number) => sideStreetOrNone(rowRank(j), inPark(i, j - 1) && inPark(i, j), hash(i, j, SEED.rowGap));

/**
 * Rivers, railways and diagonal avenues: long lines across the plan, one every
 * `spacing` units. `heading` is the direction they run in (radians, in the
 * plan); each sway is a slow wave of [reach, length] units added sideways.
 */
interface Course {
  heading: number;
  spacing: number;
  sways: [reach: number, length: number][];
  seed: number;
}

// Rivers cross the grid at an angle, so streets meet them head-on enough for short bridges.
const RIVER: Course = { heading: Math.PI / 4, spacing: 34_000, sways: [[2400, 15_000], [800, 3100]], seed: SEED.river };
const RAILWAY: Course = { heading: -0.35, spacing: 27_000, sways: [[1300, 17_000]], seed: SEED.railway };
// Diagonal avenues run straight through the blocks, roughly square to the rivers.
const DIAGONAL: Course = { heading: -Math.atan2(BLOCK.v, BLOCK.u), spacing: 9000, sways: [], seed: SEED.diagonal };

/** How far sideways line `k` of a course is, `along` units down its heading. */
function courseOffset(course: Course, k: number, along: number): number {
  let across = (k + (hash(k, 0, course.seed) - 0.5) * 0.5) * course.spacing;
  course.sways.forEach(([reach, length], n) => {
    across += reach * Math.sin(along / length + hash(k, n + 1, course.seed) * 2 * Math.PI);
  });
  return across;
}

/** The furthest a line of a course gets from `k * spacing`. */
const courseReach = (course: Course) => course.spacing * 0.25 + course.sways.reduce((sum, [reach]) => sum + reach, 0);

const riverWidth = (k: number) => 170 + 110 * hash(k, 9, SEED.river);

type Stretch = [from: number, to: number];

/** Rivers and railways never end. */
const endless = (): Stretch[] => [[-Infinity, Infinity]];

const DIAGONAL_COS = Math.cos(DIAGONAL.heading);
const DIAGONAL_SIN = Math.sin(DIAGONAL.heading);

/** A diagonal runs from one avenue column to the next, on about half of those stretches. */
const diagonalRuns = (k: number, district: number) => hash(district, k, SEED.diagonal) < 0.5;

/** The pieces of diagonal `k` between `from` and `to` units along its heading. */
function diagonalStretches(k: number, from: number, to: number): Stretch[] {
  const across = courseOffset(DIAGONAL, k, 0);
  const alongAt = (column: number) => (columnAt(column) + across * DIAGONAL_SIN) / DIAGONAL_COS;
  const districtNear = (along: number) => Math.floor((along * DIAGONAL_COS - across * DIAGONAL_SIN) / (BLOCK.u * COLUMN_GROUP * DISTRICT));
  const found: Stretch[] = [];
  for (let district = districtNear(from) - 1; district <= districtNear(to); district++) {
    if (diagonalRuns(k, district)) found.push([alongAt(avenueColumn(district)), alongAt(avenueColumn(district + 1))]);
  }
  return found;
}

/** Where diagonal avenues cut through block (i, j): how far across their heading each one runs. */
function diagonalsThrough(i: number, j: number): number[] {
  const acrosses = [0, 1, 2, 3].map((corner) => rowAt(j + (corner >> 1)) * DIAGONAL_COS - columnAt(i + (corner & 1)) * DIAGONAL_SIN);
  const from = Math.min(...acrosses) - STREET_UNITS[AVENUE];
  const to = Math.max(...acrosses) + STREET_UNITS[AVENUE];
  const firstColumn = avenueColumn(Math.floor(i / (COLUMN_GROUP * DISTRICT)));
  const district = Math.floor(i / (COLUMN_GROUP * DISTRICT)) - (i < firstColumn ? 1 : 0);
  const found: number[] = [];
  for (let k = Math.floor(from / DIAGONAL.spacing - 0.25); k <= Math.ceil(to / DIAGONAL.spacing + 0.25); k++) {
    const across = courseOffset(DIAGONAL, k, 0);
    if (across > from && across < to && diagonalRuns(k, district)) found.push(across);
  }
  return found;
}

// ---------- From the plan to the screen ----------
//
// The plan is tilted a little and bent by slow waves, so streets curve gently
// and districts face different ways instead of forming one endless
// ruler-straight grid. Each wave slides whole streets sideways, which keeps
// them parallel; only a faint one squeezes and stretches the blocks.

const TILT = 0.16;
const COS = Math.cos(TILT);
const SIN = Math.sin(TILT);
/** The waves never move a point further than this. */
const BEND_REACH = 1500 + 180 + 110;

const worldX = (u: number, v: number) => u * COS - v * SIN + 1500 * Math.sin(v / 6000 + 1.3) + 180 * Math.sin(v / 1500 + 4.1) + 110 * Math.sin(u / 1300 + 0.7);
const worldY = (u: number, v: number) => u * SIN + v * COS + 1500 * Math.sin(u / 6400 + 2.9) + 180 * Math.sin(u / 1700 + 0.4) + 110 * Math.sin(v / 1600 + 5.2);

/** Street widths in units, by rank, and the narrowest they get on screen (pixels at zoom 14; thinner further out). */
const STREET_UNITS = [18, 26, 40];
const STREET_FLOOR = [1.3, 2.4, 3.8];
/** Nothing is drawn wider than this (units): a river with its quays and bank streets. */
const WIDEST_FEATURE = 400;

/** One tile's window onto the plan. */
interface View {
  zoom: number;
  /** Screen pixels per unit. */
  scale: number;
  size: number;
  x(u: number, v: number): number;
  y(u: number, v: number): number;
  /** The part of the plan that can show on this tile, with room to spare. */
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

function viewOf(tileX: number, tileY: number, zoom: number, size: number): View {
  const scale = 2 ** (zoom - UNIT_ZOOM);
  const span = size / scale;
  const left = tileX * span;
  const top = tileY * span;
  // Un-tilt the tile's corners to find them in the plan, then widen the box by
  // how far the bend can move things and by half the widest stroke.
  const corners = [
    [left, top],
    [left + span, top],
    [left, top + span],
    [left + span, top + span],
  ];
  const us = corners.map(([x, y]) => x * COS + y * SIN);
  const vs = corners.map(([x, y]) => -x * SIN + y * COS);
  const margin = BEND_REACH + WIDEST_FEATURE / 2 + 24 / scale;
  return {
    zoom,
    scale,
    size,
    x: (u, v) => (worldX(u, v) - left) * scale,
    y: (u, v) => (worldY(u, v) - top) * scale,
    u0: Math.min(...us) - margin,
    u1: Math.max(...us) + margin,
    v0: Math.min(...vs) - margin,
    v1: Math.max(...vs) + margin,
  };
}

/** Where every street crossing near a tile lands on it. Streets run straight from crossing to crossing. */
class Crossings {
  readonly i0: number;
  readonly i1: number;
  readonly j0: number;
  readonly j1: number;
  private readonly columns: number;
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;

  constructor(private readonly view: View) {
    // One line further than the box on each side, because lines stray from their regular places.
    this.i0 = Math.floor(view.u0 / BLOCK.u) - 1;
    this.i1 = Math.ceil(view.u1 / BLOCK.u) + 1;
    this.j0 = Math.floor(view.v0 / BLOCK.v) - 1;
    this.j1 = Math.ceil(view.v1 / BLOCK.v) + 1;
    this.columns = this.i1 - this.i0 + 1;
    const rows = this.j1 - this.j0 + 1;
    this.xs = new Float32Array(this.columns * rows);
    this.ys = new Float32Array(this.columns * rows);
    for (let j = this.j0, n = 0; j <= this.j1; j++) {
      const v = rowAt(j);
      for (let i = this.i0; i <= this.i1; i++, n++) {
        const u = columnAt(i);
        this.xs[n] = view.x(u, v);
        this.ys[n] = view.y(u, v);
      }
    }
  }

  x(i: number, j: number): number {
    return this.xs[(j - this.j0) * this.columns + i - this.i0];
  }

  y(i: number, j: number): number {
    return this.ys[(j - this.j0) * this.columns + i - this.i0];
  }

  /** Can any of blocks i0..i1 × j0..j1 be seen on the tile? */
  blocksShow(i0: number, j0: number, i1: number, j1: number): boolean {
    const xs = [this.x(i0, j0), this.x(i1 + 1, j0), this.x(i0, j1 + 1), this.x(i1 + 1, j1 + 1)];
    const ys = [this.y(i0, j0), this.y(i1 + 1, j0), this.y(i0, j1 + 1), this.y(i1 + 1, j1 + 1)];
    const size = this.view.size;
    return Math.max(...xs) > 0 && Math.min(...xs) < size && Math.max(...ys) > 0 && Math.min(...ys) < size;
  }
}

/** One line of a course as it crosses a tile: a point every few pixels. */
interface Trace {
  k: number;
  /** Counts the points from the same place on every tile, so that patterns along the line match up. */
  first: number;
  xs: number[];
  ys: number[];
}

function traces(view: View, course: Course, stretches: (k: number, from: number, to: number) => Stretch[] = endless): Trace[] {
  const cos = Math.cos(course.heading);
  const sin = Math.sin(course.heading);
  // Where the view's box lies along and across the course's heading.
  const alongs = [view.u0 * cos + view.v0 * sin, view.u1 * cos + view.v0 * sin, view.u0 * cos + view.v1 * sin, view.u1 * cos + view.v1 * sin];
  const acrosses = [view.v0 * cos - view.u0 * sin, view.v0 * cos - view.u1 * sin, view.v1 * cos - view.u0 * sin, view.v1 * cos - view.u1 * sin];
  const step = 8 / view.scale;
  const nearFrom = Math.floor(Math.min(...alongs) / step) * step;
  const nearTo = Math.ceil(Math.max(...alongs) / step) * step;
  const reach = courseReach(course);
  const slack = (WIDEST_FEATURE / 2) * view.scale + 24;
  const found: Trace[] = [];
  for (let k = Math.floor((Math.min(...acrosses) - reach) / course.spacing); k <= Math.ceil((Math.max(...acrosses) + reach) / course.spacing); k++) {
    for (const [from, to] of stretches(k, nearFrom, nearTo)) {
      // Points are counted from where the stretch starts, and its last point is exactly its end.
      const start = Math.max(from, nearFrom - Math.ceil((nearFrom - from) / step) * step);
      const first = Math.max(0, Math.floor((nearFrom - start) / step));
      const last = Math.ceil((Math.min(to, nearTo) - start) / step);
      const trace: Trace = { k, first: Math.round(start / step) + first, xs: [], ys: [] };
      let shows = false;
      for (let n = first; n <= last; n++) {
        const along = Math.min(start + n * step, to);
        const across = courseOffset(course, k, along);
        const x = view.x(along * cos - across * sin, along * sin + across * cos);
        const y = view.y(along * cos - across * sin, along * sin + across * cos);
        trace.xs.push(x);
        trace.ys.push(y);
        shows ||= x > -slack && x < view.size + slack && y > -slack && y < view.size + slack;
      }
      if (shows && trace.xs.length > 1) found.push(trace);
    }
  }
  return found;
}

// ---------- Drawing ----------

function streetWidth(rank: number, view: View): number {
  return Math.max(STREET_UNITS[rank] * view.scale, STREET_FLOOR[rank] * 0.7 ** Math.max(0, 14 - view.zoom));
}

/** The soft outline around streets: a full pixel close up, fading out with distance. */
const casingWidth = (view: View) => Math.min(1, Math.max(0, 0.25 * (view.zoom - 11)));

function stroke(ctx: CanvasRenderingContext2D, path: Path2D, colour: string, width: number): void {
  if (width <= 0) return;
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.stroke(path);
}

function addLine(path: Path2D, trace: Trace): void {
  trace.xs.forEach((x, n) => path[n === 0 ? 'moveTo' : 'lineTo'](x, trace.ys[n]));
}

function centreLine(trace: Trace): Path2D {
  const path = new Path2D();
  addLine(path, trace);
  return path;
}

/** The outline of a band of the given width around a trace — used to keep bridges to the water. */
function band(trace: Trace, width: number): Path2D {
  const path = new Path2D();
  const last = trace.xs.length - 1;
  const edge = (n: number, side: number) => {
    const dx = trace.xs[Math.min(n + 1, last)] - trace.xs[Math.max(n - 1, 0)];
    const dy = trace.ys[Math.min(n + 1, last)] - trace.ys[Math.max(n - 1, 0)];
    const half = (side * width) / 2 / Math.hypot(dx, dy);
    path.lineTo(trace.xs[n] - dy * half, trace.ys[n] + dx * half);
  };
  for (let n = 0; n <= last; n++) edge(n, 1);
  for (let n = last; n >= 0; n--) edge(n, -1);
  path.closePath();
  return path;
}

/** Every other piece of a trace: the light dashes that make a line read as a railway. */
function ties(trace: Trace): Path2D {
  const path = new Path2D();
  for (let n = 0; n < trace.xs.length - 1; n++) {
    if ((trace.first + n) % 2 !== 0) continue;
    path.moveTo(trace.xs[n], trace.ys[n]);
    path.lineTo(trace.xs[n + 1], trace.ys[n + 1]);
  }
  return path;
}

/** One path per street rank, holding every stretch of street near the tile. */
function streetPaths(view: View, crossings: Crossings, lowestRank: number): Path2D[] {
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  const add = (rank: number, i: number, j: number, toI: number, toJ: number) => {
    if (rank < lowestRank) return;
    paths[rank].moveTo(crossings.x(i, j), crossings.y(i, j));
    paths[rank].lineTo(crossings.x(toI, toJ), crossings.y(toI, toJ));
  };
  for (let i = crossings.i0; i <= crossings.i1; i++) {
    for (let j = crossings.j0; j <= crossings.j1; j++) {
      if (j < crossings.j1) add(columnStreet(i, j), i, j, i, j + 1);
      if (i < crossings.i1) add(rowStreet(i, j), i, j, i + 1, j);
    }
  }
  for (const diagonal of traces(view, DIAGONAL, diagonalStretches)) addLine(paths[AVENUE], diagonal);
  return paths;
}

function drawParks(ctx: CanvasRenderingContext2D, view: View, crossings: Crossings): void {
  const lawns = new Path2D();
  const ponds = new Path2D();
  for (let regionI = Math.floor(crossings.i0 / PARK_REGION.i); regionI * PARK_REGION.i < crossings.i1; regionI++) {
    for (let regionJ = Math.floor(crossings.j0 / PARK_REGION.j); regionJ * PARK_REGION.j < crossings.j1; regionJ++) {
      const park = parkIn(regionI, regionJ);
      if (!park) continue;
      // Only the part of the park among the crossings we worked out — the rest is off the tile anyway.
      const i0 = Math.max(park.i0, crossings.i0);
      const i1 = Math.min(park.i1 + 1, crossings.i1);
      const j0 = Math.max(park.j0, crossings.j0);
      const j1 = Math.min(park.j1 + 1, crossings.j1);
      if (i0 >= i1 || j0 >= j1 || !crossings.blocksShow(i0, j0, i1 - 1, j1 - 1)) continue;
      lawns.moveTo(crossings.x(i0, j0), crossings.y(i0, j0));
      for (let i = i0 + 1; i <= i1; i++) lawns.lineTo(crossings.x(i, j0), crossings.y(i, j0));
      for (let j = j0 + 1; j <= j1; j++) lawns.lineTo(crossings.x(i1, j), crossings.y(i1, j));
      for (let i = i1 - 1; i >= i0; i--) lawns.lineTo(crossings.x(i, j1), crossings.y(i, j1));
      for (let j = j1 - 1; j > j0; j--) lawns.lineTo(crossings.x(i0, j), crossings.y(i0, j));
      lawns.closePath();
      if (view.zoom >= 14) addPond(ponds, view, park, regionI, regionJ);
    }
  }
  ctx.fillStyle = COLOURS.park;
  ctx.fill(lawns);
  ctx.fillStyle = COLOURS.water;
  ctx.fill(ponds);
}

/** Parks of more than one block get a pond in the middle of one of their blocks. */
function addPond(ponds: Path2D, view: View, park: Park, regionI: number, regionJ: number): void {
  if (park.i0 === park.i1 && park.j0 === park.j1) return;
  const i = park.i0 + Math.floor(hash(regionI, regionJ, SEED.pondI) * (park.i1 - park.i0 + 1));
  const j = park.j0 + Math.floor(hash(regionI, regionJ, SEED.pondJ) * (park.j1 - park.j0 + 1));
  const u = (columnAt(i) + columnAt(i + 1)) / 2;
  const v = (rowAt(j) + rowAt(j + 1)) / 2;
  const radius = 0.3 * Math.min(columnAt(i + 1) - columnAt(i), rowAt(j + 1) - rowAt(j)) * view.scale;
  const x = view.x(u, v);
  const y = view.y(u, v);
  ponds.moveTo(x + radius, y);
  ponds.ellipse(x, y, radius, radius * (0.55 + 0.3 * hash(regionI, regionJ, SEED.pondShape)), hash(regionI, regionJ, SEED.pondTurn) * Math.PI, 0, 2 * Math.PI);
}

/** How far buildings stand back from the middle of the street on their side of the block (units). */
const setback = (rank: number) => (rank === NONE ? 4 : STREET_UNITS[rank] / 2 + 7);

/** Faint building footprints: rows of houses along the long sides of each block, with yards between them. */
function drawBuildings(ctx: CanvasRenderingContext2D, view: View, crossings: Crossings): void {
  const houses = new Path2D();
  for (let i = crossings.i0; i < crossings.i1; i++) {
    for (let j = crossings.j0; j < crossings.j1; j++) {
      if (!inPark(i, j) && crossings.blocksShow(i, j, i, j)) addBlock(houses, crossings, i, j);
    }
  }
  ctx.fillStyle = COLOURS.building;
  ctx.fill(houses);
  if (view.zoom >= 17) stroke(ctx, houses, COLOURS.buildingEdge, 1);
}

function addBlock(houses: Path2D, crossings: Crossings, i: number, j: number): void {
  const width = columnAt(i + 1) - columnAt(i);
  const height = rowAt(j + 1) - rowAt(j);
  const left = setback(columnStreet(i, j));
  const right = width - setback(columnStreet(i + 1, j));
  const top = setback(rowStreet(i, j));
  const bottom = height - setback(rowStreet(i, j + 1));
  // Rows of houses run along the block's longer side.
  const wide = right - left >= bottom - top;
  const along = wide ? right - left : bottom - top;
  const across = wide ? bottom - top : right - left;
  if (along < 40 || across < 40) return;
  const rows = across > 130 ? 2 : 1;
  const deepest = rows === 2 ? across / 2 - 8 : across;
  const diagonals = diagonalsThrough(i, j);

  // A point of the block, given in units from its top-left crossing, on screen.
  const point = (x: number, y: number, to: 'moveTo' | 'lineTo') => {
    const s = x / width;
    const t = y / height;
    houses[to](
      (1 - t) * ((1 - s) * crossings.x(i, j) + s * crossings.x(i + 1, j)) + t * ((1 - s) * crossings.x(i, j + 1) + s * crossings.x(i + 1, j + 1)),
      (1 - t) * ((1 - s) * crossings.y(i, j) + s * crossings.y(i + 1, j)) + t * ((1 - s) * crossings.y(i, j + 1) + s * crossings.y(i + 1, j + 1)),
    );
  };
  // How far a point of the block is from the middle of a diagonal avenue, with a sign for the side it is on.
  const fromDiagonal = (diagonal: number, x: number, y: number) => (rowAt(j) + y) * DIAGONAL_COS - (columnAt(i) + x) * DIAGONAL_SIN - diagonal;
  const clearOfDiagonals = (x0: number, y0: number, x1: number, y1: number) =>
    diagonals.every((diagonal) => {
      const sides = [fromDiagonal(diagonal, x0, y0), fromDiagonal(diagonal, x1, y0), fromDiagonal(diagonal, x0, y1), fromDiagonal(diagonal, x1, y1)];
      return Math.min(...sides) > setback(AVENUE) || Math.max(...sides) < -setback(AVENUE);
    });

  for (let row = 0; row < rows; row++) {
    let at = 0;
    for (let n = row * 50; at < along - 1; n++) {
      let lot = 38 + 70 * hash(i, j, SEED.lot + n);
      if (along - at - lot < 34) lot = along - at;
      const depth = Math.min(deepest, 55 + 60 * hash(i, j, SEED.houseDepth + n));
      const luck = hash(i, j, SEED.houseLuck + n);
      const gap = luck < 0.3 ? 3 : 0;
      const a0 = at + gap;
      const a1 = at + lot - gap;
      const b0 = row === 0 ? 0 : across - depth;
      const b1 = row === 0 ? depth : across;
      at += lot;
      // Now and then a lot is left empty.
      if (luck > 0.93) continue;
      const x0 = left + (wide ? a0 : b0);
      const x1 = left + (wide ? a1 : b1);
      const y0 = top + (wide ? b0 : a0);
      const y1 = top + (wide ? b1 : a1);
      if (!clearOfDiagonals(x0, y0, x1, y1)) continue;
      point(x0, y0, 'moveTo');
      point(x1, y0, 'lineTo');
      point(x1, y1, 'lineTo');
      point(x0, y1, 'lineTo');
      houses.closePath();
    }
  }
}

function drawTile(ctx: CanvasRenderingContext2D, tileX: number, tileY: number, zoom: number, size: number): void {
  const view = viewOf(tileX, tileY, zoom, size);
  const crossings = new Crossings(view);
  const streets = streetPaths(view, crossings, zoom >= 13 ? SIDE : zoom >= 11 ? MAIN : AVENUE);
  const rivers = traces(view, RIVER).map((trace) => ({ trace, line: centreLine(trace), water: Math.max(riverWidth(trace.k) * view.scale, 1.6) }));
  const railways = traces(view, RAILWAY).map((trace) => ({ trace, line: centreLine(trace) }));
  const casing = casingWidth(view);
  const widths = [SIDE, MAIN, AVENUE].map((rank) => streetWidth(rank, view));
  const fills = [COLOURS.street, COLOURS.street, COLOURS.avenue];
  const casings = [COLOURS.streetCasing, COLOURS.streetCasing, COLOURS.avenueCasing];
  // Close up, a street runs along each bank of the river, with a strip of quay between it and the water.
  const quay = zoom >= 14 ? Math.max(12 * view.scale, 1) : 0;
  const bankStreet = zoom >= 14 ? widths[SIDE] : 0;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = COLOURS.land;
  ctx.fillRect(0, 0, size, size);

  if (zoom >= 16) drawBuildings(ctx, view, crossings);
  drawParks(ctx, view, crossings);
  // The railway's bed clears a strip through the buildings.
  if (zoom >= 15) for (const railway of railways) stroke(ctx, railway.line, COLOURS.railBed, 46 * view.scale);

  // All outlines first, then all fills, so streets flow into each other at junctions.
  for (const river of rivers) stroke(ctx, river.line, COLOURS.streetCasing, bankStreet && river.water + 2 * (quay + bankStreet + casing));
  streets.forEach((path, rank) => stroke(ctx, path, casings[rank], widths[rank] + 2 * casing));
  for (const river of rivers) stroke(ctx, river.line, COLOURS.street, bankStreet && river.water + 2 * (quay + bankStreet));
  streets.forEach((path, rank) => stroke(ctx, path, fills[rank], widths[rank]));

  // Water covers the streets that reach it…
  for (const river of rivers) {
    stroke(ctx, river.line, COLOURS.quay, quay && river.water + 2 * quay);
    stroke(ctx, river.line, COLOURS.water, river.water);
  }
  // …then the bigger streets are drawn again, over the water only: the bridges.
  for (const river of rivers) {
    ctx.save();
    ctx.clip(band(river.trace, river.water + 2 * quay));
    for (const rank of [MAIN, AVENUE]) stroke(ctx, streets[rank], COLOURS.bridgeCasing, widths[rank] + 2 * Math.max(casing, 0.5));
    for (const rank of [MAIN, AVENUE]) stroke(ctx, streets[rank], fills[rank], widths[rank]);
    ctx.restore();
  }

  ctx.lineCap = 'butt';
  for (const railway of railways) {
    stroke(ctx, railway.line, COLOURS.rail, Math.max(5 * view.scale, zoom >= 13 ? 1.8 : 1));
    if (zoom >= 13) stroke(ctx, ties(railway.trace), COLOURS.railTies, Math.max(2.4 * view.scale, 0.9));
  }
}

// ---------- The Leaflet layer ----------

/** Sharp on high-density screens, but no more than 2× — beyond that, tiles cost a lot of memory for little gain. */
const pixelRatio = () => Math.min(window.devicePixelRatio || 1, 2);

class SketchLayer extends L.GridLayer {
  override createTile(coords: L.Coords): HTMLCanvasElement {
    const size = this.getTileSize().x;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round(size * pixelRatio());
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(canvas.width / size, canvas.width / size);
      drawTile(ctx, coords.x, coords.y, coords.z, size);
    }
    return canvas;
  }

  override onAdd(map: L.Map): this {
    // Show land, not a flash of another colour, where tiles are still to be drawn.
    map.getContainer().style.background = COLOURS.land;
    return super.onAdd(map);
  }

  override onRemove(map: L.Map): this {
    map.getContainer().style.background = '';
    return super.onRemove(map);
  }
}

/** A map layer that draws the sketch city. Use it in place of a tile layer. */
export function sketchLayer(): L.GridLayer {
  return new SketchLayer({ attribution: SKETCH_ATTRIBUTION, maxZoom: 19 });
}
