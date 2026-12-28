#!/usr/bin/env node
/*
 * Builds the table of cities the demo scatters its sample activities over
 * (server/demo-world-cities.ts, read by server/demo-world.ts).
 *
 * The cities are Natural Earth's populated places (public domain), the same
 * source the offline map takes its coastlines from. From those 1,251 places
 * this script keeps about two hundred:
 *
 *   - large cities first, capitals and the cities Natural Earth marks as
 *     world cities ahead of others their size;
 *   - but spread out: every continent has a share of the table set for it
 *     below, no country has more than a few, a city counts for less the
 *     nearer it is to one already taken, and no two are close enough to sit
 *     on each other on a map of the world;
 *   - nothing in or near the four demo cities (DEMO_CITIES in
 *     server/config.ts), which have sample activities of their own at real
 *     places, and whose counts the checks rely on;
 *   - nothing in the countries listed in LEFT_OUT.
 *
 * Every city comes with its time zone, so that a morning run starts in the
 * morning by the clock on the wall there (demo-world.ts works the hour out
 * with it). It is Natural Earth's TIMEZONE field, which is empty for some
 * places and plainly wrong for a few: those are set right in ZONE_OF below,
 * and the script stops at a zone it cannot stand behind.
 *
 * How to run it:
 *
 *   node scripts/build-world-cities.cjs            reads Natural Earth from GitHub
 *   node scripts/build-world-cities.cjs <folder>   reads the two files from a folder
 *
 * The two files are ne_50m_populated_places.geojson and
 * ne_50m_admin_0_countries.geojson of the release named in RELEASE. Commit
 * what it writes: building the app needs no network. The same input gives the
 * same table, byte for byte.
 */
const fs = require('node:fs');
const path = require('node:path');

