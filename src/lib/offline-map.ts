import L from 'leaflet';
import { OFFLINE_CITIES, OFFLINE_WORLD } from './offline-map-data';
import { gunzip, LAYER, readOfflineFileInSteps, TUNNEL, type OfflineLayer, type OfflinePatch } from './offline-map-format';

/*
 * The offline map: a real map, drawn in the browser from data that ships with
 * the app, for wherever map tiles cannot be loaded (no network, a sandboxed
 * frame, a network that blocks the tile server).
 *
 * It knows four levels of detail, all taken from OpenStreetMap and Natural
 * Earth (see src/lib/offline-map-data/SOURCES.md):
 *
 *   0  the whole Earth    land and sea, large lakes, country borders and the
 *                         names of countries, seas and the largest cities
 *   1  a region           coast, lakes, motorways and towns for some 300 km
 *                         around each of the demo cities
 *   2  the area of a city water, green, main roads and railways for some
 *                         40 km around it
 *   3  its streets        every street, park and name in a box of about 9 km
 *                         around the centre
 *
 * Away from those cities it draws only what it knows to be there: land, sea
 * and coast. It never makes anything up, and its credit line says where the
 * street detail ends. Towards the edge of its box each level fades into the
 * coarser one around it.
 *
 * Drawing is done in small portions with pauses in between, so the page keeps
 * answering while the map fills in, however far the view jumps.
 */

/** Every colour of the offline map, in one place. */
export const OFFLINE_MAP_COLOURS = {
  land: '#EEF2F9',
  water: '#C4E1FF',
  green: '#D6ECDF',
  /** Hospitals, schools, industry and railway land: a touch darker than plain land. */
  builtUp: '#E6EBF5',
  minorStreet: '#FFFFFF',
  minorStreetEdge: '#DCE3EF',
  mainStreet: '#FFFFFF',
  mainStreetEdge: '#C8D3E6',
  /** Motorways are violet rather than blue, so that from far out they cannot be taken for rivers. */
  motorway: '#E2DCFB',
  motorwayEdge: '#B3A7EA',
  railway: '#B7C1D6',
  border: '#B9C6DD',
  streetName: '#44537A',
  waterName: '#3A6DB3',
  parkName: '#3E7A5A',
  districtName: 'rgba(10, 16, 48, 0.7)',
  countryName: 'rgba(10, 16, 48, 0.55)',
  cityName: '#0A1030',
  /** The soft outline that keeps a name readable on top of streets. */
  nameOutline: 'rgba(255, 255, 255, 0.9)',
};

const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>';
const PROTOMAPS_CREDIT = '<a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a>';

/** "New York, Zürich, Berlin and London" */
const cityNames = (): string => {
  const names = OFFLINE_CITIES.map((city) => city.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');
};

/** The credit line of the offline map. A narrow map gets the short one, so it stays on one line. */
export const offlineAttribution = (narrow = false): string =>
  narrow ? `Offline map | ${OSM_CREDIT}` : `Offline map: street detail for ${cityNames()} | ${OSM_CREDIT}, ${PROTOMAPS_CREDIT}`;

const TILE = 256;
const MAX_ZOOM = 19;
/** The zoom from which each level of detail is drawn: the whole Earth, a region, the area of a city, its streets. */
const LEVEL_FROM = [0, 8, 11, 12];
/** Country borders are only accurate to a kilometre or two: closer than this they would be drawn in the wrong place. */
const BORDERS_UNTIL = 9;
/** A level fades out over this share of the shorter side of its box. */
const FADE = 0.07;
/** How long drawing may keep the page busy before it has to let go again, in milliseconds. */
const PORTION_MS = 6;

type Box = readonly [number, number, number, number];

/** The boxes of every city by level (index 0 is level 1), and the part of each inside which nothing coarser shows through. */
const CITY_BOXES: ReadonlyArray<ReadonlyArray<Box>> = OFFLINE_CITIES.map((city) => city.boxes);
const SOLID_BOXES: ReadonlyArray<ReadonlyArray<Box>> = CITY_BOXES.map((boxes) =>
  boxes.map((box): Box => {
    const fade = FADE * Math.min(box[2] - box[0], box[3] - box[1]);
    return [box[0] + fade, box[1] + fade, box[2] - fade, box[3] - fade];
  }),
);
/**
 * For every level, the boxes in which the names of the next finer level take over: its own box, less the outer
 * half of the strip it fades out in. Out there its streets are too faint to carry a name.
 */
const NAME_BOXES: ReadonlyArray<ReadonlyArray<Box>> = [0, 1, 2].map((level) =>
  CITY_BOXES.map((boxes): Box => {
    const box = boxes[level];
    const half = (FADE / 2) * Math.min(box[2] - box[0], box[3] - box[1]);
    return [box[0] + half, box[1] + half, box[2] - half, box[3] - half];
  }),
);

// ---- Loading the data -------------------------------------------------------

interface DataFile {
  url: string;
  state: 'new' | 'loading' | 'ready' | 'failed';
  patches: OfflinePatch[];
  /** When it was last asked for. */
  askedAt: number;
  /** How many times in a row it has failed to arrive, and when it is due to be asked for again. */
  failures: number;
  retryAt: number;
  retry: ReturnType<typeof setTimeout> | null;
}

const dataFiles = new Map<string, DataFile>();

/** How long a file that failed to arrive is left alone before it is asked for again: longer every time, so a host that is down is not pestered. */
const RETRY_AFTER_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/**
 * How long tiles wait for a file that is on its way before they are drawn
 * from what has arrived. Most of the time a file is there well within this,
 * and waiting saves drawing everything twice. On a slow line it is not, and
 * a coarse map now is better than a fine one in half a minute.
 */
const PATIENCE_MS = 2_000;

async function unpacked(url: string, failures: number): Promise<Uint8Array> {
  let packed: Uint8Array;
  if (url.startsWith('data:')) {
    // A page that is one single file carries the data inside itself (scripts/single-file.cjs puts it there): no network needed.
    const text = atob(url.slice(url.indexOf(',') + 1));
    packed = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) packed[i] = text.charCodeAt(i);
  } else {
    // A file that failed before is given longer, and fetched afresh: what the browser kept of it may be the damaged copy.
    const response = await fetch(url, { cache: failures ? 'reload' : 'default', signal: AbortSignal.timeout?.(15_000 * Math.min(4, failures + 1)) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    packed = new Uint8Array(await response.arrayBuffer());
  }
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // Unpacked the slow way below, which says for certain whether the file is damaged.
    }
  }
  return gunzip(packed);
}

/** Do work that comes in steps a few milliseconds at a time, so that the page can answer in between. */
function inPortions<T>(steps: Generator<void, T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const carryOn = (): void => {
      const until = performance.now() + PORTION_MS;
      try {
        for (;;) {
          const step = steps.next();
          if (step.done) return resolve(step.value);
          if (performance.now() >= until) break;
        }
      } catch (err) {
        return reject(err instanceof Error ? err : new Error(String(err)));
      }
      setTimeout(carryOn, 0);
    };
    carryOn();
  });
}

