/*
 * What the browser checks need to know about the globe the Explore map turns
 * into when it is zoomed far out: how it is turned, where its marks are, what
 * the flat map under it shows, and the arithmetic to say where a place on
 * Earth ought to be seen. The arithmetic is written out again here on purpose:
 * a check that used the app's own (src/lib/globe-math.ts) would agree with any
 * mistake in it. Used by demo-smoke.cjs and ui-check.cjs.
 */

const RAD = Math.PI / 180;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const wrap = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;

/** The entry of the city picker that shows the whole world. */
const WHOLE_WORLD = 'the-whole-world';
/** One press of a zoom button or key of the globe changes its zoom by this much. */
const GLOBE_STEP = 0.5;
/** The share of the shorter side of the map the whole Earth takes up. */
const WHOLE_EARTH_SHARE = 0.84;
/** A mark shows while its place faces the viewer more squarely than this (BEHIND in src/lib/globe-math.ts). */
const FACES_FROM = 0.06;

/** The radius of the globe, in pixels, at a zoom: the one at which the equator is as long as the flat map of that zoom is wide. */
const radiusAtZoom = (zoom) => (256 * 2 ** zoom) / (2 * Math.PI);

/**
 * The furthest zoom of the flat map on a map of this size. One step further out the globe takes over: it is the
 * first zoom at which a globe of the same scale would no longer reach into the corners of the map.
 */
function flatFromFor(width, height) {
  const toCorner = Math.hypot(width, height) / 2;
  return Math.min(6, Math.max(3, Math.ceil(Math.log2((toCorner * 2 * Math.PI) / 256))));
}

/** The zoom of the globe at which it is as large, in its middle, as the flat map of a zoom is at that latitude. */
const globeZoomFor = (flatZoom, lat) => flatZoom - Math.log2(Math.cos(Math.min(80, Math.abs(lat)) * RAD));

/** Where a place is seen on a globe, north up: pixels right and down of the middle of the disc, and how squarely it faces the viewer (below 0: the far side). */
function seenAt(view, place) {
  const [phi, phi0, turn] = [place.lat * RAD, view.lat * RAD, (place.lng - view.lng) * RAD];
  const right = Math.cos(phi) * Math.sin(turn);
  const up = Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(turn);
  const facing = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(turn);
  return { x: right * view.radius, y: -up * view.radius, facing };
}

/** The place seen at a point of the globe, given in pixels right and down of the middle of the disc. Nothing beside the disc. */
function placeSeenAt(view, x, y) {
  const [right, up] = [x / view.radius, -y / view.radius];
  const out = Math.hypot(right, up);
  if (out >= 1) return null;
  const towards = Math.sqrt(1 - out * out);
  const phi0 = view.lat * RAD;
  // The point on the ball, in the frame of the viewer, turned back by the latitude and then the longitude of the view.
  const lat = Math.asin(up * Math.cos(phi0) + towards * Math.sin(phi0));
  const lng = view.lng * RAD + Math.atan2(right, towards * Math.cos(phi0) - up * Math.sin(phi0));
  return { lat: lat / RAD, lng: wrap(lng / RAD) };
}

/** Where a place is on the flat map: pixels right and down of its middle. */
function seenOnFlat(view, place) {
  const world = 256 * 2 ** view.zoom;
  const y = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
  return { x: (wrap(place.lng - view.lng) / 360) * world, y: (-(y(place.lat) - y(view.lat)) / (2 * Math.PI)) * world };
}

/** The place at a point of the flat map, given in pixels right and down of its middle. */
function placeOnFlat(view, x, y) {
  const world = 256 * 2 ** view.zoom;
  const middle = Math.log(Math.tan(Math.PI / 4 + (view.lat * RAD) / 2));
  const lat = (2 * Math.atan(Math.exp(middle - (y / world) * 2 * Math.PI)) - Math.PI / 2) / RAD;
  return { lat, lng: wrap(view.lng + (x / world) * 360) };
}

function kmBetween(a, b) {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lng - a.lng) * RAD) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The point on Earth in the middle of some places: the one that faces all of them best. */
function middleOf(places) {
  const sum = [0, 0, 0];
  for (const place of places) {
    sum[0] += Math.cos(place.lat * RAD) * Math.cos(place.lng * RAD);
    sum[1] += Math.cos(place.lat * RAD) * Math.sin(place.lng * RAD);
    sum[2] += Math.sin(place.lat * RAD);
  }
  const length = Math.hypot(...sum);
  return { lat: Math.asin(sum[2] / length) / RAD, lng: Math.atan2(sum[1], sum[0]) / RAD };
}