const RELEASE = 'v5.1.2';
/** The day the release was read for the table that is committed. Set it anew when the table is built from another release. */
const READ_ON = '2026-12-28';
const SOURCE = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${RELEASE}/geojson/`;
const FILES = { places: 'ne_50m_populated_places.geojson', countries: 'ne_50m_admin_0_countries.geojson' };
const OUT = path.join(__dirname, '..', 'server', 'demo-world-cities.ts');

/** How many cities each continent gets. A continent with fewer places that pass gets what there is. */
const SHARE = { Africa: 36, Asia: 52, Europe: 40, 'North America': 30, 'South America': 24, Oceania: 18 };
/** The most cities one country may have, and what a country of two hundred million people or more may have. */
const PER_COUNTRY = 4;
const PER_LARGE_COUNTRY = 6;
const LARGE_COUNTRY = 200_000_000;
/** No two cities of the table are closer together than this. */
const APART_KM = 120;
/** A city this far from every city already taken counts in full; nearer than that it counts for less, by the square of the distance. */
const SPREAD_KM = 800;
/** How much more a capital and a world city count than another place of their size. */
const CAPITAL = 2;
const WORLD_CITY = 1.5;
/** Nothing this close to a demo city: its own samples are counted by the checks, and by the visitor. */
const CLEAR_OF_DEMO_CITY_KM = 60;
/** A place smaller than this is a village on the map of the world, not a city to put a party in. */
const SMALLEST = 20_000;

/*
 * Countries that get no sample activities: at war or closed to visitors, as
 * far as was known when this list was written (December 2026). A made-up
 * rooftop party would read badly there. Change the list and run the script
 * again to change the table.
 */
const LEFT_OUT = ['AF', 'BF', 'CF', 'ER', 'HT', 'KP', 'LY', 'ML', 'MM', 'NE', 'PS', 'SD', 'SO', 'SS', 'SY', 'UA', 'YE'];

/** Islands Natural Earth files under no continent, and lands overseas it files under the continent of the country they belong to. */
const CONTINENT_OF = { MU: 'Africa', SC: 'Africa', RE: 'Africa', YT: 'Africa', MV: 'Asia', MQ: 'North America', GP: 'North America', GF: 'South America' };
/** Cities that have a new name since the release. */
const RENAMED = { 'Nur-Sultan': 'Astana', 'Port Elizabeth': 'Gqeberha' };

/*
 * The time zone of a city, by its name in the table and its country, where
 * Natural Earth's TIMEZONE field cannot be used as it is. Zone names are
 * those of the IANA time zone database, <https://www.iana.org/time-zones>.
 */
const ZONE_OF = {
  // Empty in the release.
  'Moscow, RU': 'Europe/Moscow',
  'Sydney, AU': 'Australia/Sydney',
  'Melbourne, AU': 'Australia/Melbourne',
  // A zone of another country, most of them on another continent: slips in the release.
  'Lagos, NG': 'Africa/Lagos', // Europe/Athens
  'Prague, CZ': 'Europe/Prague', // America/Chicago
  'Santo Domingo, DO': 'America/Santo_Domingo', // America/Bogota
  'San Salvador, SV': 'America/El_Salvador', // Asia/Manila
  'San José, CR': 'America/Costa_Rica', // America/Bogota
  'Bridgetown, BB': 'America/Barbados', // Australia/Perth
  'Santiago, CL': 'America/Santiago', // America/Sao_Paulo
  'Asunción, PY': 'America/Asuncion', // Asia/Manila
  'Apia, WS': 'Pacific/Apia', // America/Bogota
  // The right country, the wrong zone of it: the capital keeps the clock of Almaty.
  'Astana, KZ': 'Asia/Almaty', // Asia/Qyzylorda
  // Names the time zone database has retired. They still work where they are known, and not every browser knows them.
  'Beijing, CN': 'Asia/Shanghai', // Asia/Harbin
  'Harbin, CN': 'Asia/Shanghai', // Asia/Harbin
  'Chongqing, CN': 'Asia/Shanghai', // Asia/Chongqing
  'Montréal, CA': 'America/Toronto', // America/Montreal
};

/** The same zone under whatever name it was given: the runtime's own name for it, or null for a zone it does not know. */
function sameZone(zone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * What is wrong with the zone a city is given, or null. A zone has to be one
 * the runtime knows, and one of those kept in the city's country, as far as
 * the runtime can list them (Node 22 can). This is how the slips above were
 * found; a new one in a later release stops the script here.
 */
function zoneFault(city) {
  if (!city.zone) return 'has no time zone';
  if (!sameZone(city.zone)) return `has the time zone ${city.zone}, which this version of Node does not know`;
  let kept;
  try {
    const locale = new Intl.Locale(`und-${city.country}`);
    kept = typeof locale.getTimeZones === 'function' ? locale.getTimeZones() : locale.timeZones;
  } catch {
    kept = undefined;
  }
  if (Array.isArray(kept) && kept.length > 0 && !kept.map(sameZone).includes(sameZone(city.zone))) {
    return `has the time zone ${city.zone}, which is not one of its country's (${kept.join(', ')})`;
  }
  return null;
}
const CODES = { AF: 'Africa', AS: 'Asia', EU: 'Europe', NA: 'North America', SA: 'South America', OC: 'Oceania' };

const KM_PER_DEGREE = 111.32;
/** Distance over the surface of the Earth, in km. */
function km(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return ((2 * KM_PER_DEGREE * 180) / Math.PI) * Math.asin(Math.sqrt(h));
}

/** The four demo cities, as the server lists them. */
function demoCities() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'config.ts'), 'utf8');
  const listed = /const DEMO_CITIES[^=]*=\s*\[([\s\S]*?)\];/.exec(source);
  const cities = [...(listed ? listed[1] : '').matchAll(/\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)',\s*lat:\s*(-?[\d.]+),\s*lng:\s*(-?[\d.]+)\s*\}/g)];
  if (cities.length < 4) throw new Error('Could not read the demo cities from server/config.ts.');
  return cities.map(([, id, name, lat, lng]) => ({ id, name, lat: Number(lat), lng: Number(lng) }));
}

async function read(name, folder) {
  if (folder) return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
  const res = await fetch(SOURCE + name, { headers: { 'user-agent': 'ots-demo-data/1.0' } });
  if (!res.ok) throw new Error(`${SOURCE}${name} answered ${res.status}`);
  return res.json();
}

