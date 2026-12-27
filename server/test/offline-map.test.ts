import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { gunzip, LAYER, readOfflineFile, type OfflinePatch } from '../../src/lib/offline-map-format';
import { loadConfig } from '../config';

/*
 * The offline map is only as good as its data. These tests read the files the
 * app ships with and check that the real world is in them: the demo cities
 * with streets that really run past their centres, and the Earth around them.
 */

const DATA = fileURLToPath(new URL('../../src/lib/offline-map-data/', import.meta.url));
const packed = (name: string) => new Uint8Array(readFileSync(`${DATA}${name}.bin`));
const patchesOf = (name: string) => readOfflineFile(new Uint8Array(gunzipSync(packed(name))));
const cities = loadConfig({}).demoCities;

/** Where a place on Earth lies in a patch, in the patch's own units. */
function placeIn(patch: OfflinePatch, lat: number, lng: number): [number, number] {
  const units = 2 ** patch.unitBits;
  const x = ((lng + 180) / 360) * units;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * units;
  return [x - patch.x0, y - patch.y0];
}

/** How far the nearest point of every named line of a patch is from a place, in metres. */
function namedLinesNear(patch: OfflinePatch, lat: number, lng: number): Map<string, number> {
  const [cx, cy] = placeIn(patch, lat, lng);
  const metres = (40_075_017 * Math.cos((lat * Math.PI) / 180)) / 2 ** patch.unitBits;
  const nearest = new Map<string, number>();
  for (const layer of patch.layers.values()) {
    if (layer.kind !== 'line') continue;
    for (let i = 0; i < layer.count; i++) {
      if (!layer.name[i]) continue;
      const name = patch.names[layer.name[i] - 1];
      for (let p = layer.start[layer.first[i]]; p < layer.start[layer.first[i] + 1]; p++) {
        const away = Math.hypot(patch.xy[p * 2] - cx, patch.xy[p * 2 + 1] - cy) * metres;
        if (away < (nearest.get(name) ?? Infinity)) nearest.set(name, away);
      }
    }
  }
  return nearest;
}

const pointNames = (patch: OfflinePatch, id: number): string[] => {
  const layer = patch.layers.get(id);
  return layer ? Array.from(layer.name, (name) => patch.names[name - 1]) : [];
};

test('offline map: there is a file for the world and one for every demo city, and nothing else', () => {
  const files = readdirSync(DATA).filter((name) => name.endsWith('.bin')).sort();
  assert.deepEqual(files, ['world.bin', ...cities.map((city) => `${city.id}.bin`)].sort());
});

test('offline map: the files unpack the same without the browser\'s own unpacker', () => {
  for (const name of ['world', ...cities.map((city) => city.id)]) {
    assert.deepEqual(Buffer.from(gunzip(packed(name))), gunzipSync(packed(name)), name);
  }
  assert.throws(() => gunzip(new Uint8Array([1, 2, 3, 4])));
});

test('offline map: a file of another make is refused', () => {
  assert.throws(() => readOfflineFile(new TextEncoder().encode('not a map at all')));
});

test('offline map: the world has its land, borders, countries and the demo cities', () => {
  const [world, ...others] = patchesOf('world');
  assert.equal(others.length, 0);
  assert.equal(world.level, 0);
  assert.ok(world.layers.get(LAYER.land)!.count > 500, 'land');
  assert.ok(world.layers.get(LAYER.water)!.count > 50, 'lakes');
  assert.ok(world.layers.get(LAYER.border)!.count > 200, 'borders');

  const countries = pointNames(world, LAYER.country);
  for (const country of ['United States', 'Switzerland', 'Germany', 'United Kingdom', 'India', 'Poland', 'South Africa', 'Brazil', 'Japan']) {
    assert.ok(countries.includes(country), `${country} should be named`);
  }
  assert.equal(countries.filter((name) => /[()]/.test(name)).length, 0, 'a country is called by its name alone');
  assert.ok(pointNames(world, LAYER.seaName).includes('Atlantic Ocean'));

  // Every demo city is on the world map, where it really is, and first in line for its name.
  const worldCities = world.layers.get(LAYER.city)!;
  for (const [id, name] of [['new-york', 'New York'], ['zurich', 'Zurich'], ['berlin', 'Berlin'], ['london', 'London']]) {
    const city = cities.find((candidate) => candidate.id === id);
    assert.ok(city, `${id} is a demo city`);
    const i = Array.from(worldCities.name).findIndex((n) => world.names[n - 1] === name);
    assert.ok(i >= 0, `${name} should be on the world map`);
    assert.equal(worldCities.rank[i], 0, `${name} comes first`);
    const p = worldCities.start[worldCities.first[i]];
    const [x, y] = placeIn(world, city.lat, city.lng);
    const kilometres = (Math.hypot(world.xy[p * 2] - x, world.xy[p * 2 + 1] - y) * 40_075 * Math.cos((city.lat * Math.PI) / 180)) / 2 ** world.unitBits;
    assert.ok(kilometres < 12, `${name} is ${kilometres.toFixed(1)} km from where the demo has it`);
  }
});

