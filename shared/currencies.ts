/*
 * The currency follows the address: which country a point on the map lies in,
 * and what money is used there. It works without asking anybody, on the
 * server and in the browser demo alike, from the country outlines in
 * country-shapes.ts.
 *
 * How exact it is. The outlines are Natural Earth's at 1:10 million, thinned
 * to about 300 m along land borders (see scripts/build-countries.cjs). The
 * source itself is off by up to a kilometre in places, so within a kilometre
 * or so of a border the answer can be the neighbour. Away from borders it is
 * right. Where the address search has named the country, the server takes
 * that word for it as long as these outlines put the point in or near that
 * country (see `placeAt`).
 *
 * The outlines are some 310 kB of text, so only the server side imports this file.
 * The web app asks GET /api/place, and takes what it needs to write and
 * compare amounts from money.ts.
 */
import { COUNTRY_SHAPES, SHAPES_ALPHABET } from './country-shapes';
import { currencyOfCountry } from './money';

export * from './money';

/** A pin outside every outline, up to this far, is given to the nearest country: outlines are simplified, and harbours, piers and small islands fall off them. */
const NEAREST_KM = 30;
/** How far from a country a point may lie for the address search's word to be taken that it is in that country. */
const HINT_KM = 10;
/** The currency of the open sea, and of any place without a country, unless the caller names another. */
const DEFAULT_CURRENCY = 'USD';

const KM_PER_DEGREE = 111.32;

interface Line {
  /** x0, y0, x1, y1, ... in steps: a step is 1/steps of a degree, x east and y north. */
  points: Int32Array;
  west: number;
  south: number;
  east: number;
  north: number;
}

interface Country {
  code: string;
  lines: Line[];
  west: number;
  south: number;
  east: number;
  north: number;
}

interface Shapes {
  steps: number;
  countries: Country[];
  byCode: Map<string, Country>;
}

/** Unpack country-shapes.ts. The layout is written down where it is packed: scripts/build-countries.cjs. */
function unpack(): Shapes {
  // Five characters of the alphabet are four bytes.
  const digit = new Uint8Array(128);
  for (let i = 0; i < SHAPES_ALPHABET.length; i++) digit[SHAPES_ALPHABET.charCodeAt(i)] = i;
  const bytes = new Uint8Array((COUNTRY_SHAPES.length / 5) * 4);
  for (let i = 0, o = 0; i < COUNTRY_SHAPES.length; i += 5) {
    let group = 0;
    for (let k = 0; k < 5; k++) group = group * 85 + digit[COUNTRY_SHAPES.charCodeAt(i + k)];
    bytes[o++] = group / 16777216;
    bytes[o++] = group / 65536;
    bytes[o++] = group / 256;
    bytes[o++] = group;
  }
  let at = 0;
  const next = (): number => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 128;
    }
  };
  const signed = (): number => {
    const n = next();
    return n % 2 ? -(n + 1) / 2 : n / 2;
  };

  if (next() !== 1) throw new Error('country-shapes.ts is not in the layout this code reads.');
  const steps = next();
  const listed = Array.from({ length: next() }, () => {
    const code = String.fromCharCode(bytes[at], bytes[at + 1]);
    at += 2;
    let index = 0;
    const own = Array.from({ length: next() }, (_, n) => (index = n === 0 ? next() : index + next()));
    return { code, own };
  });
  const lines = Array.from({ length: next() }, (): Line => {
    const count = next();
    const points = new Int32Array(count * 2);
    const box = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
    let x = 0;
    let y = 0;
    for (let n = 0; n < count; n++) {
      x += signed();
      y += signed();
      points[n * 2] = x;
      points[n * 2 + 1] = y;
      box.west = Math.min(box.west, x);
      box.east = Math.max(box.east, x);
      box.south = Math.min(box.south, y);
      box.north = Math.max(box.north, y);
    }
    return { points, ...box };
  });
  const countries = listed.map(({ code, own }): Country => {
    const mine = own.map((i) => lines[i]);
    return {
      code,
      lines: mine,
      west: Math.min(...mine.map((l) => l.west)),
      south: Math.min(...mine.map((l) => l.south)),
      east: Math.max(...mine.map((l) => l.east)),
      north: Math.max(...mine.map((l) => l.north)),
    };
  });
  return { steps, countries, byCode: new Map(countries.map((c) => [c.code, c])) };
}

let unpacked: Shapes | undefined;
const shapes = (): Shapes => (unpacked ??= unpack());

/**
 * Is the point inside the country? A line east from the point crosses the
 * outline an odd number of times if it is. The outline's lines need not be in
 * any order for that, and a hole (Lesotho in South Africa) counts itself out.
 */
