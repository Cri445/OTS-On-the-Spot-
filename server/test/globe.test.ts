import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WELL_SEEN, angleBetween, boxAround, depthOf, facingMost, flatFrom, flatViewOf, flatWith, globeViewOf, joinSpots, onGlobe, placeAt, placeOnFlat, radiusAt, starsFor, stepTowards, turnedTo, viewBetween, wholeEarthZoom, worldOrder, wrapLng, zoomAtDepth, zoomOfRadius } from '../../src/lib/globe-math';
import { countryAt, placeName, theWorld } from '../../src/lib/globe-world';

/*
 * The arithmetic of the globe the map turns into when it is zoomed far out:
 * the hand-over between the flat map and the globe, where places are seen on
 * it, how a finger turns it, and which activities share a mark.
 */

const RAD = Math.PI / 180;
const BERLIN = { lat: 52.52, lng: 13.405 };
const ZURICH = { lat: 47.3769, lng: 8.5417 };
const LONDON = { lat: 51.5074, lng: -0.1278 };
const NEW_YORK = { lat: 40.7128, lng: -74.006 };
const SYDNEY = { lat: -33.8688, lng: 151.2093 };

/** How many pixels of the flat map one radian of Earth takes up at a latitude, measured along the parallel. */
const flatPixelsPerRadian = (zoom: number, lat: number) => (256 * 2 ** zoom) / (2 * Math.PI) / Math.cos(lat * RAD);

const close = (a: number, b: number, within: number, what: string) => assert.ok(Math.abs(a - b) <= within, `${what}: ${a} is not within ${within} of ${b}`);

test('globe: it takes over from the flat map at the same scale in the middle, at every latitude', () => {
  for (const lat of [0, 23.5, 40.7, 52.5, -33.9, 64, -70]) {
    for (const zoom of [3, 4, 5]) {
      const globe = globeViewOf({ lat, lng: 10, zoom });
      // In the middle of the disc one radian of Earth is one radius of the globe.
      close(radiusAt(globe.zoom), flatPixelsPerRadian(zoom, lat), 1e-6, `the radius of the globe that takes over from zoom ${zoom} at ${lat}°`);
      assert.deepEqual({ lat: globe.lat, lng: globe.lng }, { lat, lng: 10 }, 'the globe takes over at the same centre');
    }
  }
  // At the equator the two zooms are the same thing, and a globe that takes over there is 652 pixels in radius.
  close(globeViewOf({ lat: 0, lng: 0, zoom: 4 }).zoom, 4, 1e-12, 'the zoom of the globe at the equator');
  close(radiusAt(4), 651.9, 0.1, 'the radius at zoom 4');
  close(zoomOfRadius(radiusAt(2.75)), 2.75, 1e-12, 'radius and zoom undo each other');
});

test('globe: handing back to the flat map undoes the hand-over', () => {
  for (const flat of [{ ...BERLIN, zoom: 4 }, { ...SYDNEY, zoom: 3.4 }, { lat: 0, lng: -179.5, zoom: 5 }]) {
    const back = flatViewOf(globeViewOf(flat));
    close(back.zoom, flat.zoom, 1e-9, 'the zoom after the round trip');
    close(back.lat, flat.lat, 1e-9, 'the latitude after the round trip');
    close(back.lng, flat.lng, 1e-9, 'the longitude after the round trip');
  }
  // The flat map hands over longitudes beyond the date line when it has been moved round the world.
  assert.equal(globeViewOf({ lat: 10, lng: 370, zoom: 4 }).lng, 10);
  assert.equal(globeViewOf({ lat: 10, lng: -190, zoom: 4 }).lng, 170);
});

test('globe: towards the poles it stops following the stretch of the flat map', () => {
  const steep = globeViewOf({ lat: 80, lng: 0, zoom: 4 }).zoom;
  assert.equal(globeViewOf({ lat: 85, lng: 0, zoom: 4 }).zoom, steep, 'beyond 80° the globe is no larger than at 80°');
  assert.ok(Number.isFinite(globeViewOf({ lat: 90, lng: 0, zoom: 4 }).zoom), 'the pole itself has a finite globe');
});

