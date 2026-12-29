import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOT_RADIUS, gatherPins, groupRadius, placeAtPoint, pointAt, pressReach, underOneMark, type Gathered, type Place } from '../../src/lib/pin-groups';

/*
 * Which places on the flat map share a round mark with their number: the rule
 * the map draws by and the list beside it counts by. What is promised here is
 * what a visitor sees: every place is under exactly one mark, no two marks
 * come closer than a finger can tell apart, zooming in parts them, and what
 * no zoom parts is known for what it is.
 */

const NEW_YORK = { lat: 40.7128, lng: -74.006 };
const ZURICH = { lat: 47.3769, lng: 8.5417 };
/** The two distances the map joins at: with a pointer, and with a finger (APART in src/components/maps.tsx). */
const RULES = [{ apart: 24 }, { apart: 32 }];

const close = (a: number, b: number, within: number, what: string) => assert.ok(Math.abs(a - b) <= within, `${what}: ${a} is not within ${within} of ${b}`);

/** The same "random" numbers every time, so a failure can be looked at again. */
function dice(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A place so many pixels right and down of another at a zoom. */
const beside = (from: { lat: number; lng: number }, zoom: number, right: number, down: number) => {
  const at = pointAt(from, zoom);
  return placeAtPoint(at.x + right, at.y + down, zoom);
};

/** A world of places: a few towns with many places close together, and some scattered far and wide. */
function world(seed: number, count: number): Place[] {
  const roll = dice(seed);
  const towns = Array.from({ length: 6 }, () => ({ lat: -55 + 115 * roll(), lng: -170 + 340 * roll() }));
  return Array.from({ length: count }, (_, i) => {
    if (roll() < 0.2) return { id: i + 1, lat: -60 + 125 * roll(), lng: -175 + 350 * roll() };
    const town = towns[Math.floor(roll() * towns.length)];
    // Within a few kilometres of the middle of the town, and now and then at the very same address as the one before.
    return { id: i + 1, lat: town.lat + (roll() - 0.5) * 0.08, lng: town.lng + (roll() - 0.5) * 0.12 };
  });
}

/** Every mark of an answer as a disc: where it stands at the zoom, how far it is seen, and what it stands for. */
function discsOf(places: ReadonlyArray<Place>, zoom: number, marks: Gathered) {
  const byId = new Map(places.map((place) => [place.id, place]));
  return [
    ...marks.single.map((id) => ({ ...pointAt(byId.get(id)!, zoom), radius: DOT_RADIUS, ids: [id] })),
    ...marks.groups.map((group) => ({ ...pointAt(group, zoom), radius: groupRadius(group.ids.length), ids: group.ids })),
  ];
}

test('pin groups: a place is where Leaflet draws it, and a point of the map is the place it shows', () => {
  // The map of the whole world at zoom 0 is one tile of 256 pixels, with 0°N 0°E in its middle.
  assert.deepEqual(pointAt({ lat: 0, lng: 0 }, 0), { x: 128, y: 128 });
  close(pointAt({ lat: 0, lng: 180 }, 0).x, 256, 1e-9, 'the date line is the right edge');
  close(pointAt({ lat: 85.0511287798, lng: 0 }, 0).y, 0, 1e-6, 'the map ends where the world is a square');
  close(pointAt({ lat: 89, lng: 0 }, 3).y, 0, 1e-5, 'further north than the map goes is its top edge');
  // One zoom step doubles every distance.
  const [far, near] = [pointAt(ZURICH, 9), pointAt(ZURICH, 10)];
  close(near.x, 2 * far.x, 1e-6, 'x one zoom closer');
  close(near.y, 2 * far.y, 1e-6, 'y one zoom closer');
  // Zürich at zoom 10, by the tile numbers any map of the web gives for it: tile 536, 358.
  assert.deepEqual([Math.floor(near.x / 256), Math.floor(near.y / 256)], [536, 358]);
  for (const place of [NEW_YORK, ZURICH, { lat: -33.8688, lng: 151.2093 }, { lat: 0, lng: -179.5 }]) {
    const at = pointAt(place, 14);
    const back = placeAtPoint(at.x, at.y, 14);
    close(back.lat, place.lat, 1e-9, 'the latitude there and back');
    close(back.lng, place.lng, 1e-9, 'the longitude there and back');
  }
});

test('pin groups: two places closer together than a finger can tell apart share a mark, and two that are not keep their own', () => {
  for (const rule of RULES) {
    const zoom = 13;
    const pair = (pixels: number): Place[] => [{ id: 1, ...NEW_YORK }, { id: 2, ...beside(NEW_YORK, zoom, pixels, 0) }];
    assert.deepEqual(gatherPins(pair(rule.apart + 1), zoom, rule), { groups: [], single: [1, 2] }, `${rule.apart + 1} px apart with ${rule.apart} px asked for`);
    const joined = gatherPins(pair(rule.apart - 1), zoom, rule);
    assert.deepEqual(joined.single, []);
    assert.deepEqual(joined.groups.map((group) => group.ids), [[1, 2]], `${rule.apart - 1} px apart with ${rule.apart} px asked for`);
    // The same two places from one zoom closer stand twice as far apart, and from one further away half as far.
    assert.deepEqual(gatherPins(pair(rule.apart - 1), zoom + 1, rule).single, [1, 2]);
    assert.deepEqual(gatherPins(pair(rule.apart + 1), zoom - 1, rule).single, []);
  }
  assert.deepEqual(gatherPins([], 10, RULES[0]), { groups: [], single: [] });
  assert.deepEqual(gatherPins([{ id: 7, ...ZURICH }], 3, RULES[0]), { groups: [], single: [7] });
});

test('pin groups: the mark of a group stands in the middle of its places, and in the same place at every zoom', () => {
  const zoom = 12;
  const places: Place[] = [{ id: 1, ...ZURICH }, { id: 2, ...beside(ZURICH, zoom, 12, 0) }, { id: 3, ...beside(ZURICH, zoom, 0, 12) }];
  const [group] = gatherPins(places, zoom, RULES[0]).groups;
  assert.deepEqual(group.ids, [1, 2, 3]);
  const [at, first] = [pointAt(group, zoom), pointAt(ZURICH, zoom)];
  close(at.x - first.x, 4, 1e-6, 'a third of the way to the place on the right');
  close(at.y - first.y, 4, 1e-6, 'a third of the way to the place below');
  for (const further of [11, 9, 5]) {
    const [same] = gatherPins(places, further, RULES[0]).groups;
    close(same.lat, group.lat, 1e-9, `the latitude of the mark at zoom ${further}`);
    close(same.lng, group.lng, 1e-9, `the longitude of the mark at zoom ${further}`);
  }
});

test('pin groups: every place is under exactly one mark, and no two marks come closer than the gap between two dots, at any zoom of any world', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const places = world(seed, 300);
    for (const rule of RULES) {
      const gap = rule.apart - 2 * DOT_RADIUS;
      for (let zoom = 3; zoom <= 19; zoom++) {
        const marks = gatherPins(places, zoom, rule);
        const under = [...marks.single, ...marks.groups.flatMap((group) => group.ids)].sort((a, b) => a - b);
        assert.deepEqual(under, places.map((place) => place.id), `world ${seed}, zoom ${zoom}: every place once`);
        assert.ok(marks.groups.every((group) => group.ids.length > 1), 'a group stands for several');
        const discs = discsOf(places, zoom, marks);
        for (let i = 0; i < discs.length; i++) {
          for (let j = i + 1; j < discs.length; j++) {
            const free = Math.hypot(discs[i].x - discs[j].x, discs[i].y - discs[j].y) - discs[i].radius - discs[j].radius;
            assert.ok(free >= gap - 1e-6, `world ${seed}, zoom ${zoom}, ${rule.apart} px: the marks of ${discs[i].ids} and ${discs[j].ids} are ${free.toFixed(2)} px apart, less than ${gap}`);
          }
        }
      }
    }
  }
});