/** Fetch a file and read it. However that ends, the tiles that want the file hear of it. */
function load(file: DataFile): void {
  if (file.retry !== null) clearTimeout(file.retry);
  file.retry = null;
  file.state = 'loading';
  file.askedAt = Date.now();
  // Tiles wait for a first try only so long; the queue has to look again when that time is up.
  if (!file.failures) setTimeout(pumpSoon, PATIENCE_MS + 50);
  unpacked(file.url, file.failures)
    .then((bytes) => inPortions(readOfflineFileInSteps(bytes)))
    .then((patches) => {
      file.patches = patches;
      for (const patch of patches) siblings.set(patch, patches);
      file.state = 'ready';
      file.failures = 0;
    })
    .catch(() => {
      // Cut short, damaged or not there at all: a failed file, to be asked for again after a pause.
      file.state = 'failed';
      file.retryAt = Date.now() + RETRY_AFTER_MS[Math.min(file.failures, RETRY_AFTER_MS.length - 1)];
      file.failures++;
      retryInTime(file);
    })
    .finally(() => arrived(file));
}

/** Whether a tile on a map is drawn from this file. */
const wanted = (file: DataFile): boolean => {
  for (const job of tiles.values()) if (job.files.includes(file)) return true;
  return false;
};

/**
 * See to it that a failed file is asked for again when its pause is over, as
 * long as a tile on a map wants it. With no such tile nothing is fetched: the
 * next tile that asks for the file starts this again.
 */
function retryInTime(file: DataFile): void {
  // What is inside the page itself will not be any different the next time.
  if (file.retry !== null || file.url.startsWith('data:')) return;
  file.retry = setTimeout(() => {
    file.retry = null;
    if (file.state === 'failed' && wanted(file)) load(file);
  }, Math.max(0, file.retryAt - Date.now()));
}

// The network is back: no reason to sit out the rest of a pause.
window.addEventListener('online', () => {
  for (const file of dataFiles.values()) {
    if (file.state === 'failed' && !file.url.startsWith('data:') && wanted(file)) load(file);
  }
});

/** The file with this name, fetched if it has not been asked for yet. One that failed to arrive is tried again after a while. */
function dataFile(id: string, url: string): DataFile {
  let file = dataFiles.get(id);
  if (!file) dataFiles.set(id, (file = { url, state: 'new', patches: [], askedAt: 0, failures: 0, retryAt: 0, retry: null }));
  if (file.state === 'new') load(file);
  else if (file.state === 'failed') retryInTime(file);
  return file;
}

/** Whether tiles wait for a file before they are drawn: only for a first try, and not for long. After that they are drawn without it, and again when it arrives. */
const awaited = (file: DataFile): boolean => file.state === 'new' || (file.state === 'loading' && !file.failures && Date.now() - file.askedAt < PATIENCE_MS);

/** Whether a tile reaches into a box given as [west, north, east, south] in fractions of the world. */
function tileTouches(box: Box, z: number, x: number, y: number): boolean {
  const size = 2 ** -z;
  return x * size < box[2] && (x + 1) * size > box[0] && y * size < box[3] && (y + 1) * size > box[1];
}

/** Whether a tile lies entirely inside such a box. */
function tileWithin(box: Box, z: number, x: number, y: number): boolean {
  const size = 2 ** -z;
  return x * size >= box[0] && (x + 1) * size <= box[2] && y * size >= box[1] && (y + 1) * size <= box[3];
}

/** The data files one tile is drawn from. */
function filesFor(z: number, x: number, y: number): DataFile[] {
  const files = [dataFile(OFFLINE_WORLD.id, OFFLINE_WORLD.url)];
  if (z >= LEVEL_FROM[1]) {
    OFFLINE_CITIES.forEach((city, c) => {
      if (tileTouches(CITY_BOXES[c][0], z, x, y)) files.push(dataFile(city.id, city.url));
    });
  }
  return files;
}

// ---- Finding what is near a tile ---------------------------------------------

let hits = new Uint32Array(1024);
const seenBy = new WeakMap<OfflineLayer, Uint32Array>();
let search = 0;

/**
 * The features of a layer that reach into a box (in units of the patch). Their
 * numbers are left in `hits`; the count is returned.
 */
function near(layer: OfflineLayer, patch: OfflinePatch, west: number, north: number, east: number, south: number): number {
  let seen = seenBy.get(layer);
  if (!seen) seenBy.set(layer, (seen = new Uint32Array(layer.count)));
  search++;
  const grid = layer.grid;
  const cellOf = (value: number, size: number) => Math.max(0, Math.min(grid - 1, Math.floor((value / size) * grid)));
  const c0 = cellOf(west, patch.width);
  const c1 = cellOf(east, patch.width);
  const r0 = cellOf(north, patch.height);
  const r1 = cellOf(south, patch.height);
  let count = 0;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = r * grid + c;
      for (let at = layer.cellStart[cell]; at < layer.cellStart[cell + 1]; at++) {
        const i = layer.cellItems[at];
        if (seen[i] === search) continue;
        seen[i] = search;
        if (layer.box[i * 4] > east || layer.box[i * 4 + 2] < west || layer.box[i * 4 + 1] > south || layer.box[i * 4 + 3] < north) continue;
        if (count === hits.length) {
          const larger = new Uint32Array(hits.length * 2);
          larger.set(hits);
          hits = larger;
        }
        hits[count++] = i;
      }
    }
  }
  return count;
}

// ---- Drawing shapes ----------------------------------------------------------

/** Where a patch lands on the tile being drawn: canvas pixel = offset + unit * scale. */
interface Placing {
  z: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  /** The tile, with a margin, in units of the patch. */
  west: number;
  north: number;
  east: number;
  south: number;
  /** Canvas pixels per screen pixel. */
  ratio: number;
  /** Canvas pixels across the tile. */
  size: number;
}

function placing(patch: OfflinePatch, z: number, x: number, y: number, size: number, ratio: number, margin: number): Placing {
  const scale = (size * 2 ** z) / 2 ** patch.unitBits;
  const offsetX = patch.x0 * scale - x * size;
  const offsetY = patch.y0 * scale - y * size;
  return {
    z,
    scale,
    offsetX,
    offsetY,
    west: (-margin - offsetX) / scale,
    north: (-margin - offsetY) / scale,
    east: (size + margin - offsetX) / scale,
    south: (size + margin - offsetY) / scale,
    ratio,
    size,
  };
}

let clipA = new Float64Array(4096);
let clipB = new Float64Array(4096);

/**
 * Cut a ring to a rectangle (Sutherland and Hodgman's way). `clipA` holds the
 * ring going in and the result coming out; the new number of points is returned.
 * A continent is thousands of points, almost all far outside the tile; without
 * this the canvas would be handed coordinates millions of pixels away.
 */
