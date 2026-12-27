/*
 * Reads the files of the offline map (src/lib/offline-map-data/*.bin, written
 * by scripts/build-offline-map.py) into arrays that are quick to draw from.
 *
 * A file holds one or more patches: rectangles of the map at one level of
 * detail. A patch has layers, and a layer has polygons, lines or named points
 * of one kind. All coordinates are whole numbers counted from the top-left
 * corner of the patch, in units of 1 / 2^unitBits of the width of the world.
 *
 * Nothing here touches the page, so the tests can read the files too.
 */

/** The kinds of layer, by their number in the files. The same numbers are in scripts/build-offline-map.py. */
export const LAYER = {
  land: 1,
  water: 2,
  green: 3,
  tint: 4,
  plaza: 5,
  pier: 6,
  motorway: 10,
  ramp: 11,
  main: 12,
  street: 13,
  minor: 14,
  pedestrian: 15,
  rail: 16,
  border: 17,
  disputed: 18,
  waterway: 19,
  country: 50,
  city: 51,
  town: 52,
  district: 53,
  neighbourhood: 54,
  parkName: 55,
  waterName: 56,
  seaName: 57,
} as const;

/** Added to a road's number when it runs underground. */
export const TUNNEL = 32;

export const OFFLINE_FORMAT_VERSION = 1;

export interface OfflineLayer {
  id: number;
  kind: 'polygon' | 'line' | 'point';
  /** How many polygons, lines or points. */
  count: number;
  /** Feature i is made of the parts first[i] to first[i + 1] - 1: the rings of a polygon, or the one run of a line or point. */
  first: Uint32Array;
  /** Part p is the points start[p] to start[p + 1] - 1 of the patch's `xy`. */
  start: Uint32Array;
  /** West, north, east and south edge of every feature. */
  box: Int32Array;
  /** For lines and points: which of the patch's names the feature carries, counted from 1; 0 for none. */
  name: Uint32Array;
  /** For points: the zoom from which the name is worth showing, and how early it comes when names compete (0 is first). */
  zoom: Uint8Array;
  rank: Uint8Array;
  /** A grid over the patch: the features that reach into cell c are cellItems[cellStart[c]] to cellItems[cellStart[c + 1] - 1]. */
  grid: number;
  cellStart: Uint32Array;
  cellItems: Uint32Array;
}

export interface OfflinePatch {
  /** 0 the whole Earth, 1 the region around a city, 2 the wider area of the city, 3 its streets. */
  level: number;
  unitBits: number;
  /** The top-left corner and the size, in units. */
  x0: number;
  y0: number;
  width: number;
  height: number;
  names: string[];
  /** Every coordinate of the patch, x and y in turn. */
  xy: Int32Array;
  layers: Map<number, OfflineLayer>;
}

const kindOf = (id: number): OfflineLayer['kind'] => (id < 10 ? 'polygon' : id < 50 ? 'line' : 'point');

/** Sort the features of a layer into a grid, so that drawing one tile only looks at what is near it. */
function index(layer: OfflineLayer, width: number, height: number): void {
  const grid = Math.max(1, Math.min(48, Math.ceil(Math.sqrt(layer.count / 3))));
  const cellW = width / grid;
  const cellH = height / grid;
  const cellOf = (value: number, size: number) => Math.max(0, Math.min(grid - 1, Math.floor(value / size)));
  const cellStart = new Uint32Array(grid * grid + 1);
  // Two passes: count what goes into each cell, then put it there.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < layer.count; i++) {
      const c0 = cellOf(layer.box[i * 4], cellW);
      const r0 = cellOf(layer.box[i * 4 + 1], cellH);
      const c1 = cellOf(layer.box[i * 4 + 2], cellW);
      const r1 = cellOf(layer.box[i * 4 + 3], cellH);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (pass === 0) cellStart[r * grid + c + 1]++;
          else layer.cellItems[cellStart[r * grid + c]++] = i;
        }
      }
    }
    if (pass === 0) {
      for (let c = 0; c < grid * grid; c++) cellStart[c + 1] += cellStart[c];
      layer.cellItems = new Uint32Array(cellStart[grid * grid]);
    } else {
      // Filling moved every start to the end of its cell; shift them back by one cell.
      for (let c = grid * grid; c > 0; c--) cellStart[c] = cellStart[c - 1];
      cellStart[0] = 0;
    }
  }
  layer.grid = grid;
  layer.cellStart = cellStart;
}

