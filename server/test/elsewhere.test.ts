import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elsewhereLine, nearestPlace } from '../../src/lib/elsewhere';

const NEW_YORK = { id: 'new-york', lat: 40.7359, lng: -73.9911 };
const BROOKLYN = { id: 'brooklyn', lat: 40.6782, lng: -73.9442 };
const NEWARK = { id: 'newark', lat: 40.7357, lng: -74.1724 };
const PHILADELPHIA = { id: 'philadelphia', lat: 39.9526, lng: -75.1652 };
const LONDON = { id: 'london', lat: 51.53, lng: -0.123 };
const AUCKLAND = { id: 'auckland', lat: -36.85, lng: 174.76 };
const SUVA = { id: 'suva', lat: -18.14, lng: 178.44 };
const HONOLULU = { id: 'honolulu', lat: 21.31, lng: -157.86 };
const EVERYWHERE = [LONDON, PHILADELPHIA, AUCKLAND, NEWARK, HONOLULU, BROOKLYN, SUVA, NEW_YORK];
const ids = (place: { activities: { id: string }[] } | null): string[] => place!.activities.map((a) => a.id);

test('elsewhere: the way back leads to the nearest place, with what is on around it', () => {
  // From the middle of the Atlantic, nearer to America: New York and what is within reach of it, not Philadelphia, not the world.
  const atlantic = nearestPlace({ lat: 40, lng: -50 }, EVERYWHERE);
  assert.deepEqual(ids(atlantic), ['brooklyn', 'new-york', 'newark']);
  assert.ok(Math.abs(atlantic!.km - 2030) < 30, `${atlantic!.km} km to the nearest`);
  // Nearer to Europe it is London, alone.
  assert.deepEqual(ids(nearestPlace({ lat: 45, lng: -20 }, EVERYWHERE)), ['london']);
  // The nearest comes first, then the others of that place by their distance from where the map looks.
  assert.deepEqual(ids(nearestPlace({ lat: 40.74, lng: -74.6 }, EVERYWHERE)), ['newark', 'new-york', 'brooklyn']);

  assert.equal(nearestPlace({ lat: 0, lng: 0 }, []), null);
  assert.deepEqual(ids(nearestPlace({ lat: 0, lng: 0 }, [SUVA])), ['suva']);
  // What comes back are the activities themselves, as they were handed in.
  assert.equal(nearestPlace({ lat: 50, lng: 0 }, EVERYWHERE)!.activities[0], LONDON);
});

test('elsewhere: across the date line, and on a map dragged round the world, the short way counts', () => {
  // Just east of the date line: Suva is 400 km to the west across it, Honolulu 4,000 km to the east.
  const pacific = nearestPlace({ lat: -18, lng: -178 }, EVERYWHERE);
  assert.deepEqual(ids(pacific), ['suva']);
  assert.ok(pacific!.km < 500, `${pacific!.km} km`);
  // The same spot on the next copy of the world to the east and to the west.
  for (const turn of [360, -360, 720]) {
    const again = nearestPlace({ lat: -18, lng: -178 + turn }, EVERYWHERE);
    assert.deepEqual(ids(again), ['suva']);
    assert.ok(Math.abs(again!.km - pacific!.km) < 0.001);
  }
  assert.deepEqual(ids(nearestPlace({ lat: 40.7, lng: -74 + 360 }, EVERYWHERE)), ['new-york', 'brooklyn', 'newark']);
});

test('elsewhere: the sentence reads well for one activity and for hundreds', () => {
  assert.equal(elsewhereLine(264, 2634.4), '264 activities elsewhere, the nearest 2,630 km from here.');
  assert.equal(elsewhereLine(84, 12345), '84 activities elsewhere, the nearest 12,350 km from here.');
  assert.equal(elsewhereLine(21, 64.4), '21 activities elsewhere, the nearest 64 km from here.');
  assert.equal(elsewhereLine(2, 3.21), '2 activities elsewhere, the nearest 3.2 km from here.');
  assert.equal(elsewhereLine(1, 0.42), '1 activity elsewhere, 400 m from here.');
  assert.equal(elsewhereLine(1, 5210), '1 activity elsewhere, 5,210 km from here.');
  // The count comes first, as a number: the interface checks read it from there.
  assert.match(elsewhereLine(3, 10), /^(\d+) activit/);
});