test('globe: it takes over where a globe of the same scale still fills the map to its corners', () => {
  // The map of a phone, of a small phone, of a tablet held upright, of a laptop and of two monitors.
  const maps = [[390, 730], [360, 626], [768, 910], [838, 776], [998, 816], [1478, 1008], [2118, 1356]];
  for (const [width, height] of maps) {
    const from = flatFrom(width, height);
    const toCorner = Math.hypot(width, height) / 2;
    // The globe is smallest where it takes over at the equator; everywhere else the flat map is stretched and the globe larger.
    assert.ok(radiusAt(globeViewOf({ lat: 0, lng: 0, zoom: from }).zoom) >= toCorner, `on ${width}x${height} the globe that takes over at zoom ${from} leaves the corners bare`);
    assert.ok(radiusAt(from - 1) < toCorner, `on ${width}x${height} the globe could take over one zoom further out than ${from}`);
  }
  assert.equal(flatFrom(390, 730), 4, 'a phone');
  assert.equal(flatFrom(838, 776), 4, 'a laptop');
  assert.equal(flatFrom(1478, 1008), 5, 'a large monitor');
  // A map with no size yet, or an absurd one, still gets an answer the flat map can live with.
  assert.equal(flatFrom(0, 0), 3);
  assert.equal(flatFrom(20000, 12000), 6);
});

test('globe: the whole Earth fits the map with air around it, a zoom step or more beyond the hand-over', () => {
  for (const [width, height] of [[390, 730], [360, 626], [768, 910], [838, 776], [1478, 1008]]) {
    const radius = radiusAt(wholeEarthZoom(width, height));
    assert.ok(2 * radius <= 0.9 * Math.min(width, height), `on ${width}x${height} the globe is ${Math.round(2 * radius)} px across`);
    assert.ok(2 * radius >= 0.75 * Math.min(width, height), `on ${width}x${height} the globe is only ${Math.round(2 * radius)} px across`);
    const steps = flatFrom(width, height) - wholeEarthZoom(width, height);
    assert.ok(steps >= 1, `on ${width}x${height} there are only ${steps.toFixed(2)} zoom steps between the hand-over and the whole Earth`);
  }
});

test('globe: a place is seen where it is, and the far side is told from the near one', () => {
  const view = { lat: 20, lng: 30 };
  const middle = onGlobe(view, view);
  close(middle.x, 0, 1e-12, 'the middle, sideways');
  close(middle.y, 0, 1e-12, 'the middle, up and down');
  close(middle.facing, 1, 1e-12, 'the middle faces the viewer');
  // North is up and east is to the right.
  assert.ok(onGlobe(view, { lat: 30, lng: 30 }).y < 0, 'a place to the north is above the middle');
  assert.ok(onGlobe(view, { lat: 20, lng: 40 }).x > 0, 'a place to the east is right of the middle');
  // A quarter of the way round the Earth is the edge of the disc; beyond it is the far side.
  close(onGlobe({ lat: 0, lng: 0 }, { lat: 0, lng: 90 }).facing, 0, 1e-12, 'the edge of the disc');
  assert.ok(onGlobe({ lat: 0, lng: 0 }, { lat: 0, lng: 120 }).facing < 0, 'a third of the way round is on the far side');
  assert.ok(onGlobe(BERLIN, SYDNEY).facing < 0, 'Sydney is on the far side with Berlin in the middle');
  assert.ok(onGlobe(BERLIN, NEW_YORK).facing > 0, 'New York is on the near side with Berlin in the middle');
});

test('globe: the place under a point of the disc is the place that is seen there', () => {
  for (const view of [{ lat: 0, lng: 0 }, BERLIN, SYDNEY, { lat: 89, lng: -120 }, { lat: -60, lng: 179 }]) {
    for (const [x, y] of [[0, 0], [0.3, -0.2], [-0.7, 0.5], [0.05, 0.9], [-0.6, -0.75]]) {
      const place = placeAt(view, x, y);
      assert.ok(place, 'a point of the disc has a place');
      const seen = onGlobe(view, place);
      close(seen.x, x, 1e-9, `x of the place at ${x},${y} with ${JSON.stringify(view)} in the middle`);
      close(seen.y, y, 1e-9, `y of the place at ${x},${y} with ${JSON.stringify(view)} in the middle`);
      assert.ok(seen.facing > 0, 'it is on the near side');
    }
    assert.equal(placeAt(view, 0.8, 0.8), null, 'beside the disc there is no place');
  }
});