/** Read one unpacked file. Throws if it is not a file of the offline map, or one written for another version of this code. */
export function readOfflineFile(bytes: Uint8Array): OfflinePatch[] {
  const steps = readOfflineFileInSteps(bytes);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * The same, stopping after every layer: the file of a city takes a moment to
 * read, and a page that has other things to do can spread that out.
 */
export function* readOfflineFileInSteps(bytes: Uint8Array): Generator<void, OfflinePatch[]> {
  let at = 0;
  const number = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
      shift += 7;
    }
  };
  const signed = (): number => {
    const value = number();
    return value % 2 ? -(value + 1) / 2 : value / 2;
  };

  if (bytes.length < 6 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'OTSM') throw new Error('Not a file of the offline map');
  if (bytes[4] !== OFFLINE_FORMAT_VERSION) throw new Error(`The offline map file is version ${bytes[4]}, this code reads version ${OFFLINE_FORMAT_VERSION}`);
  at = 5;

  const utf8 = new TextDecoder();
  const patches: OfflinePatch[] = [];
  for (let patchesLeft = number(); patchesLeft > 0; patchesLeft--) {
    const level = bytes[at++];
    const unitBits = number();
    const x0 = number();
    const y0 = number();
    const width = number();
    const height = number();
    const names: string[] = [];
    for (let namesLeft = number(); namesLeft > 0; namesLeft--) {
      const length = number();
      names.push(utf8.decode(bytes.subarray(at, at + length)));
      at += length;
    }
    // Every coordinate takes at least one byte in the file, so this is always room enough.
    const xy = new Int32Array(bytes.length - at);
    let points = 0;
    const layers = new Map<number, OfflineLayer>();

    for (let layersLeft = number(); layersLeft > 0; layersLeft--) {
      const id = bytes[at++];
      const kind = kindOf(id);
      const count = number();
      const first = new Uint32Array(count + 1);
      const starts: number[] = [];
      const box = new Int32Array(count * 4);
      const name = new Uint32Array(kind === 'polygon' ? 0 : count);
      const zoom = new Uint8Array(kind === 'point' ? count : 0);
      const rank = new Uint8Array(kind === 'point' ? count : 0);
      let x = 0;
      let y = 0;
      for (let i = 0; i < count; i++) {
        first[i] = starts.length;
        let west = Infinity;
        let north = Infinity;
        let east = -Infinity;
        let south = -Infinity;
        if (kind !== 'polygon') name[i] = number();
        if (kind === 'point') {
          zoom[i] = bytes[at++];
          rank[i] = bytes[at++];
        }
        const parts = kind === 'polygon' ? number() : 1;
        for (let part = 0; part < parts; part++) {
          starts.push(points);
          for (let pointsLeft = kind === 'point' ? 1 : number(); pointsLeft > 0; pointsLeft--) {
            x += signed();
            y += signed();
            xy[points * 2] = x;
            xy[points * 2 + 1] = y;
            points++;
            if (x < west) west = x;
            if (x > east) east = x;
            if (y < north) north = y;
            if (y > south) south = y;
          }
        }
        box[i * 4] = west;
        box[i * 4 + 1] = north;
        box[i * 4 + 2] = east;
        box[i * 4 + 3] = south;
      }
      first[count] = starts.length;
      starts.push(points);
      const layer: OfflineLayer = { id, kind, count, first, start: Uint32Array.from(starts), box, name, zoom, rank, grid: 1, cellStart: new Uint32Array(2), cellItems: new Uint32Array(0) };
      index(layer, width, height);
      layers.set(id, layer);
      yield;
    }
    patches.push({ level, unitBits, x0, y0, width, height, names, xy: xy.slice(0, points * 2), layers });
  }
  return patches;
}

/**
 * Unpack gzip data in plain JavaScript. Browsers do this themselves
 * (DecompressionStream) and much faster; this is for the few that cannot, and
 * it is what lets the tests check that the two agree.
 */
