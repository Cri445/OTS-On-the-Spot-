import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { constants, crc32, gunzipSync, gzipSync } from 'node:zlib';
import { gunzip, LAYER, OFFLINE_FORMAT_VERSION, readOfflineFile, type OfflinePatch } from '../../src/lib/offline-map-format';

/*
 * A file of the offline map that arrives cut short or altered has to be a
 * failed file, and quickly: an error, never a page that hangs, a buffer of
 * hundreds of megabytes or a map of nonsense. These tests cut and alter the
 * real files and a small one made up here, in many places, and ask for an
 * error or the right answer every time.
 *
 * The reading is done in a thread of its own. The fault these tests are here
 * for is a loop that never ends, and nothing in the same thread could stop
 * one: the test run would just stand still.
 */

const DATA = fileURLToPath(new URL('../../src/lib/offline-map-data/', import.meta.url));
const REAL = ['world', 'new-york', 'zurich', 'berlin', 'london'];
const packed = (name: string) => new Uint8Array(readFileSync(`${DATA}${name}.bin`));

/** The longest any single reading may take, in milliseconds. A sound file of a city takes some thirty; a hang takes for ever. */
const SLOW_MS = 2000;
/** A thread that has not said a word for this long is hanging. */
const SILENT_MS = 10_000;

// ---- Files made up here ------------------------------------------------------

/** Writes numbers the way scripts/build-offline-map.py does. */
class Made {
  readonly out: number[] = [];

  byte(value: number): this {
    this.out.push(value & 0xff);
    return this;
  }

  number(value: number): this {
    for (; value >= 0x80; value = Math.floor(value / 0x80)) this.out.push((value % 0x80) | 0x80);
    this.out.push(value);
    return this;
  }

  signed(value: number): this {
    return this.number(value < 0 ? -value * 2 - 1 : value * 2);
  }

  text(value: string): this {
    const raw = new TextEncoder().encode(value);
    this.number(raw.length);
    for (const byte of raw) this.out.push(byte);
    return this;
  }