test('globe: the place a finger took hold of stays under the finger', () => {
  const views = [{ lat: 0, lng: 0 }, BERLIN, NEW_YORK, SYDNEY, { lat: 70, lng: 100 }, { lat: -45, lng: -170 }];
  const fingers = [[0, 0], [0.25, 0.1], [-0.4, -0.3], [0.1, 0.55], [-0.6, 0.2], [0.5, -0.5]];
  let exact = 0;
  for (const view of views) {
    for (const [fromX, fromY] of fingers) {
      const held = placeAt(view, fromX, fromY)!;
      let now = view;
      // The finger moves across the disc in small steps, as a drag does.
      for (const [toX, toY] of fingers) {
        for (let step = 1; step <= 8; step++) {
          const x = fromX + ((toX - fromX) * step) / 8;
          const y = fromY + ((toY - fromY) * step) / 8;
          const next = turnedTo(now, held, x, y);
          assert.ok(next.lat >= -90 && next.lat <= 90, `the globe was tipped over a pole: ${JSON.stringify(next)}`);
          assert.ok(next.lng >= -180 && next.lng < 180, `the longitude ran off: ${JSON.stringify(next)}`);
          const seen = onGlobe(next, held);
          // With north up, a place can never be seen further from the axis of the globe than its parallel is wide,
          // and the globe stops at a pole instead of tipping over it. Short of both, the place is under the finger.
          const withinReach = Math.abs(x) < Math.cos(held.lat * RAD) - 1e-9 && Math.abs(next.lat) < 90;
          if (withinReach) {
            close(seen.x, x, 1e-6, `x of the held place, dragged from ${fromX},${fromY} with ${JSON.stringify(view)} in the middle`);
            close(seen.y, y, 1e-6, `y of the held place, dragged from ${fromX},${fromY} with ${JSON.stringify(view)} in the middle`);
            exact++;
          } else {
            assert.ok(Math.abs(seen.x) <= Math.abs(x) + 1e-9, 'a place that cannot follow the finger all the way stops short of it, not beyond');
          }
          now = next;
        }
      }
    }
  }
  // Most of these drags are within reach: without them this check would have seen nothing.
  assert.ok(exact > 1000, `only ${exact} steps of the drags were within reach`);
});

test('globe: a drag turns it the way the finger goes, and by no more than the finger asks', () => {
  const view = { lat: 10, lng: 20 };
  const held = placeAt(view, 0, 0)!;
  const right = turnedTo(view, held, 0.2, 0);
  assert.ok(right.lng < view.lng, 'pulling the middle to the right brings what is west of it into the middle');
  close(right.lat, view.lat, 0.5, 'a pull to the side leaves the latitude alone, near enough');
  const down = turnedTo(view, held, 0, 0.2);
  assert.ok(down.lat > view.lat, 'pulling the middle down brings what is north of it into the middle');
  close(down.lng, view.lng, 1e-9, 'a pull straight down leaves the longitude alone');
  // A small move of the finger is a small turn of the globe.
  let now = { lat: 40, lng: 0 };
  const grabbed = placeAt(now, 0.1, -0.3)!;
  for (let step = 1; step <= 40; step++) {
    const next = turnedTo(now, grabbed, 0.1 + step * 0.005, -0.3 + step * 0.01);
    assert.ok(angleBetween(now, next) < 2 * RAD, `one small step of the finger turned the globe by ${(angleBetween(now, next) / RAD).toFixed(1)}°`);
    now = next;
  }
});

test('globe: seen from above a pole, a place beyond the pole can be held and pulled without the globe jumping', () => {
  // From 80° north the pole is 10° above the middle, and the place held lies 10° beyond it, on the other side of the Earth's axis.
  let now = { lat: 80, lng: 0 };
  const beyond = { lat: 80, lng: 180 };
  const start = onGlobe(now, beyond);
  assert.ok(start.facing > 0 && start.y < 0, 'the place beyond the pole is seen above the middle');
  for (let step = 1; step <= 30; step++) {
    const y = start.y + step * 0.004;
    const next = turnedTo(now, beyond, start.x, y);
    const seen = onGlobe(next, beyond);
    close(seen.y, y, 1e-6, 'the place beyond the pole follows the finger down');
    assert.ok(angleBetween(now, next) < 1 * RAD, `pulling it down by a hair turned the globe by ${(angleBetween(now, next) / RAD).toFixed(1)}°`);
    now = next;
  }
});

test('globe: it never flips upside down, whatever is asked of it', () => {
  let now = { lat: 60, lng: 0 };
  const held = placeAt(now, 0, 0)!;
  // Pull the middle far down, again and again: the north pole comes into the middle and the globe stops there.
  for (let pull = 0; pull < 30; pull++) {
    now = turnedTo(now, held, 0, 0.9);
    assert.ok(now.lat <= 90, `after ${pull + 1} pulls the latitude is ${now.lat}`);
    assert.ok(onGlobe(now, { lat: 90, lng: 0 }).y <= 1e-9, 'the north pole is never below the middle');
  }
  // A finger beside the disc pulls like one on its edge, and breaks nothing.
  const beside = turnedTo({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }, 3, -4);
  assert.ok(Number.isFinite(beside.lat) && Number.isFinite(beside.lng), 'a pull from beside the disc has an answer');
});