/**
 * The globe in a page or frame as it is right now, or nothing while the flat map is up: how it is turned, how
 * large it is, where its box is, and every mark with the activities it stands for, whether it shows, what it is
 * announced as, the number written on it and where its middle is on screen.
 */
function globeNow(scope) {
  return scope.locator('body').evaluate(() => {
    const globe = document.querySelector('.explore__map .globe:not(.is-leaving)');
    if (!globe) return null;
    const box = globe.getBoundingClientRect();
    const data = globe.dataset;
    return {
      lat: Number(data.lat),
      lng: Number(data.lng),
      zoom: Number(data.zoom),
      radius: Number(data.radius),
      flatFrom: Number(data.flatFrom),
      rest: data.rest === 'true',
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      // The middle of the disc is the middle of the box.
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      marks: [...globe.querySelectorAll('.globe__mark')].map((mark) => {
        const at = mark.getBoundingClientRect();
        return {
          ids: mark.dataset.ids.split(' ').map(Number),
          lat: Number(mark.dataset.lat),
          lng: Number(mark.dataset.lng),
          shows: !mark.hidden,
          name: mark.getAttribute('aria-label'),
          number: mark.querySelector('b')?.textContent ?? null,
          x: at.left + at.width / 2,
          y: at.top + at.height / 2,
        };
      }),
    };
  });
}

/** Wait until the globe is up and has stopped moving, and answer what it shows then. */
async function globeAtRest(scope, timeout = 15_000) {
  await scope.locator('.explore__map .globe:not(.is-leaving)').waitFor({ timeout });
  let last = null;
  let now = null;
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(120)) {
    now = await globeNow(scope);
    const still = now && last && now.rest && last.rest && now.lat === last.lat && now.lng === last.lng && now.zoom === last.zoom && now.marks.length === last.marks.length;
    if (still) return now;
    last = now;
  }
  throw new Error(`the globe did not come to rest: ${JSON.stringify(now && { ...now, marks: now.marks.length })}`);
}

/**
 * The flat map in a page or frame: its middle and its zoom, which Leaflet writes onto a hidden element once a
 * move has ended, its box, and whether it is out of sight and out of reach, as it is under the globe.
 */
function flatNow(scope) {
  return scope.locator('body').evaluate(() => {
    const map = document.querySelector('.explore__map .map-canvas');
    const found = /translate3d\(([-+\d.e]+)px, ([-+\d.e]+)px, 0(?:px)?\) scale\(([-+\d.e]+)\)/.exec(map?.querySelector('.leaflet-proxy')?.style.transform ?? '');
    if (!found) return null;
    const zoom = Math.log2(Number(found[3])) + 1;
    const world = 256 * 2 ** zoom;
    const box = map.getBoundingClientRect();
    return {
      zoom,
      lng: (Number(found[1]) / world) * 360 - 180,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * Number(found[2])) / world))) * 180) / Math.PI,
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      hidden: getComputedStyle(map).visibility === 'hidden',
      inert: Boolean(map.inert),
      // What the map library put on its own element, and how far anything sticks out of the frame around the map.
      dress: [...map.classList].filter((name) => name.startsWith('leaflet-')).sort().join(' '),
      spill: Math.max(map.parentElement.scrollWidth - map.parentElement.clientWidth, map.parentElement.scrollHeight - map.parentElement.clientHeight),
      slid: Math.abs(map.parentElement.scrollLeft) + Math.abs(map.parentElement.scrollTop),
    };
  });
}

/** Wait until the globe has gone and the flat map has stopped moving, and answer where it is then. */
async function flatAtRest(scope, timeout = 15_000) {
  await scope.locator('.explore__map .globe').waitFor({ state: 'detached', timeout });
  let last = '';
  let now = null;
  let quiet = 0;
  for (const until = Date.now() + timeout; Date.now() < until && quiet < 3; await sleep(150)) {
    now = await flatNow(scope);
    const said = JSON.stringify(now);
    quiet = now && said === last ? quiet + 1 : 0;
    last = said;
  }
  if (quiet < 3) throw new Error(`the flat map did not come to rest: ${last}`);
  // The map that comes back is the map that went: still dressed by its library, which is what keeps its tiles inside its frame.
  if (!/\bleaflet-container\b/.test(now.dress)) throw new Error(`the flat map came back from under the globe without what the map library had put on it: "${now.dress}"`);
  if (now.spill > 0 || now.slid > 0) throw new Error(`after the globe the flat map sticks ${now.spill} px out of its frame, which has slid by ${now.slid} px`);
  return now;
}