test('pin groups: the marks depend on where the places are, not on the order they come in', () => {
  const places = world(11, 200);
  const roll = dice(99);
  const shuffled = [...places].sort(() => roll() - 0.5);
  const asSets = (marks: Gathered) => [...marks.groups.map((group) => [...group.ids].sort((a, b) => a - b).join(' ')), ...marks.single.map(String)].sort();
  for (const zoom of [4, 7, 10, 13]) {
    assert.deepEqual(asSets(gatherPins(shuffled, zoom, RULES[0])), asSets(gatherPins(places, zoom, RULES[0])), `the same marks at zoom ${zoom}`);
  }
  // What comes back is in the order the places were given: a group is named by its first place.
  const given = gatherPins(shuffled, 10, RULES[0]);
  const placeIn = new Map(shuffled.map((place, i) => [place.id, i]));
  for (const group of given.groups) assert.deepEqual(group.ids, [...group.ids].sort((a, b) => placeIn.get(a)! - placeIn.get(b)!));
  assert.deepEqual(given.single, [...given.single].sort((a, b) => placeIn.get(a)! - placeIn.get(b)!));
});

test('pin groups: from far enough away a town is one mark, from close enough every place has its own, and zooming in only ever parts', () => {
  const town: Place[] = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, lat: ZURICH.lat + ((i * 37) % 40) * 0.0011, lng: ZURICH.lng + ((i * 13) % 40) * 0.0017 }));
  const far = gatherPins(town, 4, RULES[0]);
  assert.equal(far.groups.length, 1);
  assert.equal(far.groups[0].ids.length, 40);
  assert.deepEqual(gatherPins(town, 19, RULES[0]), { groups: [], single: town.map((place) => place.id) });
  let before = 1;
  for (let zoom = 5; zoom <= 19; zoom++) {
    const marks = gatherPins(town, zoom, RULES[0]);
    const now = marks.groups.length + marks.single.length;
    assert.ok(now >= before, `zoom ${zoom} shows ${now} marks where zoom ${zoom - 1} showed ${before}`);
    before = now;
  }
});