test('globe: the way from one view to another is the short way round', () => {
  const from = { lat: 10, lng: 170, zoom: 2 };
  const to = { lat: -10, lng: -170, zoom: 3 };
  const half = viewBetween(from, to, 0.5);
  assert.deepEqual({ lat: half.lat, lng: half.lng, zoom: half.zoom }, { lat: 0, lng: -180, zoom: 2.5 });
  assert.deepEqual(viewBetween(from, to, 0), from);
  assert.deepEqual(viewBetween(from, to, 1), to);
  assert.equal(wrapLng(540), -180);
  assert.equal(wrapLng(-181), 179);
});

test('globe: activities that would lie on one another share a mark, and every one of them is in exactly one', () => {
  const spots = [
    { id: 1, ...BERLIN },
    { id: 2, lat: BERLIN.lat + 0.02, lng: BERLIN.lng - 0.03 },
    { id: 3, ...ZURICH },
    { id: 4, ...LONDON },
    { id: 5, lat: LONDON.lat - 0.01, lng: LONDON.lng + 0.02 },
    { id: 6, ...NEW_YORK },
    { id: 7, ...SYDNEY },
  ];
  // Berlin and Zürich are 670 km apart, some 6° of the Earth; London and Zürich 780 km.
  const apart = joinSpots(spots, 2 * RAD);
  assert.deepEqual(apart.map((mark) => mark.ids), [[1, 2], [3], [4, 5], [6], [7]], 'from close up every city has its own mark');
  const together = joinSpots(spots, 9 * RAD);
  assert.deepEqual(together.map((mark) => mark.ids), [[1, 2, 3, 4, 5], [6], [7]], 'from far away the three European cities share one');
  for (const marks of [apart, together, joinSpots(spots, 0), joinSpots(spots, Math.PI)]) {
    assert.deepEqual(marks.flatMap((mark) => mark.ids).sort(), [1, 2, 3, 4, 5, 6, 7], 'every activity is in exactly one mark');
  }
  assert.equal(joinSpots(spots, Math.PI).length, 1, 'with the whole Earth within reach there is one mark');
  assert.deepEqual(joinSpots([], 1), []);
});

test('globe: a mark stands in the middle of what it stands for, and turning the globe does not regroup anything', () => {
  const pair = joinSpots([{ id: 1, lat: 0, lng: 10 }, { id: 2, lat: 0, lng: 14 }], 5 * RAD);
  assert.equal(pair.length, 1);
  close(pair[0].lat, 0, 1e-9, 'the latitude of the mark');
  close(pair[0].lng, 12, 1e-9, 'the longitude of the mark');
  // Across the date line the middle is on the date line, not on the other side of the world.
  const dateLine = joinSpots([{ id: 1, lat: -17, lng: 179 }, { id: 2, lat: -17, lng: -179 }], 5 * RAD);
  assert.equal(dateLine.length, 1);
  assert.ok(Math.abs(Math.abs(dateLine[0].lng) - 180) < 1e-6, `the mark of two places across the date line stands at ${dateLine[0].lng}°`);
  // A single spot is its own mark, exactly where it is.
  const alone = joinSpots([{ id: 9, ...SYDNEY }], 0.2);
  close(alone[0].lat, SYDNEY.lat, 1e-9, 'the latitude of a single spot');
  close(alone[0].lng, SYDNEY.lng, 1e-9, 'the longitude of a single spot');
  // The grouping takes no view: it cannot depend on how the globe is turned.
  assert.equal(joinSpots.length, 2);
});

test('globe: the box around some places is the smallest that holds them, across the date line too', () => {
  assert.equal(boxAround([]), null);
  const europe = boxAround([BERLIN, ZURICH, LONDON])!;
  close(europe.south, ZURICH.lat, 1e-9, 'the south of the box');
  close(europe.west, LONDON.lng, 1e-9, 'the west of the box');
  close(europe.north, BERLIN.lat, 1e-9, 'the north of the box');
  close(europe.east, BERLIN.lng, 1e-9, 'the east of the box');
  // Fiji and Samoa are neighbours across the date line: the box around them is 9° wide, not 351°.
  const box = boxAround([{ lat: -18, lng: 178 }, { lat: -14, lng: -173 }])!;
  assert.ok(box.east - box.west < 10 && box.east > box.west, `the box runs from ${box.west}° to ${box.east}°`);
});