export function gunzip(data: Uint8Array): Uint8Array {
  if (data[0] !== 0x1f || data[1] !== 0x8b || data[2] !== 8) throw new Error('Not gzip data');
  const flags = data[3];
  let at = 10;
  if (flags & 4) at += 2 + data[at] + data[at + 1] * 256;
  for (const named of [8, 16]) {
    if (flags & named) while (data[at++] !== 0);
  }
  if (flags & 2) at += 2;
  // The last four bytes say how long the unpacked data is.
  const end = data.length;
  const out = new Uint8Array((data[end - 4] | (data[end - 3] << 8) | (data[end - 2] << 16) | (data[end - 1] << 24)) >>> 0);
  let written = 0;

  let hold = 0;
  let held = 0;
  const bits = (count: number): number => {
    while (held < count) {
      hold |= data[at++] << held;
      held += 8;
    }
    const value = hold & ((1 << count) - 1);
    hold >>>= count;
    held -= count;
    return value;
  };

  /** A table for reading one code of a Huffman alphabet, from the bit length of every symbol. */
  const table = (lengths: Uint8Array | number[]): { counts: Uint16Array; symbols: Uint16Array } => {
    const counts = new Uint16Array(16);
    for (const length of lengths) counts[length]++;
    counts[0] = 0;
    const offsets = new Uint16Array(16);
    for (let i = 1; i < 16; i++) offsets[i] = offsets[i - 1] + counts[i - 1];
    const symbols = new Uint16Array(lengths.length);
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      if (lengths[symbol]) symbols[offsets[lengths[symbol]]++] = symbol;
    }
    return { counts, symbols };
  };
  const symbol = (t: { counts: Uint16Array; symbols: Uint16Array }): number => {
    let code = 0;
    let firstCode = 0;
    let firstIndex = 0;
    for (let length = 1; length < 16; length++) {
      code |= bits(1);
      const count = t.counts[length];
      if (code - count < firstCode) return t.symbols[firstIndex + (code - firstCode)];
      firstIndex += count;
      firstCode = (firstCode + count) << 1;
      code <<= 1;
    }
    throw new Error('Damaged gzip data');
  };

  const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  for (let last = 0; !last; ) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      hold = held = 0;
      const length = data[at] | (data[at + 1] << 8);
      at += 4;
      out.set(data.subarray(at, at + length), written);
      written += length;
      at += length;
      continue;
    }
    let literals: ReturnType<typeof table>;
    let distances: ReturnType<typeof table>;
    if (type === 1) {
      const fixed = new Uint8Array(288);
      fixed.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280);
      literals = table(fixed);
      distances = table(new Uint8Array(30).fill(5));
    } else if (type === 2) {
      const literalCount = bits(5) + 257;
      const distanceCount = bits(5) + 1;
      const codeCount = bits(4) + 4;
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < codeCount; i++) codeLengths[ORDER[i]] = bits(3);
      const codes = table(codeLengths);
      const lengths = new Uint8Array(literalCount + distanceCount);
      for (let i = 0; i < lengths.length; ) {
        const code = symbol(codes);
        if (code < 16) lengths[i++] = code;
        else {
          const repeated = code === 16 ? lengths[i - 1] : 0;
          for (let times = code === 16 ? 3 + bits(2) : code === 17 ? 3 + bits(3) : 11 + bits(7); times > 0; times--) lengths[i++] = repeated;
        }
      }
      literals = table(lengths.subarray(0, literalCount));
      distances = table(lengths.subarray(literalCount));
    } else {
      throw new Error('Damaged gzip data');
    }
    for (;;) {
      const code = symbol(literals);
      if (code < 256) out[written++] = code;
      else if (code === 256) break;
      else {
        const length = LENGTH_BASE[code - 257] + bits(LENGTH_EXTRA[code - 257]);
        const distanceCode = symbol(distances);
        const from = written - (DISTANCE_BASE[distanceCode] + bits(DISTANCE_EXTRA[distanceCode]));
        for (let i = 0; i < length; i++) out[written++] = out[from + i];
      }
    }
  }
  return out;
}