function clipRing(count: number, west: number, north: number, east: number, south: number): number {
  for (let edge = 0; edge < 4 && count > 0; edge++) {
    if (clipB.length < count * 4 + 8) clipB = new Float64Array(count * 4 + 8);
    const vertical = edge < 2;
    const limit = edge === 0 ? west : edge === 1 ? east : edge === 2 ? north : south;
    const keepBelow = edge === 1 || edge === 3;
    let made = 0;
    let px = clipA[count * 2 - 2];
    let py = clipA[count * 2 - 1];
    let pInside = keepBelow ? (vertical ? px : py) <= limit : (vertical ? px : py) >= limit;
    for (let i = 0; i < count; i++) {
      const qx = clipA[i * 2];
      const qy = clipA[i * 2 + 1];
      const qInside = keepBelow ? (vertical ? qx : qy) <= limit : (vertical ? qx : qy) >= limit;
      if (pInside !== qInside) {
        // The edge of the ring crosses the limit: add the point where it does.
        const t = vertical ? (limit - px) / (qx - px) : (limit - py) / (qy - py);
        clipB[made * 2] = vertical ? limit : px + (qx - px) * t;
        clipB[made * 2 + 1] = vertical ? py + (qy - py) * t : limit;
        made++;
      }
      if (qInside) {
        clipB[made * 2] = qx;
        clipB[made * 2 + 1] = qy;
        made++;
      }
      px = qx;
      py = qy;
      pInside = qInside;
    }
    [clipA, clipB] = [clipB, clipA];
    count = made;
  }
  return count;
}

/**
 * A corner closer than this to the one drawn before it, in canvas pixels, is
 * left out: nobody can see it, and from far away that is most of the corners
 * of a coastline. Drawing them all the same made a tile of the whole world
 * take many times longer than any other.
 */
const TOO_CLOSE = 0.5;

/** Fill every polygon of a layer that reaches into the tile. */
function fillLayer(ctx: CanvasRenderingContext2D, patch: OfflinePatch, id: number, at: Placing, colour: string): void {
  const layer = patch.layers.get(id);
  if (!layer) return;
  const { scale, offsetX, offsetY } = at;
  const xy = patch.xy;
  const found = near(layer, patch, at.west, at.north, at.east, at.south);
  // Far enough outside the tile that a clipped edge never shows, close enough for the canvas to stay exact.
  const reach = at.size * 4;
  let px = 0;
  let py = 0;
  ctx.beginPath();
  for (let h = 0; h < found; h++) {
    const i = hits[h];
    const wide = (layer.box[i * 4 + 2] - layer.box[i * 4]) * scale;
    const tall = (layer.box[i * 4 + 3] - layer.box[i * 4 + 1]) * scale;
    // Smaller than a pixel: not worth the work.
    if (wide < at.ratio && tall < at.ratio) continue;
    const far = layer.box[i * 4] * scale + offsetX < -reach || layer.box[i * 4 + 1] * scale + offsetY < -reach || wide > reach * 2 || tall > reach * 2;
    for (let part = layer.first[i]; part < layer.first[i + 1]; part++) {
      const from = layer.start[part];
      const to = layer.start[part + 1];
      if (!far) {
        ctx.moveTo((px = xy[from * 2] * scale + offsetX), (py = xy[from * 2 + 1] * scale + offsetY));
        for (let p = from + 1; p < to; p++) {
          const qx = xy[p * 2] * scale + offsetX;
          const qy = xy[p * 2 + 1] * scale + offsetY;
          if (p < to - 1 && Math.abs(qx - px) < TOO_CLOSE && Math.abs(qy - py) < TOO_CLOSE) continue;
          ctx.lineTo((px = qx), (py = qy));
        }
        ctx.closePath();
        continue;
      }
      if (clipA.length < (to - from) * 2) clipA = new Float64Array((to - from) * 2);
      let count = 0;
      for (let p = from; p < to; p++) {
        const qx = xy[p * 2] * scale + offsetX;
        const qy = xy[p * 2 + 1] * scale + offsetY;
        if (p > from && p < to - 1 && Math.abs(qx - px) < TOO_CLOSE && Math.abs(qy - py) < TOO_CLOSE) continue;
        clipA[count * 2] = px = qx;
        clipA[count * 2 + 1] = py = qy;
        count++;
      }
      count = clipRing(count, -reach, -reach, at.size + reach, at.size + reach);
      if (count < 3) continue;
      ctx.moveTo(clipA[0], clipA[1]);
      for (let p = 1; p < count; p++) ctx.lineTo(clipA[p * 2], clipA[p * 2 + 1]);
      ctx.closePath();
    }
  }
  ctx.fillStyle = colour;
  ctx.fill();
}

/** The lines of a layer that reach into the tile, as one path. Null when there are none. */
function linePath(patch: OfflinePatch, id: number, at: Placing): Path2D | null {
  const layer = patch.layers.get(id);
  if (!layer) return null;
  const { scale, offsetX, offsetY } = at;
  const xy = patch.xy;
  const found = near(layer, patch, at.west, at.north, at.east, at.south);
  if (!found) return null;
  const path = new Path2D();
  // A line that leaves the tile is followed a little way out and cut there: far enough that the cut end cannot show.
  const low = -at.size;
  const high = at.size * 2;
  for (let h = 0; h < found; h++) {
    const i = hits[h];
    const from = layer.start[layer.first[i]];
    const to = layer.start[layer.first[i] + 1];
    let px = xy[from * 2] * scale + offsetX;
    let py = xy[from * 2 + 1] * scale + offsetY;
    let pOut = px < low || px > high || py < low || py > high;
    let drawing = false;
    for (let p = from + 1; p < to; p++) {
      const qx = xy[p * 2] * scale + offsetX;
      const qy = xy[p * 2 + 1] * scale + offsetY;
      if (p < to - 1 && Math.abs(qx - px) < TOO_CLOSE && Math.abs(qy - py) < TOO_CLOSE) continue;
      const qOut = qx < low || qx > high || qy < low || qy > high;
      if (!pOut && !qOut) {
        if (!drawing) path.moveTo(px, py);
        path.lineTo(qx, qy);
        drawing = true;
      } else if ((px < low && qx < low) || (px > high && qx > high) || (py < low && qy < low) || (py > high && qy > high)) {
        // A stretch that stays on one side of the tile.
        drawing = false;
      } else {
        // The part of the stretch from t0 to t1 is near the tile (Liang and Barsky's way of finding it).
        const dx = qx - px;
        const dy = qy - py;
        let t0 = 0;
        let t1 = 1;
        for (let side = 0; side < 4 && t0 <= t1; side++) {
          const along = side === 0 ? -dx : side === 1 ? dx : side === 2 ? -dy : dy;
          const room = side === 0 ? px - low : side === 1 ? high - px : side === 2 ? py - low : high - py;
          if (along === 0) {
            if (room < 0) t0 = 2;
          } else if (along < 0) t0 = Math.max(t0, room / along);
          else t1 = Math.min(t1, room / along);
        }
        if (t0 <= t1) {
          if (!drawing || t0 > 0) path.moveTo(px + dx * t0, py + dy * t0);
          path.lineTo(px + dx * t1, py + dy * t1);
        }
        drawing = t0 <= t1 && t1 === 1;
      }
      px = qx;
      py = qy;
      pOut = qOut;
    }
  }
  return path;
}