test('globe: a place is called by its country, and a harbour town by the land it stands beside', () => {
  const places: [string, number, number, string | null][] = [
    ['Berlin', 52.52, 13.405, 'Germany'],
    ['Denver', 39.74, -104.99, 'United States'],
    ['Nairobi', -1.29, 36.82, 'Kenya'],
    // These stand on the coast, where a map of the world at this scale has rounded the land off.
    ['New York', 40.7128, -74.006, 'United States'],
    ['Sydney', -33.8688, 151.2093, 'Australia'],
    ['Rio de Janeiro', -22.9068, -43.1729, 'Brazil'],
    ['Lagos', 6.4541, 3.3947, 'Nigeria'],
    ['Mumbai', 19.076, 72.8777, 'India'],
    ['Cape Town', -33.9249, 18.4241, 'South Africa'],
    ['Tokyo', 35.6762, 139.6503, 'Japan'],
    ['Lisbon', 38.7223, -9.1393, 'Portugal'],
    ['Reykjavik', 64.1466, -21.9426, 'Iceland'],
    ['Auckland', -36.8509, 174.7645, 'New Zealand'],
    // Too small for the map, known by name all the same.
    ['Singapore', 1.3521, 103.8198, 'Singapore'],
    // The open sea belongs to nobody.
    ['the middle of the Pacific', -30, -130, null],
    ['the middle of the Atlantic', 30, -40, null],
  ];
  for (const [name, lat, lng, country] of places) assert.equal(countryAt({ lat, lng }), country, `the country of ${name}`);
  // The same place asked for again gets the same answer.
  assert.equal(countryAt({ lat: 52.52, lng: 13.405 }), 'Germany');
});

test('globe: a place in a city the app knows is called by that city, any other by its country', () => {
  const cities = [{ name: 'Berlin', ...BERLIN }, { name: 'London', ...LONDON }];
  assert.equal(placeName({ lat: BERLIN.lat + 0.05, lng: BERLIN.lng - 0.08 }, cities), 'Berlin');
  assert.equal(placeName({ lat: 53.55, lng: 9.99 }, cities), 'Germany', 'Hamburg is not Berlin');
  assert.equal(placeName(SYDNEY, cities), 'Australia');
  assert.equal(placeName({ lat: -30, lng: -130 }, cities), null);
});

test('globe: the map of the world it draws is whole, and no name is an abbreviation', () => {
  const world = theWorld();
  assert.ok(world.countries.length > 170, `${world.countries.length} countries`);
  assert.equal(world.countryNames.length, world.countries.length);
  for (const name of world.countryNames) {
    assert.ok(!/\./.test(name.text), `"${name.text}" is written out`);
    assert.ok(Number.isFinite(name.lat) && Number.isFinite(name.lng) && name.room > 0, `${name.text} has a place on the globe`);
  }
  // The largest come first, so they are the first to get their names written.
  assert.ok(world.countryNames[0].room >= world.countryNames[20].room);
  for (const large of ['Russia', 'Canada', 'China', 'Brazil', 'Australia', 'United States']) {
    assert.ok(world.countryNames.slice(0, 12).some((name) => name.text === large), `${large} is among the largest`);
  }
  // A name stands on its own country, also where the country has far-off islands or lies across the date line.
  for (const name of world.countryNames.slice(0, 40)) assert.equal(countryAt(name), name.text, `the name of ${name.text} stands in ${name.text}`);
  assert.ok(world.seaNames.length >= 5);
});

test('globe: at the hand-over the place under the pointer is the same on both maps, wherever the pointer is', () => {
  // Where a place is on a flat map, worked out from the definition of its projection: pixels right and down of the middle.
  const onFlat = (flat: { lat: number; lng: number; zoom: number }, place: { lat: number; lng: number }) => {
    const world = 256 * 2 ** flat.zoom;
    const north = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
    return { x: (wrapLng(place.lng - flat.lng) / 360) * world, y: (-(north(place.lat) - north(flat.lat)) / (2 * Math.PI)) * world };
  };
  for (const flat of [{ ...BERLIN, zoom: 4 }, { ...SYDNEY, zoom: 5 }, { lat: 0, lng: 179.5, zoom: 3 }, { lat: 68, lng: -150, zoom: 4 }]) {
    for (const [x, y] of [[0, 0], [150, -90], [-320, 240], [400, 380], [-10, -400]]) {
      const place = placeOnFlat(flat, x, y);
      const back = onFlat(flat, place);
      close(back.x, x, 1e-6, `x of the place under the pointer at ${x}, ${y} over ${flat.lat}, ${flat.lng}`);
      close(back.y, y, 1e-6, `y of the place under the pointer at ${x}, ${y} over ${flat.lat}, ${flat.lng}`);
      // And the flat map that takes over from the globe is the one that has the place under the pointer again.
      const taken = flatWith(place, x, y, flat.zoom);
      close(taken.lat, flat.lat, 1e-9, 'the latitude of the flat map that takes over');
      close(wrapLng(taken.lng - flat.lng), 0, 1e-9, 'the longitude of the flat map that takes over');
      assert.equal(taken.zoom, flat.zoom);
    }
  }
  // In the middle the two maps agree, so a hand-over about the middle is the plain one.
  const middle = flatWith(BERLIN, 0, 0, 4);
  close(middle.lat, BERLIN.lat, 1e-9, 'the latitude of a hand-over about the middle');
  close(middle.lng, BERLIN.lng, 1e-9, 'the longitude of a hand-over about the middle');
});