/** The continent a place counts for, or undefined for one that is on none of the six. */
function continentOf(place, byCountry) {
  const p = place.properties;
  // Russia is one country on two continents; Natural Earth files all of it under Europe. The Urals run along 60° east.
  if (p.ADM0_A3 === 'RUS') return place.geometry.coordinates[0] > 60 ? 'Asia' : 'Europe';
  // Hawaii is in the middle of the Pacific, whatever country it belongs to.
  if (p.ADM0_A3 === 'USA' && p.ADM1NAME === 'Hawaii') return 'Oceania';
  return CONTINENT_OF[p.ISO_A2] ?? byCountry.get(p.ADM0_A3) ?? byCountry.get(p.ISO_A2);
}

const tidy = (name) => String(name ?? '').replace(/\s+/g, ' ').trim();
const plain = (name) => name.normalize('NFD').replace(/\p{M}/gu, '');
const marks = (name) => [...name].filter((ch) => ch.charCodeAt(0) > 127).length;

/**
 * The name in English where Natural Earth has one ("Copenhagen", with its
 * spacing tidied: "Washington,  D.C."). Where the two names differ by their
 * accents only, the one that has them: "Medellín", "Bogotá".
 */
function nameOf(p) {
  const [local, english] = [tidy(p.NAME), tidy(p.NAME_EN)];
  const name = english && !(plain(local) === plain(english) && marks(local) > marks(english)) ? english : local;
  return RENAMED[name] ?? name;
}

(async () => {
  const folder = process.argv[2];
  const [places, countries] = await Promise.all([read(FILES.places, folder), read(FILES.countries, folder)]);

  const byCountry = new Map();
  const large = new Set();
  for (const { properties: c } of countries.features) {
    const codes = [c.ISO_A2, c.ISO_A2_EH].filter((code) => /^[A-Z]{2}$/.test(code));
    if (Number(c.POP_EST) >= LARGE_COUNTRY) for (const code of codes) large.add(code);
    if (!(c.CONTINENT in SHARE)) continue;
    for (const code of [c.ADM0_A3, ...codes]) byCountry.set(code, c.CONTINENT);
  }

  const demo = demoCities();
  const candidates = places.features
    .map((place) => {
      const [lng, lat] = place.geometry.coordinates;
      const p = place.properties;
      const people = Number(p.POP_MAX) || 0;
      const weight = people * (Number(p.ADM0CAP) === 1 ? CAPITAL : 1) * (Number(p.WORLDCITY) === 1 ? WORLD_CITY : 1);
      const name = nameOf(p);
      return { name, country: p.ISO_A2, continent: continentOf(place, byCountry), lat, lng, people, weight, zone: ZONE_OF[`${name}, ${p.ISO_A2}`] ?? tidy(p.TIMEZONE) };
    })
    .filter((c) => /^[A-Z]{2}$/.test(c.country) && c.continent in SHARE && c.people >= SMALLEST)
    .filter((c) => !LEFT_OUT.includes(c.country))
    .filter((c) => demo.every((city) => km(c, city) > CLEAR_OF_DEMO_CITY_KM))
    // The name settles a tie, so that the table never depends on the order of the file.
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name, 'en'));

  // One city at a time, continent by continent: the one that counts for most, given the ones already taken.
  // The demo cities count as taken from the start, so the table does not crowd around them. The continent with
  // the smallest share goes first: a country on two continents then has its cities counted where they are scarce.
  const chosen = [];
  const perCountry = new Map();
  for (const continent of Object.keys(SHARE).sort((a, b) => SHARE[a] - SHARE[b])) {
    const left = candidates.filter((c) => c.continent === continent);
    for (let taken = 0; taken < SHARE[continent]; taken++) {
      let best = null;
      for (const c of left) {
        if ((perCountry.get(c.country) ?? 0) >= (large.has(c.country) ? PER_LARGE_COUNTRY : PER_COUNTRY)) continue;
        const nearest = Math.min(...[...demo, ...chosen].map((other) => km(c, other)));
        if (nearest < APART_KM) continue;
        const counts = c.weight * Math.min(1, nearest / SPREAD_KM) ** 2;
        if (!best || counts > best.counts) best = { city: c, counts };
      }
      if (!best) break;
      chosen.push(best.city);
      left.splice(left.indexOf(best.city), 1);
      perCountry.set(best.city.country, (perCountry.get(best.city.country) ?? 0) + 1);
    }
  }

  const faults = chosen.map((c) => [c, zoneFault(c)]).filter(([, fault]) => fault);
  if (faults.length > 0) {
    throw new Error(`${faults.map(([c, fault]) => `${c.name}, ${c.country} ${fault}.`).join('\n')}\nSet it right in ZONE_OF.`);
  }
  const unused = Object.keys(ZONE_OF).filter((key) => !chosen.some((c) => `${c.name}, ${c.country}` === key));
  if (unused.length > 0) throw new Error(`ZONE_OF names cities that are not in the table: ${unused.join('; ')}.`);

  const code = (continent) => Object.keys(CODES).find((k) => CODES[k] === continent);
  const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  // Written continent by continent in the order of SHARE, each in the order its cities were taken.
  chosen.sort((a, b) => Object.keys(SHARE).indexOf(a.continent) - Object.keys(SHARE).indexOf(b.continent));
  const rows = chosen.map((c) => `  { name: ${quote(c.name)}, country: '${c.country}', continent: '${code(c.continent)}', lat: ${c.lat.toFixed(4)}, lng: ${c.lng.toFixed(4)}, zone: '${c.zone}' },`);
  const counts = Object.keys(SHARE).map((continent) => `${continent} ${chosen.filter((c) => c.continent === continent).length}`);

  /** Break a paragraph into the lines of a comment. */
  const wrapped = (words) => {
    const lines = [];
    for (const word of words.split(/\s+/)) {
      if (lines.length && `${lines[lines.length - 1]} ${word}`.length <= 76) lines[lines.length - 1] += ` ${word}`;
      else lines.push(word);
    }
    return lines.map((line) => ` * ${line}`).join('\n');
  };
  const text = `/*
${wrapped('The cities the demo scatters its sample activities over (see demo-world.ts). Written by scripts/build-world-cities.cjs; do not edit it by hand.')}
 *
${wrapped(`Source: Natural Earth, populated places and countries at 1:50 million, release ${RELEASE.slice(1)}, read on ${READ_ON} from <https://github.com/nvkelso/natural-earth-vector> (${Object.values(FILES).join(' and ')} in its geojson folder). Natural Earth is in the public domain, <https://www.naturalearthdata.com>.`)}
 *