/** How wide each kind of road is drawn, in screen pixels, from zoom 8 (first number) to zoom 19 (last). */
const ROAD_WIDTHS: Record<number, number[]> = {
  [LAYER.motorway]: [0.9, 1.1, 1.4, 1.8, 2.3, 3, 4.2, 6, 9, 14, 24, 40],
  [LAYER.main]: [0.5, 0.7, 0.9, 1.2, 1.7, 2.4, 3.4, 5, 7.5, 12, 21, 36],
  [LAYER.street]: [0, 0, 0.5, 0.8, 1.1, 1.7, 2.5, 3.8, 6, 10, 18, 30],
  [LAYER.ramp]: [0, 0, 0, 0, 0.8, 1.2, 1.8, 2.8, 4.5, 7.5, 13, 22],
  [LAYER.minor]: [0, 0, 0, 0, 0.5, 0.7, 1.2, 2.2, 4, 7.5, 14, 24],
  [LAYER.pedestrian]: [0, 0, 0, 0, 0, 0, 0.8, 1.4, 2.6, 5, 9, 15],
};
const RAIL_WIDTHS = [0, 0, 0.5, 0.6, 0.7, 0.9, 1, 1.2, 1.5, 2, 2.6, 3.2];
const widthAt = (widths: number[], z: number): number => widths[Math.max(0, Math.min(widths.length - 1, z - 8))];

/** Roads from the least to the most important: later ones are drawn on top. */
const ROADS = [LAYER.pedestrian, LAYER.minor, LAYER.ramp, LAYER.street, LAYER.main, LAYER.motorway];

function roadColours(id: number): { fill: string; edge: string } {
  const c = OFFLINE_MAP_COLOURS;
  if (id === LAYER.motorway || id === LAYER.ramp) return { fill: c.motorway, edge: c.motorwayEdge };
  if (id === LAYER.main || id === LAYER.street) return { fill: c.mainStreet, edge: c.mainStreetEdge };
  return { fill: c.minorStreet, edge: c.minorStreetEdge };
}

