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

/** The grid of a layer may list this many entries for every feature the layer has. The real files need a tenth of it. */
const INDEX_ROOM = 16;

/** Sort the features of a layer into a grid, so that drawing one tile only looks at what is near it. */
function index(layer: OfflineLayer, width: number, height: number): void {
  let grid = Math.max(1, Math.min(48, Math.ceil(Math.sqrt(layer.count / 3))));
  let cellW = width / grid;
  let cellH = height / grid;
  const cellOf = (value: number, size: number) => Math.max(0, Math.min(grid - 1, Math.floor(value / size)));
  // A feature is listed in every cell it reaches into. Where most of them reach across the whole patch, a fine grid
  // would list each of them thousands of times over: such a layer gets a coarser grid, until its lists stay small.
  for (; grid > 1; grid = Math.ceil(grid / 2), cellW = width / grid, cellH = height / grid) {
    let listed = 0;
    for (let i = 0; i < layer.count && listed <= INDEX_ROOM * layer.count; i++) {
      listed += (cellOf(layer.box[i * 4 + 2], cellW) - cellOf(layer.box[i * 4], cellW) + 1) * (cellOf(layer.box[i * 4 + 3], cellH) - cellOf(layer.box[i * 4 + 1], cellH) + 1);
    }
    if (listed <= INDEX_ROOM * layer.count) break;
  }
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

/**
 * Read one unpacked file. Throws if it is not a file of the offline map, one written for another version of this
 * code, or a damaged one: cut short, or saying something no map can be.
 */
export function readOfflineFile(bytes: Uint8Array): OfflinePatch[] {
  const steps = readOfflineFileInSteps(bytes);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The finest units a file may count in. With these every point of a patch, and a good way around it, fits a whole number of 32 bits. */
const MOST_UNIT_BITS = 29;

/**
 * The same, stopping after every layer: the file of a city takes a moment to
 * read, and a page that has other things to do can spread that out.
 *
 * Nothing in a file is taken on trust. A file that arrived cut short or
 * altered has to end in an error here, and soon: reading on past its end, or
 * making room for as many things as a damaged number asks for, would keep the
 * page busy for ever.
 */
export function* readOfflineFileInSteps(bytes: Uint8Array): Generator<void, OfflinePatch[]> {
  let at = 0;
  const damaged = (what: string): never => {
    throw new Error(`The offline map file is damaged: ${what}`);
  };
  const byte = (): number => {
    if (at >= bytes.length) damaged('it ends too early');
    return bytes[at++];
  };
  const number = (): number => {
    let value = 0;
    // Five bytes hold more than any number in these files; one that goes on after that is not a number.
    for (let shift = 0; shift < 35; shift += 7) {
      const next = byte();
      value += (next & 0x7f) * 2 ** shift;
      if (next < 0x80) return value;
    }
    return damaged('a number in it has no end');
  };
  const signed = (): number => {
    const value = number();
    return value % 2 ? -(value + 1) / 2 : value / 2;
  };
  /** How many of something follow. Each of them takes at least `least` bytes, so the rest of the file says how many there can be. */
  const many = (least: number): number => {
    const count = number();
    if (count * least > bytes.length - at) damaged('it lists more than it holds');
    return count;
  };

  if (bytes.length < 6 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'OTSM') throw new Error('Not a file of the offline map');
  if (bytes[4] !== OFFLINE_FORMAT_VERSION) throw new Error(`The offline map file is version ${bytes[4]}, this code reads version ${OFFLINE_FORMAT_VERSION}`);
  at = 5;

  const utf8 = new TextDecoder();
  const patches: OfflinePatch[] = [];
  // Every coordinate takes at least one byte in the file, so this is always room enough. It is made once and used
  // for one patch after the other: making it afresh for each would, in a file that lists thousands of patches, add
  // up to many times the memory there is.
  const room = new Int32Array(bytes.length - at);
  // A patch is at least its level, its units, its corner and size, and how many names and layers it has: eight bytes.
  for (let patchesLeft = many(8); patchesLeft > 0; patchesLeft--) {
    const level = byte();
    const unitBits = number();
    const x0 = number();
    const y0 = number();
    const width = number();
    const height = number();
    if (level > 3) damaged(`it has a level ${level}`);
    if (unitBits < 1 || unitBits > MOST_UNIT_BITS) damaged(`it counts in units of 1 / 2^${unitBits}`);
    if (width < 1 || height < 1 || x0 + width > 2 ** unitBits || y0 + height > 2 ** unitBits) damaged('a patch of it does not lie on the map of the world');
    const names: string[] = [];
    for (let namesLeft = many(1); namesLeft > 0; namesLeft--) {
      const length = many(1);
      names.push(utf8.decode(bytes.subarray(at, at + length)));
      at += length;
    }
    const xy = room;
    let points = 0;
    const layers = new Map<number, OfflineLayer>();

    for (let layersLeft = many(2); layersLeft > 0; layersLeft--) {
      const id = byte();
      const kind = kindOf(id);
      // The least a feature takes: a polygon says how many rings it has, a line its name and how many points, a named point its name, zoom, rank and place.
      const count = many(kind === 'polygon' ? 1 : kind === 'line' ? 2 : 5);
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
        if (kind !== 'polygon') {
          // Looked at before it is put away: the list keeps 32 bits, and a larger number would come back out of it as a small one.
          const named = number();
          if (named > names.length) damaged('it uses a name it does not have');
          name[i] = named;
        }
        if (kind === 'point') {
          zoom[i] = byte();
          rank[i] = byte();
        }
        const parts = kind === 'polygon' ? many(1) : 1;
        for (let part = 0; part < parts; part++) {
          starts.push(points);
          for (let pointsLeft = kind === 'point' ? 1 : many(2); pointsLeft > 0; pointsLeft--) {
            x += signed();
            y += signed();
            // A shape may stick out of its patch a little. Further out than the patch is wide, the numbers before it were not what was written.
            if (x < -width || x > 2 * width || y < -height || y > 2 * height) damaged('a point of it lies far outside its patch');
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
  if (at !== bytes.length) damaged('there is more in it than it lists');
  return patches;
}

let checksums: Uint32Array | null = null;

/** The checksum gzip keeps of what it packed (CRC-32). */
function checksumOf(data: Uint8Array): number {
  if (!checksums) {
    checksums = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      checksums[n] = c;
    }
  }
  let sum = 0xffffffff;
  for (let i = 0; i < data.length; i++) sum = checksums[(sum ^ data[i]) & 0xff] ^ (sum >>> 8);
  return (sum ^ 0xffffffff) >>> 0;
}

/**
 * Unpack gzip data in plain JavaScript. Browsers do this themselves
 * (DecompressionStream) and much faster; this is for the few that cannot, and
 * it is what lets the tests check that the two agree.
 *
 * It throws for data that was cut short or altered on the way, and does so
 * soon: nothing is read past the end, no more room is taken than the data can
 * fill, and what comes out has to match the checksum and the length at the end.
 */
export function gunzip(data: Uint8Array): Uint8Array {
  const damaged = (): never => {
    throw new Error('Damaged gzip data');
  };
  const wordAt = (from: number): number => (data[from] | (data[from + 1] << 8) | (data[from + 2] << 16) | (data[from + 3] << 24)) >>> 0;

  if (data.length < 3 || data[0] !== 0x1f || data[1] !== 0x8b || data[2] !== 8) throw new Error('Not gzip data');
  // Ten bytes come before the packed data and eight after it: a checksum of what was packed, and how long it was.
  if (data.length < 18) damaged();
  const end = data.length - 8;
  const flags = data[3];
  if (flags & 0xe0) damaged();
  let at = 10;
  if (flags & 4) at += 2 + data[at] + data[at + 1] * 256;
  for (const named of [8, 16]) {
    if (!(flags & named)) continue;
    while (at < end && data[at] !== 0) at++;
    at++;
  }
  if (flags & 2) {
    if (at + 2 > end || (data[at] | (data[at + 1] << 8)) !== (checksumOf(data.subarray(0, at)) & 0xffff)) damaged();
    at += 2;
  }
  if (at > end) damaged();
  const check = wordAt(end);
  const size = wordAt(end + 4);
  // Packing cannot make data smaller than a 1032nd of itself (258 bytes from two bits), so a length beyond that is not this data's.
  if (size > (end - at) * 1032) damaged();
  // Room for what a file usually unpacks to; a file that really holds more gets more as it goes, up to the length it gives.
  let out = new Uint8Array(Math.min(size, data.length * 4));
  let written = 0;
  const grow = (by: number): void => {
    if (written + by > size) damaged();
    const larger = new Uint8Array(Math.min(size, Math.max(out.length * 2, written + by)));
    larger.set(out.subarray(0, written));
    out = larger;
  };

  let hold = 0;
  let held = 0;
  const bits = (count: number): number => {
    while (held < count) {
      if (at >= end) damaged();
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
    // More codes of one length than there are patterns of that many bits: no packer writes that.
    for (let length = 1, free = 1; length < 16; length++) {
      free = free * 2 - counts[length];
      if (free < 0) damaged();
    }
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
    return damaged();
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
      // Bytes as they are, from the next whole byte on: how many, the same number with every bit turned over, then the bytes.
      hold = held = 0;
      if (at + 4 > end) damaged();
      const length = data[at] | (data[at + 1] << 8);
      if ((data[at + 2] | (data[at + 3] << 8)) !== (length ^ 0xffff)) damaged();
      at += 4;
      if (at + length > end) damaged();
      if (written + length > out.length) grow(length);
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
      if (literalCount > 286 || distanceCount > 30) damaged();
      const codeCount = bits(4) + 4;
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < codeCount; i++) codeLengths[ORDER[i]] = bits(3);
      const codes = table(codeLengths);
      const lengths = new Uint8Array(literalCount + distanceCount);
      for (let i = 0; i < lengths.length; ) {
        const code = symbol(codes);
        if (code < 16) lengths[i++] = code;
        else {
          // "The one before, again": there has to be one before.
          if (code === 16 && i === 0) damaged();
          const repeated = code === 16 ? lengths[i - 1] : 0;
          let times = code === 16 ? 3 + bits(2) : code === 17 ? 3 + bits(3) : 11 + bits(7);
          if (i + times > lengths.length) damaged();
          for (; times > 0; times--) lengths[i++] = repeated;
        }
      }
      // Without a code for "the end" a block could never end.
      if (!lengths[256]) damaged();
      literals = table(lengths.subarray(0, literalCount));
      distances = table(lengths.subarray(literalCount));
    } else {
      return damaged();
    }
    for (;;) {
      const code = symbol(literals);
      if (code < 256) {
        if (written === out.length) grow(1);
        out[written++] = code;
      } else if (code === 256) break;
      else {
        if (code > 285) damaged();
        const length = LENGTH_BASE[code - 257] + bits(LENGTH_EXTRA[code - 257]);
        const distanceCode = symbol(distances);
        if (distanceCode > 29) damaged();
        const from = written - (DISTANCE_BASE[distanceCode] + bits(DISTANCE_EXTRA[distanceCode]));
        // A repeat of something from before the start of the data.
        if (from < 0) damaged();
        if (written + length > out.length) grow(length);
        for (let i = 0; i < length; i++) out[written++] = out[from + i];
      }
    }
  }
  // The packed data has to end where the checksum begins, and unpack to exactly what the last eight bytes say.
  if (at !== end || written !== size || checksumOf(out) !== check) damaged();
  return out;
}