function contains(country: Country, x: number, y: number): boolean {
  if (x < country.west || x > country.east || y < country.south || y > country.north) return false;
  let inside = false;
  for (const line of country.lines) {
    if (y < line.south || y > line.north || x > line.east) continue;
    const p = line.points;
    for (let i = 2; i < p.length; i += 2) {
      const y1 = p[i - 1];
      const y2 = p[i + 1];
      if (y1 > y === y2 > y) continue;
      const x1 = p[i - 2];
      if (x < x1 + ((y - y1) * (p[i] - x1)) / (y2 - y1)) inside = !inside;
    }
  }
  return inside;
}

/** How far the point is from the country's outline, in km, as long as that is under `limit`. Infinity beyond. */
function kmToOutline(country: Country, x: number, y: number, limit: number, steps: number): number {
  // Near the point the map is flat enough: a step north is always the same length, a step east shrinks with the latitude.
  const north = KM_PER_DEGREE / steps;
  const east = north * Math.max(0.01, Math.cos((y / steps) * (Math.PI / 180)));
  const reachX = limit / east;
  const reachY = limit / north;
  if (x < country.west - reachX || x > country.east + reachX || y < country.south - reachY || y > country.north + reachY) return Infinity;
  let best = limit;
  let found = false;
  for (const line of country.lines) {
    if (x < line.west - reachX || x > line.east + reachX || y < line.south - reachY || y > line.north + reachY) continue;
    const p = line.points;
    for (let i = 2; i < p.length; i += 2) {
      const ax = (p[i - 2] - x) * east;
      const ay = (p[i - 1] - y) * north;
      const dx = (p[i] - x) * east - ax;
      const dy = (p[i + 1] - y) * north - ay;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d <= best) {
        best = d;
        found = true;
      }
    }
  }
  return found ? best : Infinity;
}

const usable = (lat: number, lng: number): boolean => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90;
/** A longitude brought into -180 to 180: a map that was turned past the date line counts on. */
const wrapped = (lng: number): number => ((((lng + 180) % 360) + 360) % 360) - 180;

/**
 * The country a point lies in, as its ISO 3166 two-letter code: the one whose
 * outline holds it, or else the nearest one within 30 km. Null on the open sea.
 */
export function countryAt(lat: number, lng: number): string | null {
  if (!usable(lat, lng)) return null;
  const { steps, countries } = shapes();
  const x = wrapped(lng) * steps;
  const y = lat * steps;
  for (const country of countries) if (contains(country, x, y)) return country.code;
  let nearest: string | null = null;
  let best = NEAREST_KM;
  for (const country of countries) {
    const km = kmToOutline(country, x, y, best, steps);
    if (km <= best) {
      best = km;
      nearest = country.code;
    }
  }
  return nearest;
}

/** Does the point lie in the country, or within `km` of it? False for a country the outlines do not have. */
export function isNearCountry(iso2: string, lat: number, lng: number, km = HINT_KM): boolean {
  if (!usable(lat, lng)) return false;
  const { steps, byCode } = shapes();
  const country = byCode.get(iso2.toUpperCase());
  if (!country) return false;
  const x = wrapped(lng) * steps;
  const y = lat * steps;
  return contains(country, x, y) || kmToOutline(country, x, y, km, steps) <= km;
}

export interface PlaceMoney {
  /** ISO 3166 two-letter code of the country the point lies in. Null on the open sea. */
  country: string | null;
  /** ISO 4217 code of the money used there. */
  currency: string;
}

/**
 * The country a point lies in and its currency, with a word from outside
 * taken into account: `said` is the country the address search named for the
 * place, if it named one. It is believed only where the outlines agree that
 * the point lies in that country or within ten kilometres of it, which is
 * where they can be wrong by themselves. Anywhere else it is ignored, so
 * nobody gets another country's currency by claiming it.
 */
export function placeAt(lat: number, lng: number, said?: string | null, fallback: string = DEFAULT_CURRENCY): PlaceMoney {
  const claimed = said && currencyOfCountry(said) ? said.toUpperCase() : null;
  const country = claimed && isNearCountry(claimed, lat, lng) ? claimed : countryAt(lat, lng);
  return { country, currency: (country && currencyOfCountry(country)) || fallback };
}

/**
 * The country a point lies in and the currency used there. On the open sea,
 * and in Antarctica, there is no country and the currency is `fallback`: the
 * server passes the one it is set to, and it is the US dollar otherwise.
 */
export function currencyAt(lat: number, lng: number, fallback: string = DEFAULT_CURRENCY): PlaceMoney {
  return placeAt(lat, lng, null, fallback);
}