/** Everything of one patch except its names. */
function drawPatch(ctx: CanvasRenderingContext2D, patch: OfflinePatch, z: number, x: number, y: number, size: number, ratio: number): void {
  const c = OFFLINE_MAP_COLOURS;
  const at = placing(patch, z, x, y, size, ratio, 2 * ratio);

  const borders = (): void => {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = c.border;
    ctx.lineWidth = (z < 4 ? 0.8 : z < 7 ? 1.1 : 1.5) * ratio;
    const agreed = linePath(patch, LAYER.border, at);
    if (agreed) ctx.stroke(agreed);
    const disputed = linePath(patch, LAYER.disputed, at);
    if (disputed) {
      ctx.setLineDash([3 * ratio, 3 * ratio]);
      ctx.stroke(disputed);
      ctx.setLineDash([]);
    }
  };

  if (patch.level === 0) {
    fillLayer(ctx, patch, LAYER.land, at, c.land);
    fillLayer(ctx, patch, LAYER.water, at, c.water);
    // The borders of the world map are drawn with a broad brush: from close by they would be visibly beside the truth.
    if (z <= BORDERS_UNTIL) borders();
    return;
  }

  // A patch around a city covers its whole box: first plain land, then what lies on it.
  ctx.fillStyle = c.land;
  ctx.fillRect(at.offsetX, at.offsetY, patch.width * at.scale, patch.height * at.scale);
  fillLayer(ctx, patch, LAYER.tint, at, c.builtUp);
  fillLayer(ctx, patch, LAYER.green, at, c.green);
  fillLayer(ctx, patch, LAYER.water, at, c.water);
  fillLayer(ctx, patch, LAYER.pier, at, c.land);
  if (z >= 15) fillLayer(ctx, patch, LAYER.plaza, at, c.minorStreet);
  borders();

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Lines are wide: look a little further around the tile than for shapes.
  const widest = widthAt(ROAD_WIDTHS[LAYER.motorway], z) * ratio;
  const wide = placing(patch, z, x, y, size, ratio, widest / 2 + 3 * ratio);

  // Tunnels show through faintly, without an edge, underneath everything else.
  ctx.globalAlpha = 0.45;
  for (const id of ROADS) {
    const width = widthAt(ROAD_WIDTHS[id], z) * ratio;
    const path = width >= 0.6 * ratio ? linePath(patch, id + TUNNEL, wide) : null;
    if (!path) continue;
    ctx.strokeStyle = roadColours(id).fill;
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
  ctx.globalAlpha = 1;

  const railWidth = widthAt(RAIL_WIDTHS, z) * ratio;
  const rails = railWidth > 0 ? linePath(patch, LAYER.rail, wide) : null;
  if (rails) {
    ctx.strokeStyle = c.railway;
    ctx.lineWidth = railWidth;
    ctx.stroke(rails);
  }

  // All the edges first and then all the surfaces, so that streets run into each other without a line across the junction.
  const edge = (z >= 17 ? 1.4 : z >= 15 ? 1.1 : 0.9) * ratio;
  const paths: Array<{ id: number; path: Path2D; width: number }> = [];
  for (const id of ROADS) {
    const width = widthAt(ROAD_WIDTHS[id], z) * ratio;
    const path = width > 0 ? linePath(patch, id, wide) : null;
    if (path) paths.push({ id, path, width });
  }
  for (const { id, path, width } of paths) {
    ctx.strokeStyle = roadColours(id).edge;
    ctx.lineWidth = width + edge * 2;
    ctx.stroke(path);
  }
  for (const { id, path, width } of paths) {
    ctx.strokeStyle = roadColours(id).fill;
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
}

let fadeCanvas: HTMLCanvasElement | null = null;

/**
 * Draw a patch whose edge runs through this tile: full strength well inside
 * its box, fading to nothing at the edge, so that what is underneath (the
 * coarser level) shows through more and more.
 */
function drawPatchFading(ctx: CanvasRenderingContext2D, patch: OfflinePatch, z: number, x: number, y: number, size: number, ratio: number): void {
  fadeCanvas ??= document.createElement('canvas');
  if (fadeCanvas.width !== size) fadeCanvas.width = fadeCanvas.height = size;
  const soft = fadeCanvas.getContext('2d');
  if (!soft) return drawPatch(ctx, patch, z, x, y, size, ratio);
  soft.globalCompositeOperation = 'source-over';
  soft.clearRect(0, 0, size, size);
  drawPatch(soft, patch, z, x, y, size, ratio);

  const at = placing(patch, z, x, y, size, ratio, 0);
  const fade = FADE * Math.min(patch.width, patch.height) * at.scale;
  const west = at.offsetX;
  const north = at.offsetY;
  const east = at.offsetX + patch.width * at.scale;
  const south = at.offsetY + patch.height * at.scale;
  // One ramp per edge that is near this tile: nothing is kept beyond the edge, everything from `fade` inside it.
  soft.globalCompositeOperation = 'destination-in';
  const ramp = (x0: number, y0: number, x1: number, y1: number): void => {
    const gradient = soft.createLinearGradient(x0, y0, x1, y1);
    // Slow at both ends, like a door closer.
    for (const [stop, strength] of [[0, 0], [0.25, 0.1], [0.5, 0.5], [0.75, 0.9], [1, 1]]) gradient.addColorStop(stop, `rgba(0, 0, 0, ${strength})`);
    soft.fillStyle = gradient;
    // The whole tile every time: "destination-in" wipes whatever the filled shape leaves out.
    soft.fillRect(0, 0, size, size);
  };
  if (west + fade > 0) ramp(west, 0, west + fade, 0);
  if (east - fade < size) ramp(east, 0, east - fade, 0);
  if (north + fade > 0) ramp(0, north, 0, north + fade);
  if (south - fade < size) ramp(0, south, 0, south - fade);
  ctx.drawImage(fadeCanvas, 0, 0);
}

// ---- Names -------------------------------------------------------------------

interface NameStyle {
  size: number;
  weight: number;
  italic?: boolean;
  colour: string;
}

interface PlacedName {
  text: string;
  /** The middle of the name, in screen pixels of the whole world at this zoom. */
  x: number;
  y: number;
  /** Turned by this much, for names that follow a street. */
  angle: number;
  style: NameStyle;
}

let fontFamily = 'system-ui, sans-serif';
const fontOf = (style: NameStyle): string => `${style.italic ? 'italic ' : ''}${style.weight} ${style.size}px ${fontFamily}`;

let measuring: CanvasRenderingContext2D | null = null;
const widths = new Map<string, number>();

function widthOf(text: string, style: NameStyle): number {
  const font = fontOf(style);
  const key = `${font}|${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    measuring ??= document.createElement('canvas').getContext('2d');
    if (!measuring) return text.length * style.size * 0.55;
    measuring.font = font;
    width = measuring.measureText(text).width;
    widths.set(key, width);
  }
  return width;
}

/** Keeps names from being written on top of each other. Boxes are [west, north, east, south] in screen pixels. */
class Room {
  private readonly cells = new Map<number, number[]>();
  private readonly boxes: number[] = [];
  private static readonly CELL = 64;

  private visit(west: number, north: number, east: number, south: number, each: (cell: number) => boolean): boolean {
    for (let cy = Math.floor(north / Room.CELL); cy <= Math.floor(south / Room.CELL); cy++) {
      for (let cx = Math.floor(west / Room.CELL); cx <= Math.floor(east / Room.CELL); cx++) {
        if (each(cy * 4194304 + cx)) return true;
      }
    }
    return false;
  }

  /** Whether every one of these boxes is still free. */
  free(boxes: number[]): boolean {
    for (let b = 0; b < boxes.length; b += 4) {
      const taken = this.visit(boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3], (cell) => {
        for (const o of this.cells.get(cell) ?? []) {
          if (boxes[b] < this.boxes[o + 2] && boxes[b + 2] > this.boxes[o] && boxes[b + 1] < this.boxes[o + 3] && boxes[b + 3] > this.boxes[o + 1]) return true;
        }
        return false;
      });
      if (taken) return false;
    }
    return true;
  }

  take(boxes: number[]): void {
    for (let b = 0; b < boxes.length; b += 4) {
      const at = this.boxes.length;
      this.boxes.push(boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3]);
      this.visit(boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3], (cell) => {
        const list = this.cells.get(cell);
        if (list) list.push(at);
        else this.cells.set(cell, [at]);
        return false;
      });
    }
  }
}

/** The names of one patch at one zoom, sorted by the tile they are drawn on. `work` is what is left to do before they are complete. */
interface NamePlan {
  names: Map<number, PlacedName[]>;
  work: Iterator<void> | null;
  /** The space taken so far. The levels of one city share it, so that their names keep clear of each other where the levels meet. */
  room: Room;
}
const plansOf = new WeakMap<OfflinePatch, Map<number, NamePlan>>();
const tileKey = (x: number, y: number): number => y * 1048576 + x;

interface PointStyle {
  id: number;
  style: NameStyle;
  /** Only the points of this rank, if given. */
  rank?: number;
  from?: number;
  until?: number;
  /** Free space kept around the name, in pixels. */
  space?: number;
  /** Show a name this many zooms later than the data suggests: for names that would crowd out more important ones. */
  later?: number;
}

/** Which named points of a patch are shown at a zoom, and how. Earlier entries get their place first. */
function pointStyles(level: number, z: number): PointStyle[] {
  const c = OFFLINE_MAP_COLOURS;
  if (level === 0) {
    const city = { size: z < 5 ? 11.5 : z < 8 ? 12.5 : 14, weight: 600, colour: c.cityName };
    return [
      // Rank 0 are the cities this app has something in: their names come before all others.
      { id: LAYER.city, rank: 0, style: city, space: 6 },
      { id: LAYER.country, style: { size: z < 4 ? 11.5 : 13, weight: 600, colour: c.countryName }, from: 2, until: 7, space: 6 },
      { id: LAYER.city, style: city, space: 6 },
      { id: LAYER.seaName, style: { size: z < 4 ? 11.5 : 13, weight: 500, italic: true, colour: c.waterName }, until: 8 },
    ];
  }
  if (level === 1) {
    return [
      { id: LAYER.city, style: { size: 16, weight: 700, colour: c.cityName }, space: 8 },
      { id: LAYER.town, rank: 0, style: { size: 13, weight: 600, colour: c.cityName }, space: 8 },
      { id: LAYER.waterName, style: { size: 12, weight: 500, italic: true, colour: c.waterName } },
      { id: LAYER.town, rank: 1, style: { size: 12, weight: 500, colour: c.districtName }, from: 9, space: 10 },
    ];
  }
  if (level === 2) {
    return [
      { id: LAYER.city, style: { size: 17, weight: 700, colour: c.cityName }, space: 10 },
      { id: LAYER.town, rank: 0, style: { size: 14, weight: 600, colour: c.cityName }, space: 10 },
      { id: LAYER.town, rank: 1, style: { size: 12.5, weight: 600, colour: c.districtName }, space: 10 },
      // Rank 0 are the large districts everybody knows (Kreuzberg, Brooklyn); the quarters inside them get the room that is left.
      { id: LAYER.district, rank: 0, style: { size: 12.5, weight: 600, colour: c.districtName }, from: 12, space: 12 },
      { id: LAYER.waterName, style: { size: 12, weight: 500, italic: true, colour: c.waterName } },
      { id: LAYER.district, rank: 1, style: { size: 12, weight: 500, colour: c.districtName }, from: 12, space: 14 },
      { id: LAYER.town, rank: 2, style: { size: 12, weight: 500, colour: c.districtName }, from: 12, space: 10 },
      { id: LAYER.parkName, style: { size: 11.5, weight: 500, colour: c.parkName }, from: 12, space: 8 },
    ];
  }
  return [
    { id: LAYER.city, style: { size: 18, weight: 700, colour: c.cityName }, until: 13, space: 10 },
    { id: LAYER.town, style: { size: 14, weight: 600, colour: c.districtName }, until: 15, space: 10 },
    { id: LAYER.district, style: { size: z < 15 ? 13 : 14.5, weight: 600, colour: c.districtName }, until: 16, space: z < 15 ? 22 : 10 },
    { id: LAYER.waterName, style: { size: 12.5, weight: 500, italic: true, colour: c.waterName } },
    { id: LAYER.neighbourhood, style: { size: z < 16 ? 12 : 13, weight: 600, colour: c.districtName }, from: 14, until: 17, space: z < 16 ? 16 : 8 },
    { id: LAYER.parkName, style: { size: z < 16 ? 11.5 : 12.5, weight: 500, colour: c.parkName }, space: 6, later: z < 15 ? 1 : 0 },
  ];
}

/** Which streets carry their name at a zoom, the most important first. */
function lineStyles(level: number, z: number): Array<{ id: number; style: NameStyle }> {
  const c = OFFLINE_MAP_COLOURS;
  const water = { id: LAYER.waterway, style: { size: z < 15 ? 12 : 13, weight: 500, italic: true, colour: c.waterName } };
  if (level !== 3) return level === 2 && z >= 11 ? [water] : [];
  const street = (id: number, from: number, size: number) => (z >= from ? [{ id, style: { size: z >= 17 ? size + 1 : size, weight: 500, colour: c.streetName } }] : []);
  return [water, ...street(LAYER.motorway, 13, 11.5), ...street(LAYER.main, 13, 11.5), ...street(LAYER.street, 14, 11), ...street(LAYER.minor, 15, 10.5), ...street(LAYER.pedestrian, 16, 10.5)];
}

/**
 * Work out which names of a patch are written at a zoom, and where. A city has
 * thousands of them, so this stops after every few and is carried on when the
 * page has had its turn. `hidden` are the boxes in which a finer level takes over.
 */
function* placeNames(patch: OfflinePatch, z: number, own: Box | null, hidden: ReadonlyArray<Box>, names: NamePlan['names'], room: Room): Generator<void> {
  const perUnit = (TILE * 2 ** z) / 2 ** patch.unitBits;
  const worldPixels = TILE * 2 ** z;
  const xy = patch.xy;
  const lastOf = new Map<string, number[]>();

  const within = (box: Box, px: number, py: number): boolean => px > box[0] * worldPixels && px < box[2] * worldPixels && py > box[1] * worldPixels && py < box[3] * worldPixels;
  // A name is left out where a finer level writes its own, and where this level itself has all but faded away.
  const covered = (px: number, py: number): boolean => (own !== null && !within(own, px, py)) || hidden.some((box) => within(box, px, py));

  const write = (name: PlacedName, halfWide: number, halfTall: number): void => {
    // A name is drawn on every tile it reaches into; each tile cuts off what is not its own.
    const reachX = Math.abs(Math.cos(name.angle)) * halfWide + Math.abs(Math.sin(name.angle)) * halfTall + 3;
    const reachY = Math.abs(Math.sin(name.angle)) * halfWide + Math.abs(Math.cos(name.angle)) * halfTall + 3;
    for (let ty = Math.floor((name.y - reachY) / TILE); ty <= Math.floor((name.y + reachY) / TILE); ty++) {
      for (let tx = Math.floor((name.x - reachX) / TILE); tx <= Math.floor((name.x + reachX) / TILE); tx++) {
        const key = tileKey(tx, ty);
        const list = names.get(key);
        if (list) list.push(name);
        else names.set(key, [name]);
      }
    }
  };

  for (const { id, style, rank, from = 0, until = MAX_ZOOM, space = 4, later = 0 } of pointStyles(patch.level, z)) {
    const layer = patch.layers.get(id);
    if (!layer || z < from || z > until) continue;
    // The most important first; the file keeps them in the order of their places.
    const order = Array.from({ length: layer.count }, (_, i) => i).sort((a, b) => layer.rank[a] - layer.rank[b] || layer.zoom[a] - layer.zoom[b]);
    let since = 0;
    for (const i of order) {
      if (layer.zoom[i] > z - later || !layer.name[i] || (rank !== undefined && layer.rank[i] !== rank)) continue;
      const p = layer.start[layer.first[i]];
      let px = (patch.x0 + xy[p * 2]) * perUnit;
      const py = (patch.y0 + xy[p * 2 + 1]) * perUnit;
      if (covered(px, py)) continue;
      if (++since % 12 === 0) yield;
      const text = patch.names[layer.name[i] - 1];
      const halfWide = widthOf(text, style) / 2;
      const halfTall = style.size * 0.62;
      if (patch.level === 0 && (px < halfWide + 2 || px > worldPixels - halfWide - 2)) {
        // The map starts again at its edge, and a name running over it would be cut in two. A sea has no exact spot and moves in; any other name is left out.
        if (id !== LAYER.seaName) continue;
        px = Math.min(Math.max(px, halfWide + 2), worldPixels - halfWide - 2);
      }
      const box = [px - halfWide - space, py - halfTall - space / 2, px + halfWide + space, py + halfTall + space / 2];
      if (!room.free(box)) continue;
      room.take(box);
      write({ text, x: px, y: py, angle: 0, style }, halfWide, halfTall);
    }
  }

  for (const { id, style } of lineStyles(patch.level, z)) {
    const layer = patch.layers.get(id);
    if (!layer) continue;
    // The same name is not repeated closer than this along a street, or on a street next to it.
    const apart = id === LAYER.waterway ? 520 : 380;
    const lengthOf = (i: number): number => {
      let length = 0;
      for (let p = layer.start[layer.first[i]] + 1; p < layer.start[layer.first[i] + 1]; p++) length += Math.hypot(xy[p * 2] - xy[p * 2 - 2], xy[p * 2 + 1] - xy[p * 2 - 1]);
      return length * perUnit;
    };
    // Streets take their turn as they come. Of the waters, the long ones go first: the river before the lock on a side arm.
    const order = Array.from({ length: layer.count }, (_, i) => i);
    if (id === LAYER.waterway) {
      const lengths = order.map(lengthOf);
      order.sort((a, b) => lengths[b] - lengths[a]);
    }
    let since = 0;
    for (const i of order) {
      if (!layer.name[i]) continue;
      const from = layer.start[layer.first[i]];
      const to = layer.start[layer.first[i] + 1];
      const length = lengthOf(i);
      // No name is narrower than this: a street shorter still is not worth measuring its name for.
      if (length < style.size * 2.5) continue;
      if (++since % 12 === 0) yield;
      const text = patch.names[layer.name[i] - 1];
      const wide = widthOf(text, style);
      if (length < wide * 1.2 + 12) continue;
      const times = Math.max(1, Math.floor(length / apart));
      for (let n = 0; n < times; n++) {
        // Try the middle of this stretch first, then a little to either side.
        for (const shift of [0, -0.6, 0.6]) {
          const middle = (length * (n + 0.5)) / times + shift * wide;
          if (middle - wide / 2 < 2 || middle + wide / 2 > length - 2) continue;
          const spot = straightSpot(xy, from, to, perUnit, middle - wide / 2, middle + wide / 2, style.size * 0.35);
          if (!spot) continue;
          const px = patch.x0 * perUnit + (spot[0] + spot[2]) / 2;
          const py = patch.y0 * perUnit + (spot[1] + spot[3]) / 2;
          if (covered(px, py)) continue;
          let angle = Math.atan2(spot[3] - spot[1], spot[2] - spot[0]);
          if (angle > Math.PI / 2) angle -= Math.PI;
          else if (angle <= -Math.PI / 2) angle += Math.PI;
          const before = lastOf.get(text);
          if (before && before.some((_, k) => k % 2 === 0 && Math.hypot(before[k] - px, before[k + 1] - py) < apart * 0.8)) continue;
          // A turned name takes up a row of small squares along its length.
          const boxes: number[] = [];
          const half = style.size * 0.6;
          const steps = Math.max(1, Math.ceil(wide / style.size));
          for (let s = 0; s <= steps; s++) {
            const bx = px + Math.cos(angle) * wide * (s / steps - 0.5);
            const by = py + Math.sin(angle) * wide * (s / steps - 0.5);
            boxes.push(bx - half, by - half, bx + half, by + half);
          }
          if (!room.free(boxes)) continue;
          room.take(boxes);
          if (before) before.push(px, py);
          else lastOf.set(text, [px, py]);
          write({ text, x: px, y: py, angle, style }, wide / 2, style.size * 0.62);
          break;
        }
      }
    }
  }
}

/** The patches that came in the same file as this one. */
const siblings = new WeakMap<OfflinePatch, OfflinePatch[]>();

/** First finish another plan, then do this work. */
function* after(first: NamePlan, work: Iterator<void>): Generator<void> {
  while (first.work) {
    if (first.work.next().done) first.work = null;
    else yield;
  }
  while (!work.next().done) yield;
}

/** The names of a patch at a zoom. They may still be in the making: see `work`. */
function namePlan(patch: OfflinePatch, z: number): NamePlan {
  let byZoom = plansOf.get(patch);
  if (!byZoom) plansOf.set(patch, (byZoom = new Map()));
  let plan = byZoom.get(z);
  if (!plan) {
    const names: NamePlan['names'] = new Map();
    const finerShown = patch.level < 3 && z >= LEVEL_FROM[patch.level + 1];
    // Around a city the finer level places its names first, and this one fits its own around them.
    const finer = finerShown ? siblings.get(patch)?.find((other) => other.level === patch.level + 1) : undefined;
    const finerPlan = finer && namePlan(finer, z);
    const room = finerPlan?.room ?? new Room();
    // The box of a city's level is one of NAME_BOXES: the one around the middle of the patch.
    const units = 2 ** patch.unitBits;
    const middle: [number, number] = [(patch.x0 + patch.width / 2) / units, (patch.y0 + patch.height / 2) / units];
    const own = patch.level === 0 ? null : (NAME_BOXES[patch.level - 1].find((box) => middle[0] > box[0] && middle[0] < box[2] && middle[1] > box[1] && middle[1] < box[3]) ?? null);
    const work = placeNames(patch, z, own, finerShown ? NAME_BOXES[patch.level] : [], names, room);
    byZoom.set(z, (plan = { names, room, work: finerPlan ? after(finerPlan, work) : work }));
  }
  return plan;
}

/**
 * The two ends of the stretch of a line between two distances along it, in
 * screen pixels from the corner of the patch, if the line is straight enough
 * there to write a name along it. Null where it bends too much.
 */
function straightSpot(xy: Int32Array, from: number, to: number, perUnit: number, start: number, end: number, bend: number): [number, number, number, number] | null {
  let walked = 0;
  let ax = 0;
  let ay = 0;
  let bx = 0;
  let by = 0;
  let first = -1;
  let last = -1;
  for (let p = from + 1; p < to; p++) {
    const x0 = xy[p * 2 - 2] * perUnit;
    const y0 = xy[p * 2 - 1] * perUnit;
    const x1 = xy[p * 2] * perUnit;
    const y1 = xy[p * 2 + 1] * perUnit;
    const step = Math.hypot(x1 - x0, y1 - y0);
    if (first < 0 && walked + step >= start) {
      const t = step ? (start - walked) / step : 0;
      ax = x0 + (x1 - x0) * t;
      ay = y0 + (y1 - y0) * t;
      first = p;
    }
    if (first >= 0 && walked + step >= end) {
      const t = step ? (end - walked) / step : 0;
      bx = x0 + (x1 - x0) * t;
      by = y0 + (y1 - y0) * t;
      last = p;
      break;
    }
    walked += step;
  }
  if (first < 0 || last < 0) return null;
  const length = Math.hypot(bx - ax, by - ay);
  if (!length) return null;
  // Every corner in between has to stay close to the straight line from end to end.
  for (let p = first; p < last; p++) {
    const off = Math.abs((xy[p * 2] * perUnit - ax) * (by - ay) - (xy[p * 2 + 1] * perUnit - ay) * (bx - ax)) / length;
    if (off > bend) return null;
  }
  return [ax, ay, bx, by];
}

function drawNames(ctx: CanvasRenderingContext2D, names: NamePlan['names'], x: number, y: number, ratio: number): void {
  const here = names.get(tileKey(x, y));
  if (!here) return;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = OFFLINE_MAP_COLOURS.nameOutline;
  for (const name of here) {
    ctx.setTransform(ratio, 0, 0, ratio, (name.x - x * TILE) * ratio, (name.y - y * TILE) * ratio);
    if (name.angle) ctx.rotate(name.angle);
    ctx.font = fontOf(name.style);
    ctx.lineWidth = name.style.size >= 13 ? 3.5 : 3;
    ctx.strokeText(name.text, 0, 0);
    ctx.fillStyle = name.style.colour;
    ctx.fillText(name.text, 0, 0);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---- One tile -----------------------------------------------------------------

/** What one tile is made of. */
interface Recipe {
  /** The patches to draw, the coarsest first, and whether each fades out across this tile. */
  shapes: Array<{ patch: OfflinePatch; fading: boolean }>;
  /** The names to write on top. */
  names: NamePlan[];
}

/** Which patches a tile shows. Only what has been loaded can be in it. */
function recipeFor(z: number, x: number, y: number): Recipe {
  const shapes: Recipe['shapes'] = [];
  const names: NamePlan[] = [];
  let showWorld = true;
  OFFLINE_CITIES.forEach((city, c) => {
    const file = dataFiles.get(city.id);
    if (file?.state !== 'ready') return;
    let showCoarser = true;
    // From the finest level to the coarsest: one that covers the tile completely hides everything coarser.
    for (let level = 3; level >= 1; level--) {
      if (z < LEVEL_FROM[level] || !tileTouches(CITY_BOXES[c][level - 1], z, x, y)) continue;
      const patch = file.patches.find((candidate) => candidate.level === level);
      if (!patch) continue;
      names.push(namePlan(patch, z));
      if (!showCoarser) continue;
      const solid = tileWithin(SOLID_BOXES[c][level - 1], z, x, y);
      shapes.push({ patch, fading: !solid });
      if (solid) showCoarser = showWorld = false;
    }
  });
  const world = dataFiles.get(OFFLINE_WORLD.id);
  for (const patch of world?.state === 'ready' ? world.patches : []) {
    names.push(namePlan(patch, z));
    if (showWorld) shapes.push({ patch, fading: false });
  }
  shapes.sort((a, b) => a.patch.level - b.patch.level);
  return { shapes, names };
}

function drawTile(canvas: HTMLCanvasElement, z: number, x: number, y: number, ratio: number, recipe: Recipe): void {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  const size = canvas.width;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = OFFLINE_MAP_COLOURS.water;
  ctx.fillRect(0, 0, size, size);
  for (const { patch, fading } of recipe.shapes) {
    if (fading) drawPatchFading(ctx, patch, z, x, y, size, ratio);
    else drawPatch(ctx, patch, z, x, y, size, ratio);
  }
  // Names go on top of everything.
  for (const plan of recipe.names) drawNames(ctx, plan.names, x, y, ratio);
}

// ---- Drawing in portions ------------------------------------------------------

/** One tile on a map, from the moment the map asks for it until the map lets go of it. */
interface Job {
  canvas: HTMLCanvasElement;
  z: number;
  x: number;
  y: number;
  ratio: number;
  files: DataFile[];
  recipe: Recipe | null;
  layer: OfflineLayerClass;
  /** Tells the map that the tile is there. Null once the map has been told. */
  done: L.DoneCallback | null;
  /** Whether the tile is in the queue to be drawn. */
  queued: boolean;
  /** The files its recipe was made without, because they had not arrived. When one of them does, the tile is made again from the start. */
  owed: DataFile[];
}

/** Every tile that is on a map now, by its canvas. */
const tiles = new Map<HTMLElement, Job>();
/** The tiles to be drawn. */
const waiting: Job[] = [];
let pumping = false;

const channel = typeof MessageChannel === 'undefined' ? null : new MessageChannel();
if (channel) channel.port1.onmessage = () => pump();
function pumpSoon(): void {
  if (pumping) return;
  pumping = true;
  if (channel) channel.port2.postMessage(0);
  else setTimeout(pump, 0);
}

/** Take a tile out of the queue. */
function unqueue(job: Job): void {
  const at = job.queued ? waiting.indexOf(job) : -1;
  if (at >= 0) waiting.splice(at, 1);
  job.queued = false;
}

/** A file has arrived, or has turned out not to be there for now. */
function arrived(file: DataFile): void {
  if (file.state === 'ready') {
    // Every tile that was made without this file is made again, now from all there is. That goes for a tile whose turn
    // is still on as well: working out its names can take several turns, and a recipe from before the file arrived
    // would leave it without the file's streets for good.
    for (const job of tiles.values()) {
      if (!job.owed.includes(file)) continue;
      job.recipe = null;
      if (job.queued) continue;
      job.queued = true;
      waiting.push(job);
    }
  }
  pumpSoon();
}

/**
 * Draw the next waiting tile, then let the page do something else and carry on
 * after. One tile a turn and no more: the canvas does most of its work when the
 * script has finished, where no clock in here can see it, so a turn that
 * handed it several tiles kept the page busy for the sum of them.
 */
function pump(): void {
  pumping = false;
  const until = performance.now() + PORTION_MS;
  // The tiles of the zoom now on screen come first; what a flight passed through on the way can wait.
  let next = -1;
  for (let i = 0; i < waiting.length; i++) {
    const job = waiting[i];
    if (job.files.some(awaited)) continue;
    if (next < 0) next = i;
    if (job.z === job.layer.currentZoom()) {
      next = i;
      break;
    }
  }
  // The rest wait for their data; `arrived` starts this again when it is there, or when they have waited long enough.
  if (next < 0) return;
  const job = waiting[next];
  try {
    if (!job.recipe) {
      // What the recipe lacks is noted at the moment it is made, not when the tile is drawn: a file can arrive in between.
      job.owed = job.files.filter((file) => file.state !== 'ready');
      job.recipe = recipeFor(job.z, job.x, job.y);
    }
    // The names of this zoom are worked out once, the first time a tile needs them, a few at a time.
    for (const plan of job.recipe.names) {
      while (plan.work) {
        if (plan.work.next().done) plan.work = null;
        else if (performance.now() >= until) return pumpSoon();
      }
    }
    unqueue(job);
    // A tile with nothing at all to show yet is left as it is, with the level before it or the plain background showing, until a file arrives.
    if (job.recipe.shapes.length || !job.owed.length) {
      drawTile(job.canvas, job.z, job.x, job.y, job.ratio, job.recipe);
      job.done?.(undefined, job.canvas);
      job.done = null;
    }
  } catch (err) {
    // One tile that cannot be drawn must not hold up the others.
    unqueue(job);
    job.done?.(err instanceof Error ? err : new Error(String(err)), job.canvas);
    job.done = null;
  }
  if (waiting.length) pumpSoon();
}

class OfflineLayerClass extends L.GridLayer {
  private narrow = false;

  override createTile(coords: L.Coords, done: L.DoneCallback): HTMLCanvasElement {
    const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round(TILE * ratio);
    const job: Job = { canvas, z: coords.z, x: coords.x, y: coords.y, ratio: canvas.width / TILE, files: filesFor(coords.z, coords.x, coords.y), recipe: null, layer: this, done, queued: true, owed: [] };
    tiles.set(canvas, job);
    waiting.push(job);
    pumpSoon();
    return canvas;
  }

  /** The zoom whose tiles are on screen now. */
  currentZoom(): number {
    return this._tileZoom ?? -1;
  }

  override getAttribution(): string {
    return offlineAttribution(this.narrow);
  }

  override onAdd(map: L.Map): this {
    const box = map.getContainer();
    fontFamily = getComputedStyle(box).fontFamily || fontFamily;
    this.narrow = map.getSize().x < 560;
    this.on('tileunload', this.forget, this);
    map.on('zoomend', this.showBackground, this);
    map.on('resize', this.fitCredit, this);
    this.showBackground();
    return super.onAdd(map);
  }

  override onRemove(map: L.Map): this {
    this.off('tileunload', this.forget, this);
    map.off('zoomend', this.showBackground, this);
    map.off('resize', this.fitCredit, this);
    map.getContainer().style.background = '';
    for (const job of [...tiles.values()]) if (job.layer === this) this.letGo(job);
    return super.onRemove(map);
  }

  /** A tile that has left the map is not drawn any more: not when its turn comes, and not when a file it lacked arrives. */
  private forget(event: L.TileEvent): void {
    const job = tiles.get(event.tile);
    if (job) this.letGo(job);
  }

  private letGo(job: Job): void {
    unqueue(job);
    tiles.delete(job.canvas);
  }

  /** Behind tiles that are still to come: the colour most of the view will have. From far away that is the sea. */
  private showBackground(): void {
    this._map.getContainer().style.background = this._map.getZoom() < 6 ? OFFLINE_MAP_COLOURS.water : OFFLINE_MAP_COLOURS.land;
  }

  /** Swap the long credit line for the short one, or back, when the map changes size. */
  private fitCredit(): void {
    const narrow = this._map.getSize().x < 560;
    if (narrow === this.narrow) return;
    this._map.attributionControl?.removeAttribution(this.getAttribution());
    this.narrow = narrow;
    this._map.attributionControl?.addAttribution(this.getAttribution());
  }
}

/** A map layer that draws the offline map. Use it in place of a tile layer. */
export function offlineLayer(): L.GridLayer {
  return new OfflineLayerClass({ maxZoom: MAX_ZOOM, keepBuffer: 1 });
}