test('pin groups: the selected place is never gathered, and what stands around it is gathered without it', () => {
  const zoom = 12;
  const places: Place[] = [{ id: 1, ...NEW_YORK }, { id: 2, ...NEW_YORK }, { id: 3, ...beside(NEW_YORK, zoom, 6, 3) }, { id: 4, ...beside(NEW_YORK, zoom, 300, 0) }];
  assert.deepEqual(gatherPins(places, zoom, RULES[0]).groups.map((group) => group.ids), [[1, 2, 3]]);
  const kept = gatherPins(places, zoom, { apart: 24, keep: 2 });
  assert.deepEqual(kept.groups.map((group) => group.ids), [[1, 3]]);
  assert.deepEqual(kept.single, [2, 4], 'the kept place stands by itself, at its place in the order');
  // With one other place beside it, that one is no group of one.
  assert.deepEqual(gatherPins(places.slice(0, 2), zoom, { apart: 24, keep: 1 }), { groups: [], single: [1, 2] });
  // A place that is not among them keeps nothing.
  assert.deepEqual(gatherPins(places, zoom, { apart: 24, keep: 99 }).single, [4]);
});

test('pin groups: places at one address, or a few metres apart, stay under one mark at the closest zoom, and anything further apart does not', () => {
  const closest = 19;
  const door = { id: 1, ...ZURICH };
  // At the closest zoom a pixel is some 20 centimetres at this latitude.
  const sameAddress: Place[] = [door, { id: 2, ...ZURICH }, { id: 3, ...ZURICH }];
  const nextDoor: Place[] = [door, { id: 2, ...beside(ZURICH, closest, 10, 4) }];
  const acrossTheStreet: Place[] = [door, { id: 2, ...beside(ZURICH, closest, 80, 0) }];
  for (const rule of RULES) {
    assert.equal(underOneMark(sameAddress, closest, rule), true);
    assert.equal(underOneMark(sameAddress, 3, rule), true);
    assert.equal(underOneMark(nextDoor, closest, rule), true);
    assert.equal(underOneMark(acrossTheStreet, closest, rule), false);
    assert.equal(underOneMark(acrossTheStreet, 12, rule), true, 'from further away they are one mark');
    // Two at one address and one across the street: the closest zoom parts them into a group and a pin.
    assert.equal(underOneMark([...sameAddress, acrossTheStreet[1]], closest, rule), false);
    assert.equal(underOneMark([door], closest, rule), false, 'one place is no group');
  }
  // Whether a group can be parted is asked of the group alone: a selection elsewhere changes nothing about it.
  assert.equal(underOneMark(sameAddress, closest, { apart: 24, keep: 1 }), true);
});