// ---- The list of the world ----

test('globe: the list of the world begins with what is featured and nearest to the middle of the globe, and no title follows itself', () => {
  let ids = 0;
  const on = (title: string, at: { lat: number; lng: number }, featured = false, startsAt = '2030-01-01T18:00:00.000Z') => ({ id: ++ids, title, ...at, featured, startsAt });
  const cities = [NEW_YORK, ZURICH, BERLIN, LONDON];
  const all = [
    // The server lists what is featured first and then the soonest: the same party in four cities comes four times in a row.
    ...cities.map((city) => on('Rooftop house party', city, true)),
    ...cities.map((city) => on('Board games', city, true)),
    on('Swim in Sydney', SYDNEY),
    ...[NEW_YORK, LONDON].map((city) => on('Morning run', city)),
    on('Walk in Paris', { lat: 48.86, lng: 2.35 }),
  ];
  const titles = (middle: { lat: number; lng: number }) => worldOrder(all, middle).map((one) => `${one.title} ${cities.indexOf(cities.find((city) => city.lat === one.lat)!)}`);

  const fromLondon = worldOrder(all, LONDON);
  assert.equal(fromLondon.length, all.length, 'the order leaves something out or names something twice');
  assert.deepEqual([...fromLondon].sort((a, b) => a.id - b.id), all, 'the order does not hold what the list held');
  assert.ok(fromLondon.slice(0, 8).every((one) => one.featured) && fromLondon.slice(8).every((one) => !one.featured), 'what is featured does not come first');
  for (const [i, one] of fromLondon.entries()) assert.ok(i === 0 || one.title !== fromLondon[i - 1].title, `"${one.title}" follows itself in the list of the world`);
  // Round the Earth from the middle of the globe: London's two, then those of the next city, and New York's last of what is featured.
  assert.deepEqual(titles(LONDON).slice(0, 4).map((line) => line.slice(-1)), ['3', '3', '1', '1'], 'seen from London, London and then Zürich, which is nearer than Berlin');
  assert.deepEqual(titles(LONDON).slice(6, 8).map((line) => line.slice(-1)), ['0', '0'], 'seen from London, New York is the last of what is featured');
  assert.deepEqual(titles(NEW_YORK).slice(0, 2).map((line) => line.slice(-1)), ['0', '0'], 'seen from New York, New York first');
  // After what is featured: the nearest first. From London that is London's run, then Paris; Sydney is the last.
  assert.deepEqual(fromLondon.slice(8, 10).map((one) => one.title), ['Morning run', 'Walk in Paris']);
  assert.equal(fromLondon[fromLondon.length - 1].title, 'Swim in Sydney');
  assert.equal(worldOrder(all, SYDNEY).find((one) => !one.featured)!.title, 'Swim in Sydney', 'seen from Sydney, the swim is the first that is not featured');

  // The same sample in one place only, twice: it cannot but follow itself, and nothing is lost.
  const twice = [on('Twin', BERLIN), on('Twin', BERLIN), on('Twin', BERLIN, true)];
  assert.deepEqual(worldOrder(twice, BERLIN).map((one) => one.featured), [true, false, false]);
  // Equally near: the sooner first.
  const sooner = [on('Late', BERLIN, false, '2030-01-02T18:00:00.000Z'), on('Early', BERLIN, false, '2030-01-01T08:00:00.000Z')];
  assert.deepEqual(worldOrder(sooner, ZURICH).map((one) => one.title), ['Early', 'Late']);
  assert.deepEqual(worldOrder([], BERLIN), []);
});

// ---- The keyboard on the marks ----