/**
 * Streets that really run past the centre of each demo city, and something else every visitor would look for.
 * `districts` are the parts of town everybody knows: the first of each pair lies inside the box with the streets,
 * the second further out, where only the map of the wider area reaches.
 */
const KNOWN: Record<string, { streets: string[]; water: string; park: string; districts: [string, string] }> = {
  'new-york': { streets: ['Broadway', 'Union Square West', 'East 15th Street'], water: 'Hudson River', park: 'Washington Square Park', districts: ['Manhattan', 'Brooklyn'] },
  zurich: { streets: ['Geroldstrasse', 'Viaduktstrasse', 'Hardstrasse'], water: 'Limmat', park: 'Bäckeranlage', districts: ['Wipkingen', 'Wollishofen'] },
  berlin: { streets: ['Karl-Liebknecht-Straße', 'Spandauer Straße', 'Rosenstraße'], water: 'Spree', park: 'Großer Tiergarten', districts: ['Kreuzberg', 'Charlottenburg'] },
  london: { streets: ['Euston Road', 'Pancras Road', "Gray's Inn Road"], water: "Regent's Canal", park: "The Regent's Park", districts: ['Islington', 'Brixton'] },
};

/** The rank a named point of a layer has, or undefined if the layer has no such name. Rank 0 gets its place on the map first. */
function rankOf(patch: OfflinePatch, id: number, name: string): number | undefined {
  const layer = patch.layers.get(id);
  const i = layer ? Array.from(layer.name).findIndex((n) => patch.names[n - 1] === name) : -1;
  return i < 0 ? undefined : layer!.rank[i];
}

for (const city of cities) {
  test(`offline map: ${city.name} has its region, its area and its real streets`, () => {
    const patches = patchesOf(city.id);
    assert.deepEqual(patches.map((patch) => patch.level), [1, 2, 3]);
    const [region, area, streets] = patches;

    // Each level lies around the centre, and the finer ones inside the coarser.
    const boxes = patches.map((patch) => {
      const units = 2 ** patch.unitBits;
      return [patch.x0 / units, patch.y0 / units, (patch.x0 + patch.width) / units, (patch.y0 + patch.height) / units];
    });
    for (const [n, patch] of patches.entries()) {
      const [x, y] = placeIn(patch, city.lat, city.lng);
      assert.ok(Math.abs(x - patch.width / 2) < patch.width * 0.01 && Math.abs(y - patch.height / 2) < patch.height * 0.01, `level ${patch.level} is centred on the city`);
      if (n > 0) assert.ok(boxes[n][0] > boxes[n - 1][0] && boxes[n][1] > boxes[n - 1][1] && boxes[n][2] < boxes[n - 1][2] && boxes[n][3] < boxes[n - 1][3], `level ${patch.level} lies inside the one before`);
    }
    const metres = (40_075_017 * Math.cos((city.lat * Math.PI) / 180)) / 2 ** streets.unitBits;
    assert.ok(streets.width * metres > 8500 && streets.height * metres > 8500, 'the streets cover some 9 km by 9 km');

    assert.ok(region.layers.get(LAYER.motorway)!.count > 20, 'motorways of the region');
    assert.ok(pointNames(region, LAYER.town).length > 50, 'towns of the region');
    assert.ok(area.layers.get(LAYER.main)!.count > 50, 'main roads of the area');
    assert.ok(area.layers.get(LAYER.rail)!.count > 20, 'railways of the area');
    assert.ok(streets.layers.get(LAYER.minor)!.count > 1000, 'residential streets');
    assert.ok(streets.layers.get(LAYER.water)!.count > 5, 'water');
    assert.ok(streets.layers.get(LAYER.green)!.count > 100, 'parks');
    assert.ok(pointNames(streets, LAYER.district).length + pointNames(streets, LAYER.neighbourhood).length > 20, 'districts');

    const known = KNOWN[city.id];
    assert.ok(known, `the test knows what to look for in ${city.name}`);
    const near = namedLinesNear(streets, city.lat, city.lng);
    for (const street of known.streets) {
      assert.ok((near.get(street) ?? Infinity) < 350, `${street} should run within 350 m of the centre of ${city.name}, found it ${Math.round(near.get(street) ?? Infinity)} m away`);
    }
    assert.ok(near.has(known.water), `${known.water} should be named`);
    assert.ok([...pointNames(streets, LAYER.parkName), ...pointNames(area, LAYER.parkName)].includes(known.park), `${known.park} should be named`);

    // The large districts are named on both maps, and before the quarters inside them.
    const [inside, furtherOut] = known.districts;
    assert.equal(rankOf(streets, LAYER.district, inside), 0, `${inside} should be among the first districts named between the streets`);
    assert.equal(rankOf(area, LAYER.district, inside), 0, `${inside} should be among the first districts named in the wider area`);
    assert.equal(rankOf(area, LAYER.district, furtherOut), 0, `${furtherOut} should be among the first districts named in the wider area`);
    const districts = pointNames(streets, LAYER.district);
    assert.equal(new Set(districts).size, districts.length, 'no district is named twice');
  });
}