  /** The first bytes of every file, up to the number of patches. */
  static start(patches: number): Made {
    const made = new Made();
    for (const letter of 'OTSM') made.byte(letter.charCodeAt(0));
    return made.byte(OFFLINE_FORMAT_VERSION).number(patches);
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}

type Point = [number, number];
interface MadeFeature {
  name?: number;
  zoom?: number;
  rank?: number;
  /** The rings of a polygon, or the one run of points of a line or a named point. */
  parts: Point[][];
}
interface MadePatch {
  level: number;
  unitBits: number;
  x0: number;
  y0: number;
  width: number;
  height: number;
  names: string[];
  layers: Array<{ id: number; features: MadeFeature[] }>;
}

/** A whole file, written the way the real ones are. Nothing is checked: this is also how the files that are wrong on purpose get made. */
function fileOf(patches: MadePatch[]): Uint8Array {
  const made = Made.start(patches.length);
  for (const patch of patches) {
    made.byte(patch.level).number(patch.unitBits).number(patch.x0).number(patch.y0).number(patch.width).number(patch.height).number(patch.names.length);
    for (const name of patch.names) made.text(name);
    made.number(patch.layers.length);
    for (const layer of patch.layers) {
      made.byte(layer.id).number(layer.features.length);
      let last: Point = [0, 0];
      for (const feature of layer.features) {
        if (layer.id >= 10) made.number(feature.name ?? 0);
        if (layer.id >= 50) made.byte(feature.zoom ?? 0).byte(feature.rank ?? 0);
        if (layer.id < 10) made.number(feature.parts.length);
        for (const part of feature.parts) {
          if (layer.id < 50) made.number(part.length);
          for (const point of part) {
            made.signed(point[0] - last[0]).signed(point[1] - last[1]);
            last = point;
          }
        }
      }
    }
  }
  return made.bytes();
}

const patchOf = (over: Partial<MadePatch> = {}): MadePatch => ({ level: 1, unitBits: 20, x0: 1000, y0: 2000, width: 4000, height: 3000, names: ['Limmat', 'Hardstrasse'], layers: [], ...over });

/** A small map with a bit of everything in it: two patches, shapes with holes, named lines and named points. Always the same. */
function smallMap(): MadePatch[] {
  let seed = 7;
  const below = (limit: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  };
  const point = (): Point => [below(4000), below(3000)];
  const run = (length: number): Point[] => Array.from({ length }, point);
  const names = ['Limmat', 'Hardstrasse', 'Zürich', 'Bäckeranlage', 'Wipkingen', "Gray's Inn Road"];
  const patch = (level: number, features: number): MadePatch =>
    patchOf({
      level,
      unitBits: 17 + level * 3,
      names,
      layers: [
        { id: LAYER.water, features: Array.from({ length: features }, (_, i) => ({ parts: i % 4 ? [run(3 + below(4))] : [run(5), run(3)] })) },
        { id: LAYER.main, features: Array.from({ length: features * 2 }, (_, i) => ({ name: i % 3 ? 1 + below(names.length) : 0, parts: [run(2 + below(4))] })) },
        { id: LAYER.district, features: Array.from({ length: features }, () => ({ name: 1 + below(names.length), zoom: 10 + below(6), rank: below(3), parts: [run(1)] })) },
      ],
    });
  return [patch(1, 8), patch(2, 14)];
}

/** The small map packed in every way a packer may choose: its bytes as they are, with the fixed codes, with codes of its own, and with everything a header may carry. */
function smallMapPacked(): Array<{ how: string; bytes: Uint8Array }> {
  const plain = fileOf(smallMap());
  const own = new Uint8Array(gzipSync(plain, { level: 9 }));
  // A name, a comment, an extra field and a checksum of the header: the flags say which of them follow the first ten bytes.
  const header = [...own.subarray(0, 10)];
  header[3] = 4 | 8 | 16 | 2;
  const before = [...header, 3, 0, 1, 2, 3, ...Buffer.from('small.bin\0a comment\0')];
  const sum = crc32(Uint8Array.from(before)) & 0xffff;
  return [
    { how: 'stored as it is', bytes: new Uint8Array(gzipSync(plain, { level: 0 })) },
    { how: 'packed with the fixed codes', bytes: new Uint8Array(gzipSync(plain, { strategy: constants.Z_FIXED })) },
    { how: 'packed with codes of its own', bytes: own },
    { how: 'packed, with a name and a comment in its header', bytes: Uint8Array.from([...before, sum & 0xff, sum >> 8, ...own.subarray(10)]) },
  ];
}

// ---- What a reading may answer -------------------------------------------------

/** Why what the reader made of a file cannot be drawn from, or null when it can: every number in it has to point at something that is there. */
function unsound(patches: OfflinePatch[], fileLength: number): string | null {
  for (const patch of patches) {
    if (!(patch.level >= 0 && patch.level <= 3)) return `level ${patch.level}`;
    if (!(patch.width > 0 && patch.height > 0)) return `a patch of ${patch.width} by ${patch.height}`;
    if (patch.xy.length > fileLength) return `${patch.xy.length} coordinates from ${fileLength} bytes`;
    for (let i = 0; i < patch.xy.length; i += 2) {
      if (patch.xy[i] < -patch.width || patch.xy[i] > 2 * patch.width || patch.xy[i + 1] < -patch.height || patch.xy[i + 1] > 2 * patch.height) return `a point at ${patch.xy[i]}, ${patch.xy[i + 1]} in a patch of ${patch.width} by ${patch.height}`;
    }
    for (const layer of patch.layers.values()) {
      const what = `layer ${layer.id}`;
      if (layer.first.length !== layer.count + 1 || layer.first[layer.count] !== layer.start.length - 1) return `${what}: its features and their parts do not add up`;
      if (layer.start[layer.start.length - 1] * 2 > patch.xy.length) return `${what}: its points lie past the end`;
      for (let i = 0; i < layer.count; i++) if (layer.first[i] > layer.first[i + 1]) return `${what}: feature ${i} ends before it starts`;
      for (let p = 0; p + 1 < layer.start.length; p++) if (layer.start[p] > layer.start[p + 1]) return `${what}: part ${p} ends before it starts`;
      for (const name of layer.name) if (name > patch.names.length) return `${what}: name ${name} of ${patch.names.length}`;
      const cells = layer.grid * layer.grid;
      if (layer.cellStart.length !== cells + 1 || layer.cellStart[cells] !== layer.cellItems.length) return `${what}: its grid does not add up`;
      if (layer.cellItems.length > 64 * (layer.count + cells)) return `${what}: a grid of ${layer.cellItems.length} entries for ${layer.count} features`;
      for (const item of layer.cellItems) if (item >= layer.count) return `${what}: its grid points at feature ${item} of ${layer.count}`;
    }
  }
  return null;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0;

// ---- The thread that does the reading -----------------------------------------

type Job = { kind: 'unpack every way'; variant: number } | { kind: 'read every way' } | { kind: 'real'; name: string } | { kind: 'reviewed' };

interface Report {
  cases: number;
  refused: number;
  slowest: number;
  slowestWhat: string;
  /** Every case that ended in something other than an error or the right answer. */
  wrong: string[];
}

/** Numbers spread over 0 to `length` - 1, the same every time: some at both ends, the rest in between. */
function spread(length: number, ends: number, between: number): number[] {
  const picked = new Set<number>();
  for (let i = 0; i < ends; i++) picked.add(i).add(length - 1 - i);
  let seed = length;
  for (let i = 0; i < between; i++) {
    seed = (seed * 48271 + 11) % 2147483647;
    picked.add(Math.floor(((i + seed / 2147483647) * length) / between));
  }
  return [...picked].filter((at) => at >= 0 && at < length).sort((a, b) => a - b);
}

function work(job: Job): Report {
  const report: Report = { cases: 0, refused: 0, slowest: 0, slowestWhat: '', wrong: [] };
  /** Run one case. `judge` says what is wrong with an answer, or null when it is the right one. */
  const attempt = <T>(what: string, run: () => T, judge: (answer: T) => string | null): void => {
    parentPort!.postMessage({ at: what });
    const started = performance.now();
    let verdict: string | null = null;
    try {
      verdict = judge(run());
    } catch {
      report.refused++;
    }
    const took = performance.now() - started;
    report.cases++;
    if (took > report.slowest) [report.slowest, report.slowestWhat] = [took, what];
    if (verdict && report.wrong.length < 20) report.wrong.push(`${what}: ${verdict}`);
  };
  const mustRefuse = (): string => 'it was taken for a sound file';

  /** Unpack a packed file cut to each of these lengths, and with each of these bytes altered. */
  const unpackDamaged = (what: string, whole: Uint8Array, cuts: number[], altered: number[], changes: number[]): void => {
    const right = new Uint8Array(gunzipSync(whole));
    attempt(`${what}, whole`, () => gunzip(whole), (answer) => (same(answer, right) ? null : 'it unpacked to something else'));
    for (const length of cuts) attempt(`${what}, cut to ${length} of ${whole.length} bytes`, () => gunzip(whole.subarray(0, length)), mustRefuse);
    for (const at of altered) {
      for (const change of changes) {
        const copy = whole.slice();
        copy[at] ^= change;
        // A few bytes of the header say nothing about the data (when it was packed, and on what): altering those changes nothing.
        attempt(`${what}, byte ${at} of ${whole.length} altered by ${change}`, () => gunzip(copy), (answer) => (same(answer, right) ? null : `it unpacked to ${answer.length} other bytes`));
      }
    }
  };

  /** Read an unpacked file cut to each of these lengths, and with each of these bytes altered. */
  const readDamaged = (what: string, whole: Uint8Array, cuts: number[], altered: number[], changes: number[]): void => {
    attempt(`${what}, whole`, () => readOfflineFile(whole), (patches) => unsound(patches, whole.length));
    for (const length of cuts) attempt(`${what}, cut to ${length} of ${whole.length} bytes`, () => readOfflineFile(whole.subarray(0, length)), mustRefuse);
    for (const at of altered) {
      for (const change of changes) {
        const copy = whole.slice();
        copy[at] ^= change;
        // Nothing in an unpacked file says whether a street was moved, so the reader may read it: but then all of it has to hold together.
        attempt(`${what}, byte ${at} of ${whole.length} altered by ${change}`, () => readOfflineFile(copy), (patches) => unsound(patches, copy.length));
      }
    }
  };

  const all = (length: number): number[] => Array.from({ length }, (_, i) => i);
  if (job.kind === 'unpack every way') {
    const { how, bytes } = smallMapPacked()[job.variant];
    unpackDamaged(`the small map ${how}`, bytes, all(bytes.length), all(bytes.length), [0x01, 0x80, 0xff]);
  } else if (job.kind === 'read every way') {
    const bytes = fileOf(smallMap());
    readDamaged('the small map unpacked', bytes, all(bytes.length), all(bytes.length), [0x01, 0x10, 0x80, 0xff]);
  } else if (job.kind === 'real') {
    const whole = packed(job.name);
    // Both ends closely (the header, and the checksum and length at the very end), and places in between.
    unpackDamaged(`${job.name}.bin`, whole, spread(whole.length, 20, 24), spread(whole.length, 12, 24), [0x01 << (whole.length % 8)]);
    const unpacked = new Uint8Array(gunzipSync(whole));
    readDamaged(`${job.name}.bin unpacked`, unpacked, spread(unpacked.length, 8, 24), spread(unpacked.length, 8, 40), [0x01, 0x80]);
  } else {
    // What the review of this code found: each of these hung the page, or handed back a quarter of a gigabyte.
    const whole = packed('world');
    const unpacked = new Uint8Array(gunzipSync(whole));
    for (const less of [whole.length >> 1, 1, 8]) attempt(`world.bin without its last ${less} bytes`, () => gunzip(whole.subarray(0, whole.length - less)), mustRefuse);
    for (const less of [unpacked.length >> 1, 1]) attempt(`world.bin unpacked, without its last ${less} bytes`, () => readOfflineFile(unpacked.subarray(0, unpacked.length - less)), mustRefuse);
    attempt('a layer of 30 bytes that speaks of 200 million features', () => readOfflineFile(Made.start(1).byte(1).number(20).number(0).number(0).number(100).number(100).number(0).number(1).byte(LAYER.main).number(200_000_000).bytes()), mustRefuse);
    attempt('a number that never ends', () => readOfflineFile(Uint8Array.from([...Made.start(0).out.slice(0, 5), ...new Array<number>(4000).fill(0x80), 1])), mustRefuse);
  }
  return report;
}

if (!isMainThread) {
  parentPort!.postMessage({ report: work(workerData as Job) });
}

/** Do a job in a thread of its own, and stop that thread if it stops answering. */
function inThread(job: Job): Promise<Report> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: job });
    let at = 'starting';
    const hung = (): void => {
      void worker.terminate();
      reject(new Error(`never came back from: ${at}`));
    };
    let watchdog = setTimeout(hung, SILENT_MS);
    worker.on('message', (message: { at?: string; report?: Report }) => {
      clearTimeout(watchdog);
      if (message.report) return resolve(message.report);
      at = message.at ?? at;
      watchdog = setTimeout(hung, SILENT_MS);
    });
    worker.on('error', (err) => {
      clearTimeout(watchdog);
      reject(err);
    });
  });
}