test('globe: an arrow key steps to the nearest mark that way, straight ahead before off to the side, and every mark is reached from every other', () => {
  //   0 . . 1 . . . 2
  //   . . . . . 3 . .
  //   4 . . . . . . .
  const marks: ([number, number] | null)[] = [[0, 0], [90, 0], [210, 0], [150, 30], [0, 60], null];
  assert.equal(stepTowards(marks, 0, 1, 0), 1, 'right of the first mark');
  assert.equal(stepTowards(marks, 1, 1, 0), 3, 'right of the second mark the one that is nearer, a little below');
  assert.equal(stepTowards(marks, 3, 1, 0), 2, 'right of the fourth mark');
  assert.equal(stepTowards(marks, 2, 1, 0), -1, 'right of the last mark in the row there is nothing');
  assert.equal(stepTowards(marks, 0, 0, 1), 4, 'below the first mark');
  assert.equal(stepTowards(marks, 4, 0, -1), 0, 'above the fifth mark');
  assert.equal(stepTowards(marks, 0, 0, -1), -1, 'above the first mark there is nothing');
  assert.equal(stepTowards(marks, 2, -1, 0), 3, 'left of the third mark');
  // A mark that lies more beside the way than along it is not that way: it is up or down from there.
  assert.equal(stepTowards([[0, 0], [20, 80]], 0, 1, 0), -1, 'a mark far below and a little to the right is not to the right');
  assert.equal(stepTowards([[0, 0], [20, 80]], 0, 0, 1), 1, 'a mark far below and a little to the right is below');
  // Straight ahead counts for more than near: of one 100 pixels ahead and one 60 ahead and 50 to the side, the first.
  assert.equal(stepTowards([[0, 0], [100, 0], [60, 50]], 0, 1, 0), 1, 'a mark straight ahead before a nearer one off to the side');
  // One that does not show is never stepped to, and nothing is stepped to from it.
  assert.equal(stepTowards([[0, 0], null, [50, 0]], 0, 1, 0), 2, 'a mark that does not show lies in between');
  assert.equal(stepTowards(marks, 5, 1, 0), -1, 'from a mark that does not show');

  // However the marks lie on the disc, the arrow keys lead from each of them to all the others.
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 150; round++) {
    const points: [number, number][] = [];
    for (const wanted = 2 + Math.floor(random() * 45); points.length < wanted; ) {
      const [x, y] = [random() * 600 - 300, random() * 600 - 300];
      if (Math.hypot(x, y) < 300 && points.every((other) => Math.hypot(other[0] - x, other[1] - y) > 20)) points.push([x, y]);
    }
    for (let start = 0; start < points.length; start++) {
      const reached = new Set([start]);
      for (const queue = [start]; queue.length; ) {
        const from = queue.shift()!;
        for (const [right, down] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const to = stepTowards(points, from, right, down);
          if (to >= 0 && !reached.has(to)) queue.push(to), reached.add(to);
        }
      }
      assert.equal(reached.size, points.length, `of ${points.length} marks the arrow keys reach ${reached.size} from the one at ${points[start]}`);
    }
  }
});

// ---- Turning to what was found ----

test('globe: to see what was found it turns to where most of it is, and of two such places to the nearer one', () => {
  assert.equal(facingMost(BERLIN, []), null, 'with nothing found there is nowhere to turn to');
  // One place on the far side: that place, in the middle of the disc.
  const one = facingMost(NEW_YORK, [SYDNEY])!;
  close(angleBetween(one, SYDNEY), 0, 1e-9, 'the turn to the only place that was found');
  // Three places in Europe and one in Australia: the middle of the three, which leaves the fourth on the far side.
  const europe = facingMost(SYDNEY, [SYDNEY, BERLIN, ZURICH, LONDON])!;
  for (const place of [BERLIN, ZURICH, LONDON]) assert.ok(onGlobe(europe, place).facing > 0.98, `a place in Europe faces the view on most of what was found by ${onGlobe(europe, place).facing}`);
  assert.ok(onGlobe(europe, SYDNEY).facing < 0, 'Sydney is seen from the middle of Europe');
  // As much here as there: the one the globe turns least for.
  close(angleBetween(facingMost({ lat: -20, lng: 130 }, [BERLIN, SYDNEY])!, SYDNEY), 0, 1e-9, 'the turn from Australia to one place in Berlin and one in Sydney');
  close(angleBetween(facingMost({ lat: 45, lng: 5 }, [BERLIN, SYDNEY])!, BERLIN), 0, 1e-9, 'the turn from France to one place in Berlin and one in Sydney');
  // Whatever was found and wherever the globe looks, the place it turns to shows something of it well, and never less than any one place has around it.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 40; round++) {
    const places = Array.from({ length: 1 + Math.floor(random() * 30) }, () => ({ lat: Math.asin(random() * 2 - 1) / RAD, lng: random() * 360 - 180 }));
    const to = facingMost({ lat: random() * 160 - 80, lng: random() * 360 - 180 }, places)!;
    const seen = places.filter((place) => onGlobe(to, place).facing >= WELL_SEEN).length;
    assert.ok(seen >= 1, `of ${places.length} places none is seen well from ${to.lat}, ${to.lng}`);
    assert.ok(Number.isFinite(to.lat) && Math.abs(to.lat) <= 90 && Math.abs(to.lng) <= 180, `a turn to ${to.lat}, ${to.lng}`);
  }
});

// ---- A map that changes its size ----