test('pin groups: the mark of a group grows with the digits of its number', () => {
  assert.deepEqual([2, 9, 10, 99, 100, 999].map(groupRadius), [14, 14, 16, 16, 18, 18]);
  assert.ok(groupRadius(2) > DOT_RADIUS, 'a group is larger than a dot');
});

test('pin groups: marks that stand close together share the room between them for a press, and no mark takes one beyond the half-way line', () => {
  const discs = [
    { x: 0, y: 0, radius: 9 },
    { x: 24, y: 0, radius: 9 },
    { x: 100, y: 0, radius: 14 },
    { x: 100, y: 60, radius: 16 },
  ];
  // 6 px between the two dots: 3 px each. 53 px between the second dot and the group: the dot's nearest is still the first dot.
  assert.deepEqual(pressReach(discs), [12, 12, 14 + 15, 16 + 15]);
  assert.deepEqual(pressReach([{ x: 5, y: 5, radius: 9 }]), [Infinity], 'a mark with nothing near it takes a press as far as the map lets it');
  // Marks that touch or lie on each other, as under a selected pin, still take a press where they are seen.
  assert.deepEqual(pressReach([{ x: 0, y: 0, radius: 9 }, { x: 10, y: 0, radius: 9 }]), [9, 9]);
  for (const seed of [7, 8]) {
    const places = world(seed, 250);
    for (const zoom of [5, 9, 13]) {
      const all = discsOf(places, zoom, gatherPins(places, zoom, RULES[1]));
      const reach = pressReach(all);
      for (let i = 0; i < all.length; i++) {
        // With a finger every mark takes a press on 32 pixels across at the least.
        assert.ok(reach[i] >= all[i].radius + 7, `a mark takes a press ${reach[i]} px from its middle`);
        for (let j = i + 1; j < all.length; j++) {
          const apart = Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y);
          assert.ok(Math.min(reach[i], 22) + Math.min(reach[j], 22) <= apart + 1e-6, `two marks ${apart.toFixed(1)} px apart take a press ${reach[i]} and ${reach[j]} px from their middles`);
        }
      }
    }
  }
});

test('pin groups: three hundred places are gathered in a blink, a thousand at one address too', () => {
  const places = world(21, 300);
  const started = performance.now();
  for (let zoom = 3; zoom <= 19; zoom++) gatherPins(places, zoom, RULES[0]);
  const each = (performance.now() - started) / 17;
  assert.ok(each < 25, `gathering 300 places took ${each.toFixed(1)} ms a zoom`);
  const oneDoor: Place[] = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, ...NEW_YORK }));
  const before = performance.now();
  const marks = gatherPins(oneDoor, 15, RULES[0]);
  assert.equal(marks.groups[0].ids.length, 1000);
  assert.ok(performance.now() - before < 50, `gathering 1000 places at one address took ${(performance.now() - before).toFixed(1)} ms`);
});