function assertQuickAndRight(t: TestContext, report: Report, atLeast: number): void {
  t.diagnostic(`${report.cases} cases, ${report.refused} of them refused; the slowest took ${Math.round(report.slowest)} ms`);
  assert.deepEqual(report.wrong, [], 'every damaged file is refused, or read as what it was');
  assert.ok(report.slowest < SLOW_MS, `${report.slowestWhat} took ${Math.round(report.slowest)} ms`);
  assert.ok(report.cases >= atLeast && report.refused >= atLeast / 5, `expected at least ${atLeast} cases, many of them refused; there were ${report.cases}, ${report.refused} refused`);
}

if (isMainThread) {
  test('offline map: the small map made up here reads back as it was written', () => {
    const [first, second] = smallMap();
    for (const { how, bytes } of smallMapPacked()) {
      const patches = readOfflineFile(gunzip(bytes));
      assert.deepEqual(patches.map((patch) => patch.level), [1, 2], how);
      assert.equal(unsound(patches, bytes.length * 8), null, how);
      const water = patches[0].layers.get(LAYER.water)!;
      assert.equal(water.count, first.layers[0].features.length);
      // The first water has a hole in it: two rings, of five and of three points.
      assert.deepEqual([water.first[1] - water.first[0], water.start[1] - water.start[0], water.start[2] - water.start[1]], [2, 5, 3]);
      assert.deepEqual(Array.from(patches[0].xy.subarray(0, 4)), first.layers[0].features[0].parts[0].slice(0, 2).flat());
      const districts = patches[1].layers.get(LAYER.district)!;
      assert.deepEqual(Array.from(districts.name), second.layers[2].features.map((feature) => feature.name));
      assert.deepEqual(Array.from(districts.zoom), second.layers[2].features.map((feature) => feature.zoom));
      assert.deepEqual(patches[1].names, second.names);
    }
  });

  for (const [variant, { how }] of smallMapPacked().entries()) {
    test(`offline map: the small map ${how}, cut at every length or with any byte altered, is refused at once`, async (t) => {
      const length = smallMapPacked()[variant].bytes.length;
      assertQuickAndRight(t, await inThread({ kind: 'unpack every way', variant }), length * 4);
    });
  }

  test('offline map: the small map unpacked, cut at every length or with any byte altered, is refused or still holds together', async (t) => {
    assertQuickAndRight(t, await inThread({ kind: 'read every way' }), fileOf(smallMap()).length * 5);
  });

  test('offline map: what the review found is refused at once: files cut in half, by one byte and by eight, and counts no file could hold', async (t) => {
    const report = await inThread({ kind: 'reviewed' });
    assertQuickAndRight(t, report, 7);
    assert.equal(report.refused, report.cases);
  });

  for (const name of REAL) {
    test(`offline map: ${name}.bin cut short or altered, packed or unpacked, is refused quickly or still holds together`, async (t) => {
      assertQuickAndRight(t, await inThread({ kind: 'real', name }), 100);
    });
  }

  test('offline map: a file that says something no map can be is refused, and odd but harmless ones are read', () => {
    const line = (points: Point[], name = 0): MadeFeature => ({ name, parts: [points] });
    const refused: Record<string, Uint8Array> = {
      'a level of detail there is none of': fileOf([patchOf({ level: 4 })]),
      'units finer than a number can count': fileOf([patchOf({ unitBits: 60 })]),
      'a patch with no width': fileOf([patchOf({ width: 0 })]),
      'a patch that reaches past the edge of the world': fileOf([patchOf({ x0: 2 ** 20 - 100 })]),
      'a name that is not in the list of names': fileOf([patchOf({ layers: [{ id: LAYER.city, features: [{ name: 3, parts: [[[100, 100]]] }] }] })]),
      // One more than a list of 32-bit numbers can keep, plus one: put away unchecked it would come back as name 1.
      'a name numbered past what the list of names can keep': fileOf([patchOf({ layers: [{ id: LAYER.city, features: [{ name: 2 ** 32 + 1, parts: [[[100, 100]]] }] }] })]),
      'a point too far away to count to': fileOf([patchOf({ layers: [{ id: LAYER.main, features: [line([[100, 100], [2 ** 31 + 5, 100]])] }] })]),
      'a point far outside its patch': fileOf([patchOf({ layers: [{ id: LAYER.main, features: [line([[100, 100], [9_000_000, -5_000_000]])] }] })]),
      'bytes after the last patch': Uint8Array.from([...fileOf([patchOf()]), 1, 2, 3]),
      'a name longer than the file': Made.start(1).byte(1).number(20).number(0).number(0).number(100).number(100).number(1).number(500).byte(65).bytes(),
      'more patches than there are bytes': Made.start(5000).bytes(),
    };
    for (const [what, bytes] of Object.entries(refused)) assert.throws(() => readOfflineFile(bytes), /damaged/, what);

    // Shapes with nothing in them are no use, but no harm either: they are read, and take up no room on the map.
    const odd = fileOf([
      patchOf({
        layers: [
          { id: LAYER.water, features: [{ parts: [] }, { parts: [[]] }, { parts: [[[10, 10], [50, 10], [50, 50]]] }, { parts: [[[5, 5]]] }] },
          { id: LAYER.main, features: [line([], 1), line([[100, 100]], 2), line([[100, 100], [900, 400]], 1)] },
        ],
      }),
    ]);
    const [patch] = readOfflineFile(odd);
    assert.equal(unsound([patch], odd.length), null);
    assert.equal(patch.layers.get(LAYER.water)!.count, 4);
    assert.deepEqual(Array.from(patch.layers.get(LAYER.main)!.box.subarray(8)), [100, 100, 900, 400]);
    assert.deepEqual(readOfflineFile(fileOf([])), []);
  });

  test('offline map: shapes that all cover their whole patch do not make an index many times their own size', () => {
    const across: Point[] = [[0, 0], [4000, 0], [4000, 3000]];
    const bytes = fileOf([patchOf({ layers: [{ id: LAYER.water, features: Array.from({ length: 20_000 }, () => ({ parts: [across] })) }] })]);
    const started = performance.now();
    const [patch] = readOfflineFile(bytes);
    const took = performance.now() - started;
    const water = patch.layers.get(LAYER.water)!;
    assert.equal(unsound([patch], bytes.length), null);
    assert.ok(water.cellItems.length <= 64 * water.count, `an index of ${water.cellItems.length} entries for ${water.count} shapes`);
    assert.ok(took < SLOW_MS, `reading took ${Math.round(took)} ms`);
  });

  test('offline map: a file that lists thousands of empty patches takes no longer to read than its size allows', () => {
    // As long as the largest of the real files, and nothing in it but patches without names or layers.
    const count = 45_000;
    const made = Made.start(count);
    for (let i = 0; i < count; i++) made.byte(1).number(20).number(0).number(0).number(100).number(100).number(0).number(0);
    const bytes = made.bytes();
    const started = performance.now();
    const patches = readOfflineFile(bytes);
    const took = performance.now() - started;
    assert.equal(patches.length, count);
    assert.equal(unsound(patches, bytes.length), null);
    // Making room for the coordinates of every patch afresh took some 2.5 seconds here, in one go.
    assert.ok(took < 500, `reading took ${Math.round(took)} ms`);
  });

  test('offline map: unpacking does not take the length a damaged file gives for its word', () => {
    // The last four bytes say how long the unpacked data is. Here they say 4 GB.
    const whole = packed('world');
    const lying = whole.slice();
    lying.fill(0xff, lying.length - 4);
    const before = process.memoryUsage().arrayBuffers;
    assert.throws(() => gunzip(lying), /Damaged/);
    // And here 64 MB, which a file of this size could hold if it were all one letter.
    lying.set([0, 0, 0, 4], lying.length - 4);
    assert.throws(() => gunzip(lying), /Damaged/);
    assert.ok(process.memoryUsage().arrayBuffers - before < 16 * 1024 * 1024, 'no more room was taken than the file could fill');
    assert.throws(() => gunzip(new Uint8Array(0)));
    assert.throws(() => gunzip(whole.subarray(0, 17)));
  });
}