test('globe: on a map of another size it is as far in as it was, so the whole Earth fits again and the hand-over stays the hand-over', () => {
  const ends = (width: number, height: number, lat: number) => ({ whole: wholeEarthZoom(width, height), ceiling: globeViewOf({ lat, lng: 0, zoom: flatFrom(width, height) }).zoom });
  // A phone that is turned, a window that is made narrow, and one that is made as large as a monitor.
  for (const [from, to] of [[[390, 730], [844, 276]], [[838, 716], [458, 516]], [[838, 716], [1478, 996]], [[360, 626], [360, 626]]]) {
    for (const lat of [0, 40.7, -33.9, 64]) {
      const [before, after] = [ends(from[0], from[1], lat), ends(to[0], to[1], lat)];
      const refit = (zoom: number) => zoomAtDepth(depthOf(zoom, before.whole, before.ceiling), after.whole, after.ceiling);
      close(refit(before.whole), after.whole, 1e-9, `the whole Earth on a map of ${from} seen on one of ${to}`);
      close(radiusAt(refit(before.whole)), 0.42 * Math.min(to[0], to[1]), 1e-6, `the radius of a whole Earth on a map of ${to}`);
      close(refit(before.ceiling), after.ceiling, 1e-9, `the hand-over on a map of ${from} seen on one of ${to}`);
      // In between it stays in between, and what was closer stays closer.
      let last = -Infinity;
      for (let share = 0; share <= 1; share += 0.125) {
        const zoom = refit(before.whole + share * (before.ceiling - before.whole));
        assert.ok(zoom >= after.whole - 1e-9 && zoom <= after.ceiling + 1e-9 && zoom > last, `a globe ${share} of the way in is at zoom ${zoom} on a map of ${to}, between ${after.whole} and ${after.ceiling}`);
        last = zoom;
      }
    }
  }
  // On a map of the same size nothing changes.
  const same = ends(838, 716, 52.5);
  close(zoomAtDepth(depthOf(2.9, same.whole, same.ceiling), same.whole, same.ceiling), 2.9, 1e-12, 'a globe on a map that kept its size');
});

// ---- The stars around the Earth ----

test('globe: the stars are the same on every visit, sparse, of a few sizes, and stay where they are when the map grows', () => {
  const phone = starsFor(390, 730);
  assert.deepEqual(starsFor(390, 730), phone, 'asked for twice, the sky of one size of map is not the same sky');
  // Sparse: about one star to a patch of 70 by 70 pixels, on a phone and on a large screen alike.
  for (const [width, height] of [[360, 626], [390, 730], [838, 716], [1478, 996]]) {
    const stars = starsFor(width, height);
    const each = (width * height) / stars.length;
    assert.ok(each > 55 * 55 && each < 110 * 110, `a map of ${width}x${height} has ${stars.length} stars, one to every ${Math.round(Math.sqrt(each))} pixels squared`);
    for (const star of stars) {
      assert.ok(Math.abs(star.x) <= width / 2 && Math.abs(star.y) <= height / 2, `a star lies beside the map at ${star.x}, ${star.y}`);
      assert.ok(star.radius >= 0.5 && star.radius <= 1.7 && star.light > 0.2 && star.light <= 1, `a star of radius ${star.radius} and light ${star.light}`);
    }
    // A few sizes and brightnesses: most are faint, a few are bright and have a halo, and no size is the only one.
    const bright = stars.filter((star) => star.halo > 0);
    const faint = stars.filter((star) => star.light < 0.53);
    assert.ok(faint.length > stars.length * 0.4, `only ${faint.length} of ${stars.length} stars are faint`);
    if (stars.length > 60) assert.ok(bright.length >= 2 && bright.length < stars.length * 0.2, `${bright.length} of ${stars.length} stars are bright`);
    // No two stars touch.
    for (const [i, one] of stars.entries()) {
      for (const other of stars.slice(i + 1)) assert.ok(Math.hypot(one.x - other.x, one.y - other.y) > 6, 'two stars lie on each other');
    }
  }
  // Counted from the middle of the map: a larger map shows the same stars with more sky around them.
  const large = starsFor(1478, 996);
  for (const star of phone) assert.ok(large.some((other) => other.x === star.x && other.y === star.y && other.light === star.light), 'a star of the small map is not on the large one');
});

test('globe: no star is made for what the Earth always covers', () => {
  const all = starsFor(838, 716);
  const around = starsFor(838, 716, 230);
  assert.ok(around.length < all.length && around.length > 0, `${around.length} of ${all.length} stars are left around an Earth of 230 pixels`);
  for (const star of around) assert.ok(Math.hypot(star.x, star.y) >= 230, `a star is made ${Math.hypot(star.x, star.y).toFixed(0)} pixels from the middle, behind the Earth`);
  // And those that are left are the same stars as without the Earth.
  for (const star of around) assert.ok(all.some((other) => other.x === star.x && other.y === star.y), 'leaving out what is covered moved a star');
});