${wrapped(`${chosen.length} cities: ${counts.join(', ')}. Large cities and capitals first, spread out: at most ${PER_COUNTRY} to a country (${PER_LARGE_COUNTRY} where two hundred million people live) and none within ${APART_KM} km of another. The four demo cities and everything within ${CLEAR_OF_DEMO_CITY_KM} km of them are left out: they have sample activities of their own. So are the countries ${LEFT_OUT.join(', ')}, where a made-up party would read badly (the reason is in the script). The continent is the one Natural Earth gives the country, with Hawaii and the lands France has overseas counted where they lie. Each city's point is the one Natural Earth draws it at, in or near its centre.`)}
 *
${wrapped(`The time zone of a city is the one Natural Earth names for it, by its name in the IANA time zone database. ${Object.keys(ZONE_OF).length} of them were set right by hand, where the release has none, one of another country or a name that has been retired: ${Object.keys(ZONE_OF).map((key) => key.replace(/, [A-Z]{2}$/, '')).join(', ')} (the list and the reasons are in the script).`)}
 */

/** The six continents people live on, by a short code. */
export const CONTINENTS = {
${Object.entries(CODES).map(([short, long]) => `  ${short}: '${long}',`).join('\n')}
} as const;

export type ContinentId = keyof typeof CONTINENTS;

export interface WorldCity {
  name: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  continent: ContinentId;
  lat: number;
  lng: number;
  /** The time zone the city keeps, by its name in the IANA time zone database: "Asia/Seoul". */
  zone: string;
}

export const WORLD_CITIES: readonly WorldCity[] = [
${rows.join('\n')}
];
`;
  fs.writeFileSync(OUT, text);
  console.log(`${path.relative(process.cwd(), OUT)}: ${chosen.length} cities (${counts.join(', ')})`);
})().catch((err) => {
  console.error(String(err.message || err));
  process.exit(1);
});