/**
 * What the globe's canvas shows around some places: for each, 'land', 'water' or 'neither' by what most of the
 * ground around the point is, or nothing where the place is not on the canvas. Land is a white with a little
 * blue in it and water is a blue with far more green than red in it. The light on the globe adds white and its
 * shade adds dark blues to both alike, so however light or dark a spot is, how much more green than red it has
 * still tells the two apart: next to none on land (a little in the shade), some 30 to 66 of 255 at sea.
 */
function groundAt(scope, points) {
  return scope.locator('body').evaluate((body, points) => {
    const canvas = body.querySelector('.explore__map .globe__canvas');
    if (!canvas) return points.map(() => null);
    const ratio = canvas.width / canvas.getBoundingClientRect().width;
    const ctx = canvas.getContext('2d');
    /** What most of a small square is. */
    const square = (x, y) => {
      const half = 3;
      const [left, top] = [Math.round(x * ratio) - half, Math.round(y * ratio) - half];
      if (left < 0 || top < 0 || left + 2 * half >= canvas.width || top + 2 * half >= canvas.height) return null;
      const { data } = ctx.getImageData(left, top, 2 * half + 1, 2 * half + 1);
      const votes = { land: 0, water: 0, neither: 0 };
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
        if (a < 200) votes.neither++;
        else if (g - r > 24 && b > g) votes.water++;
        else if (g - r <= 18 && b >= r) votes.land++;
        else votes.neither++;
      }
      return Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
    };
    // Five squares around the point, in two rows and the middle: a name written across it covers two of them at most.
    const around = [[0, 0], [-10, -16], [10, -16], [-10, 16], [10, 16]];
    return points.map(({ x, y }) => {
      const seen = around.map(([dx, dy]) => square(x + dx, y + dy));
      if (seen.includes(null)) return null;
      const votes = { land: 0, water: 0, neither: 0 };
      for (const ground of seen) votes[ground]++;
      return Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
    });
  }, points);
}

/** Places that are plainly land or plainly open water on any map of the world, far from every coast and all over the Earth. */
const KNOWN_GROUND = [
  { name: 'the Sahara', lat: 21, lng: 12, ground: 'land' },
  { name: 'the Congo basin', lat: -3, lng: 22, ground: 'land' },
  { name: 'the Kalahari', lat: -23, lng: 22, ground: 'land' },
  { name: 'Arabia', lat: 23, lng: 46, ground: 'land' },
  { name: 'Siberia', lat: 64, lng: 105, ground: 'land' },
  { name: 'the Kazakh steppe', lat: 49, lng: 68, ground: 'land' },
  { name: 'the Tibetan plateau', lat: 34, lng: 88, ground: 'land' },
  { name: 'the Canadian shield', lat: 57, lng: -105, ground: 'land' },
  { name: 'the Great Plains', lat: 41, lng: -100, ground: 'land' },
  { name: 'the Amazon basin', lat: -7, lng: -63, ground: 'land' },
  { name: 'the Brazilian highlands', lat: -14, lng: -48, ground: 'land' },
  { name: 'the Australian outback', lat: -26, lng: 131, ground: 'land' },
  { name: 'Greenland', lat: 73, lng: -41, ground: 'land' },
  { name: 'Antarctica', lat: -80, lng: 60, ground: 'land' },
  { name: 'the North Atlantic', lat: 42, lng: -38, ground: 'water' },
  { name: 'the tropical Atlantic', lat: 8, lng: -32, ground: 'water' },
  { name: 'the South Atlantic', lat: -36, lng: -20, ground: 'water' },
  { name: 'the North Pacific', lat: 40, lng: -150, ground: 'water' },
  { name: 'the Pacific at the equator', lat: 2, lng: -125, ground: 'water' },
  { name: 'the western Pacific', lat: 20, lng: 160, ground: 'water' },
  { name: 'the South Pacific', lat: -42, lng: -110, ground: 'water' },
  { name: 'the Indian Ocean', lat: -14, lng: 78, ground: 'water' },
  { name: 'the southern Indian Ocean', lat: -40, lng: 90, ground: 'water' },
  { name: 'the Southern Ocean', lat: -58, lng: -150, ground: 'water' },
  { name: 'the Arctic Ocean', lat: 86, lng: 170, ground: 'water' },
];

/**
 * Holds the picture on the globe's canvas against the map of the world: every known place that faces the viewer
 * squarely and is on the canvas has to show the ground it really is. Answers what was wrong, and how many places
 * of each ground were looked at.
 */
async function groundAgrees(scope, view) {
  // Squarely enough that neither the shade nor the slant of the ground changes what colour it is.
  const facing = KNOWN_GROUND.map((place) => ({ ...place, seen: seenAt(view, place) })).filter((place) => place.seen.facing > 0.6);
  const shown = await groundAt(scope, facing.map((place) => ({ x: view.box.width / 2 + place.seen.x, y: view.box.height / 2 + place.seen.y })));
  const looked = facing.map((place, i) => ({ ...place, shown: shown[i] })).filter((place) => place.shown !== null);
  return {
    wrong: looked.filter((place) => place.shown !== place.ground).map((place) => `${place.name} is drawn as ${place.shown}`),
    land: looked.filter((place) => place.ground === 'land').length,
    water: looked.filter((place) => place.ground === 'water').length,
  };
}

/**
 * The field of stars around the Earth as it is painted right now, or nothing while the flat map is up: how many
 * of its pixels are lit, how many of those lie beside the Earth, how many of them are bright and how many faint,
 * how many lie where the Earth should cover them and is not solid, and a number that changes when any pixel does.
 */
function skyNow(scope) {
  return scope.locator('body').evaluate((body) => {
    const globe = body.querySelector('.explore__map .globe:not(.is-leaving)');
    const sky = globe?.querySelector('.globe__stars');
    const earth = globe?.querySelector('.globe__canvas');
    if (!sky || !earth || !sky.width) return null;
    const box = earth.getBoundingClientRect();
    const radius = Number(globe.dataset.radius);
    const [cx, cy] = [box.width / 2, box.height / 2];
    const fine = sky.width / box.width;
    const stars = sky.getContext('2d').getImageData(0, 0, sky.width, sky.height).data;
    const ground = earth.getContext('2d').getImageData(0, 0, earth.width, earth.height).data;
    const solidAt = (x, y) => ground[(Math.min(earth.height - 1, Math.floor((y * earth.height) / box.height)) * earth.width + Math.min(earth.width - 1, Math.floor((x * earth.width) / box.width))) * 4 + 3] === 255;
    const seen = { stars: Number(sky.dataset.stars), lit: 0, beside: 0, bright: 0, faint: 0, uncovered: 0, sky: 0, mark: 2166136261, width: sky.width, height: sky.height };
    for (let row = 0; row < sky.height; row++) {
      for (let column = 0; column < sky.width; column++) {
        const light = stars[(row * sky.width + column) * 4 + 3];
        seen.mark = Math.imul(seen.mark ^ light, 16777619) >>> 0;
        const [x, y] = [(column + 0.5) / fine, (row + 0.5) / fine];
        const out = Math.hypot(x - cx, y - cy) - radius;
        if (out > 2) seen.sky++;
        if (!light) continue;
        seen.lit++;
        if (out > 2) {
          seen.beside++;
          if (light > 190) seen.bright++;
          else if (light < 110) seen.faint++;
        } else if (out < -2 && !solidAt(x, y)) seen.uncovered++;
      }
    }
    // The stars lie under the Earth: their canvas comes first, and neither has a place in the stack of its own.
    seen.under = Boolean(sky.compareDocumentPosition(earth) & Node.DOCUMENT_POSITION_FOLLOWING) && getComputedStyle(sky).zIndex === 'auto' && getComputedStyle(earth).zIndex === 'auto';
    return seen;
  });
}

module.exports = {
  FACES_FROM,
  GLOBE_STEP,
  WHOLE_EARTH_SHARE,
  WHOLE_WORLD,
  flatAtRest,
  flatFromFor,
  flatNow,
  globeAtRest,
  globeNow,
  globeZoomFor,
  groundAgrees,
  kmBetween,
  middleOf,
  placeOnFlat,
  placeSeenAt,
  radiusAtZoom,
  seenAt,
  seenOnFlat,
  skyNow,
};
