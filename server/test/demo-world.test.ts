import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATEGORY_IDS, VIBE_IDS } from '../../shared/catalog';
import { currencyAt } from '../../shared/currencies';
import { CURRENCIES, currencyOfCountry, fromUsd, localAmount } from '../../shared/money';
import type { Config } from '../config';
import { MAX_UPCOMING_SAMPLES, ensureDemoData } from '../demo';
import { SAMPLE_IDS } from '../demo-places';
import {
  CLEAR_OF_DEMO_CITY_KM, PIN_REACH_KM, WORLD_HOSTS, WORLD_SIZE, WORLD_TEMPLATES,
  clockOfCity, ensureDemoWorld, generateWorld, isWinterAt, kmApart, priceFor, seededRandom, utcOffsetAt, worldAddress, worldCurrency, type WorldActivity,
} from '../demo-world';
import { CONTINENTS, WORLD_CITIES, type ContinentId, type WorldCity } from '../demo-world-cities';
import { DRAWING_TYPE } from '../images';
import { HOUR, MINUTE, startTestApp, type Client, type TestApp } from './helpers';

const NOW = new Date('2026-06-01T12:00:00.000Z');
/** What the world's activities cost where they cost something, in US cents, before it is turned into the money of the place. */
const PRICES_USD = [...new Set(WORLD_TEMPLATES.flatMap((t) => t.usd))].filter((usd) => usd > 0);
const CONTINENT_IDS = Object.keys(CONTINENTS) as ContinentId[];
/** Where the four demo cities are. Written out, so the table is held against the places themselves and not against the configuration it was made from. */
const DEMO_CITIES = [
  { name: 'New York', lat: 40.7359, lng: -73.9911 },
  { name: 'Zürich', lat: 47.385, lng: 8.522 },
  { name: 'Berlin', lat: 52.52, lng: 13.405 },
  { name: 'London', lat: 51.53, lng: -0.123 },
];
/** Enough worlds to see what a generator does now and then, few enough to stay quick. */
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const world = (seed: number): WorldActivity[] => generateWorld({ random: seededRandom(seed), now: NOW });

/**
 * Words no sample activity may use: names of companies, products and chains,
 * of games and sports that are somebody's trade mark, and of places everybody
 * knows. A made-up host in a city nothing is known about has no business with
 * any of them.
 */
const NAMES_TO_AVOID = [
  // Companies, products, chains
  'Starbucks', 'McDonald', 'Burger King', 'KFC', 'Coca', 'Pepsi', 'Red Bull', 'Heineken', 'Guinness', 'Nespresso', 'IKEA', 'Lego',
  'Nike', 'Adidas', 'Puma', 'Decathlon', 'Uber', 'Airbnb', 'Spotify', 'Netflix', 'YouTube', 'Google', 'Facebook', 'Instagram', 'TikTok',
  'WhatsApp', 'Tinder', 'Bumble', 'Meetup', 'Eventbrite', 'PlayStation', 'Xbox', 'Nintendo', 'Disney', 'Marvel', 'Tesla', 'GoPro', 'Polaroid',
  'Hilton', 'Marriott', 'Sheraton', 'Hyatt', 'Radisson', 'Novotel', 'Hard Rock', 'Soho House', 'WeWork', 'YMCA',
  // Trade marks that pass for ordinary words
  'Catan', 'Monopoly', 'Scrabble', 'Jenga', 'Cluedo', 'Pictionary', 'Frisbee', 'Ping-Pong', 'Zumba', 'CrossFit', 'Peloton', 'Parkrun',
  'Rollerblade', 'Jacuzzi', 'Thermos', 'Tupperware', 'Velcro', 'Sharpie', 'Post-it', 'Bluetooth', 'Aperol', 'Prosecco', 'Champagne',
  // Places everybody knows
  'Central Park', 'Hyde Park', 'Times Square', 'Broadway', 'Hollywood', 'Wembley', 'Maracan', 'Camp Nou', 'Bondi', 'Copacabana', 'Eiffel',
  'Colosseum', 'Louvre', 'Shibuya', 'Ginza', 'Tahrir', 'Red Square', 'Table Mountain', 'Opera House',
];
/** Whether a text has one of these as a word of its own. "Marvel" is not in "marvellous". */
const named = (text: string, names: string[]): string | undefined => names.find((name) => new RegExp(`(^|[^\\p{L}])${name.replace(/[.]/g, '\\$&')}`, 'iu').test(text));
/** Drinks. Where one may be served, and to whom, is not something a made-up host can know. */
const DRINKS = ['beer', 'beers', 'wine', 'wines', 'cocktail', 'cocktails', 'spritz', 'whisky', 'whiskey', 'gin', 'rum', 'vodka', 'cider', 'pub', 'bar', 'bars', 'brewery', 'tipsy', 'drunk', 'booze', 'shots'];
const mentionsDrink = (text: string): string | undefined => text.toLowerCase().split(/[^\p{L}]+/u).find((word) => DRINKS.includes(word));

const cityOf = (name: string): WorldCity => WORLD_CITIES.find((c) => c.name === name)!;
const countBy = <T,>(list: T[], key: (item: T) => string): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const item of list) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
};
/** The activities of a world, city by city. */
const byCity = (w: WorldActivity[]): WorldActivity[][] => {
  const cities = new Map<WorldCity, WorldActivity[]>();
  for (const a of w) cities.set(a.city, [...(cities.get(a.city) ?? []), a]);
  return [...cities.values()];
};

// ---------------------------------------------------------------- the cities

test('world cities: two hundred or so, on every continent, no country with more than a few, none near a demo city', () => {
  assert.ok(WORLD_CITIES.length >= 150, `${WORLD_CITIES.length} cities`);
  assert.equal(new Set(WORLD_CITIES.map((c) => c.name)).size, WORLD_CITIES.length, 'every city has a name of its own');

  const perContinent = countBy([...WORLD_CITIES], (c) => c.continent);
  assert.deepEqual(Object.keys(perContinent).sort(), [...CONTINENT_IDS].sort());
  for (const id of CONTINENT_IDS) assert.ok(perContinent[id] >= 15, `${CONTINENTS[id]} has ${perContinent[id]} cities`);
  const perCountry = countBy([...WORLD_CITIES], (c) => c.country);
  assert.ok(Object.keys(perCountry).length >= 100, `${Object.keys(perCountry).length} countries`);
  for (const [country, n] of Object.entries(perCountry)) assert.ok(n <= 6, `${country} has ${n} cities`);

  for (const c of WORLD_CITIES) {
    assert.match(c.country, /^[A-Z]{2}$/, `${c.name}: a two-letter country`);
    assert.ok(c.name.length >= 3 && c.name.length <= 30 && c.name === c.name.trim(), `a name that fits a title: "${c.name}"`);
    assert.ok(Math.abs(c.lat) <= 70 && Math.abs(c.lng) <= 180, `${c.name} is on the map`);
    for (const demo of DEMO_CITIES) {
      assert.ok(kmApart(c, demo) > CLEAR_OF_DEMO_CITY_KM, `${c.name} is ${kmApart(c, demo).toFixed(0)} km from ${demo.name}`);
    }
  }
  assert.equal(CLEAR_OF_DEMO_CITY_KM, 60);
  // A few that anyone would look for, each where it is.
  const tokyo = cityOf('Tokyo');
  assert.deepEqual([tokyo.country, tokyo.continent, Math.round(tokyo.lat), Math.round(tokyo.lng)], ['JP', 'AS', 36, 140]);
  const lagos = cityOf('Lagos');
  assert.deepEqual([lagos.country, lagos.continent, Math.round(lagos.lat), Math.round(lagos.lng)], ['NG', 'AF', 6, 3]);
  const sydney = cityOf('Sydney');
  assert.deepEqual([sydney.country, sydney.continent, Math.round(sydney.lat), Math.round(sydney.lng)], ['AU', 'OC', -34, 151]);
  assert.ok(Math.abs(kmApart(tokyo, sydney) - 7800) < 100, 'distances are measured over the globe');
});

// -------------------------------------------------------------- the generator

test('world: the same seed gives the same world, another seed another', () => {
  assert.deepEqual(world(42), world(42));
  const a = world(42);
  const b = world(43);
  assert.notDeepEqual(a.map((x) => x.input.title), b.map((x) => x.input.title));
  const cities = (w: WorldActivity[]) => new Set(w.map((x) => x.city.name));
  const shared = [...cities(a)].filter((name) => cities(b).has(name)).length;
  assert.ok(shared < Math.min(cities(a).size, cities(b).size) * 0.8, `two worlds share ${shared} of ${cities(a).size} and ${cities(b).size} cities`);
  // Not the same few cities every time: over these worlds nearly every city of the table gets its turn.
  const used = new Set(SEEDS.flatMap((seed) => world(seed).map((x) => x.city.name)));
  assert.ok(used.size >= WORLD_CITIES.length * 0.95, `${used.size} of ${WORLD_CITIES.length} cities turn up`);
});

test('world: 150 to 200 activities, one to three to a city, on every continent every time', () => {
  const sizes = new Set<number>();
  for (const seed of SEEDS) {
    const w = world(seed);
    sizes.add(w.length);
    assert.ok(w.length >= WORLD_SIZE.least && w.length <= WORLD_SIZE.most, `seed ${seed}: ${w.length} activities`);
    const cities = byCity(w);
    for (const here of cities) assert.ok(here.length >= 1 && here.length <= 3, `seed ${seed}: ${here[0].city.name} has ${here.length}`);
    const sizesHere = countBy(cities, (here) => String(here.length));
    assert.ok(sizesHere['1'] > 5 && sizesHere['2'] > 5 && sizesHere['3'] > 5, `seed ${seed}: cities with one, two and three: ${JSON.stringify(sizesHere)}`);

    // Every continent, and each with about its share of the table: none thin.
    const perContinent = countBy(cities, (here) => here[0].city.continent);
    for (const id of CONTINENT_IDS) {
      const share = WORLD_CITIES.filter((c) => c.continent === id).length / WORLD_CITIES.length;
      assert.ok((perContinent[id] ?? 0) >= Math.floor(cities.length * share) - 1, `seed ${seed}: ${CONTINENTS[id]} has ${perContinent[id]} of ${cities.length} cities`);
      assert.ok(perContinent[id] >= 6, `seed ${seed}: ${CONTINENTS[id]} has ${perContinent[id]} cities`);
    }
    for (const a of w) {
      assert.ok(WORLD_CITIES.includes(a.city));
      for (const demo of DEMO_CITIES) assert.ok(kmApart(a.input, demo) > CLEAR_OF_DEMO_CITY_KM - PIN_REACH_KM, `seed ${seed}: "${a.input.title}" is near ${demo.name}`);
    }
    // Something of every kind.
    assert.deepEqual(new Set(w.map((a) => a.input.category)), new Set(CATEGORY_IDS), `seed ${seed}: every category`);
    assert.deepEqual(new Set(w.map((a) => a.input.vibe)), new Set(VIBE_IDS), `seed ${seed}: every vibe`);
    assert.deepEqual(new Set(w.map((a) => a.template)), new Set(WORLD_TEMPLATES.map((t) => t.id)), `seed ${seed}: every kind of activity`);
    for (const here of cities) assert.equal(new Set(here.map((a) => a.template)).size, here.length, `seed ${seed}: ${here[0].city.name} has nothing twice`);
  }
  assert.ok(sizes.size > 20, `worlds come in many sizes: ${sizes.size}`);
});

test('world: pins within a kilometre of the centre and clear of each other', () => {
  for (const seed of SEEDS) {
    for (const here of byCity(world(seed))) {
      for (const a of here) {
        const far = kmApart(a.input, a.city);
        // Positions are kept to five decimal places, about a metre.
        assert.ok(far <= PIN_REACH_KM + 0.002, `seed ${seed}: "${a.input.title}" is ${far.toFixed(3)} km out`);
        assert.equal(a.input.hideExact, true, 'the exact spot is for guests');
        // The map shows a hidden address up to 350 m off. Two of them need a kilometre between them to stay apart on it.
        for (const b of here) if (a !== b) assert.ok(kmApart(a.input, b.input) >= 0.25 + 2 * 0.35, `seed ${seed}: two pins in ${a.city.name} are ${kmApart(a.input, b.input).toFixed(2)} km apart`);
      }
    }
  }
  assert.equal(PIN_REACH_KM, 1);
  // A single pin is not always at the edge.
  const alone = SEEDS.flatMap((seed) => byCity(world(seed)).filter((here) => here.length === 1).map(([a]) => kmApart(a.input, a.city)));
  assert.ok(Math.min(...alone) < 0.2 && Math.max(...alone) > 0.8);
});

test('world: titles and descriptions name the city and nothing else', () => {
  assert.equal(named('A game of Catan tonight', NAMES_TO_AVOID), 'Catan', 'the list is looked through');
  assert.equal(named('Quiz at the Hard Rock', NAMES_TO_AVOID), 'Hard Rock');
  assert.equal(named('A marvellous evening', ['Marvel']), 'Marvel', 'a name at the start of a word counts');
  assert.equal(named('Mocktail evening in Lima', NAMES_TO_AVOID), undefined);
  assert.equal(mentionsDrink('Two beers and a quiz'), 'beers');
  assert.equal(mentionsDrink('Mocktail evening in a barn, with rumba and ginger'), undefined);

  for (const t of WORLD_TEMPLATES) {
    for (const text of [t.title, t.description]) {
      assert.equal(named(text, NAMES_TO_AVOID), undefined, `"${text}"`);
      assert.equal(mentionsDrink(text), undefined, `"${text}"`);
      assert.ok(!/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/u.test(text), `no emoji: "${text}"`);
    }
    assert.ok(t.title.includes('{city}'), `"${t.title}" says where`);
    assert.ok(!t.tags.includes('drinks'), `${t.id}: no drinks tag`);
    assert.equal(new Set(t.tags).size, t.tags.length);
    // Tags that contradict each other or the text.
    assert.ok(!(t.tags.includes('indoor') && t.tags.includes('outdoor')), `${t.id}: indoors or outdoors`);
    assert.ok(!(t.tags.includes('small-group') && t.tags.includes('big-crowd')), `${t.id}: small or big`);
    assert.ok(!(t.tags.includes('small-group') && Math.max(...t.spots) > 20), `${t.id}: a small group`);
    assert.ok(!(t.tags.includes('big-crowd') && Math.min(...t.spots) < 20), `${t.id}: a big crowd`);
    assert.ok(t.hours.every((h) => Number.isInteger(h) && h >= 6 && h <= 22), `${t.id}: at a decent hour`);
    // A home is not open to anyone: whoever hosts at theirs asks for ID.
    if (/\b(my|mine|a home)\b/i.test(`${t.title} ${t.description}`)) assert.notEqual(t.door, 'open', `${t.id}: a home asks for ID`);
    if (t.door !== 'open') assert.match(t.description, /ID/, `${t.id}: says that ID is needed`);
    assert.equal(typeof t.door === 'number', t.description.includes('{age} and up'), `${t.id}: says from what age, where there is one`);
  }
  assert.equal(new Set(WORLD_TEMPLATES.map((t) => t.id)).size, WORLD_TEMPLATES.length);
  assert.equal(new Set(WORLD_TEMPLATES.map((t) => t.title)).size, WORLD_TEMPLATES.length);
  // Every category in every... no: but every category has a few to choose from, and no vibe is rare.
  const perCategory = countBy([...WORLD_TEMPLATES], (t) => t.category);
  for (const id of CATEGORY_IDS) assert.ok(perCategory[id] >= 3, `${id}: ${perCategory[id]} kinds of activity`);
  const perVibe = countBy([...WORLD_TEMPLATES], (t) => t.vibe);
  for (const id of VIBE_IDS) assert.ok(perVibe[id] >= 8, `${id}: ${perVibe[id]} kinds of activity`);

  for (const seed of SEEDS.slice(0, 12)) {
    for (const a of world(seed)) {
      const { title, description, address } = a.input;
      assert.ok(title.length >= 3 && title.length <= 80, `"${title}" fits`);
      assert.ok(title.includes(a.city.name), `"${title}" says where`);
      assert.ok(!/[{}]/.test(title + description), `nothing left to fill in: "${title}"`);
      assert.equal(a.input.minAge !== null, description.includes(`${a.input.minAge} and up`), `"${title}" says from what age`);
      // The name of the city is the one name there is. (Catania starts like a board game.)
      const rest = (text: string): string => text.replaceAll(a.city.name, 'this city');
      assert.equal(named(rest(title), NAMES_TO_AVOID), undefined, `"${title}"`);
      assert.equal(named(rest(description), NAMES_TO_AVOID), undefined, `"${description}"`);
      // The address claims nothing: a sample, somewhere near the centre.
      assert.equal(address, worldAddress(a.city));
      assert.match(address, /^Sample meeting point near the centre of /);
      assert.ok(!/\d/.test(address), `no street, no number: "${address}"`);
    }
  }
  // The longest name in the table still fits the longest title.
  const longest = [...WORLD_CITIES].sort((a, b) => b.name.length - a.name.length)[0].name;
  for (const t of WORLD_TEMPLATES) assert.ok(t.title.replace('{city}', longest).length <= 80, `"${t.title}" with ${longest}`);
});

/** The hour and the minute the clock on the wall shows in a time zone, asked of the runtime itself and not of the code under test. */
function wallClock(zone: string, at: number): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const read = (type: string): number => Number(parts.find((part) => part.type === type)!.value);
  return { hour: read('hour'), minute: read('minute') };
}

test('world: over the coming week, at an hour that suits the activity where it is', () => {
  // The hour of the sun, 15 degrees to the hour: what a city falls back on when its time zone is not known.
  assert.deepEqual([utcOffsetAt(0), utcOffsetAt(139.75), utcOffsetAt(-58.4), utcOffsetAt(174.8), utcOffsetAt(-157.9), utcOffsetAt(7.4)], [0, 540, -240, 720, -660, 0]);
  for (const seed of SEEDS.slice(0, 20)) {
    const w = world(seed);
    for (const a of w) {
      const t = WORLD_TEMPLATES.find((x) => x.id === a.template)!;
      const start = Date.parse(a.input.startsAt);
      const end = Date.parse(a.input.endsAt);
      // The hour is the one the clock on the wall shows in the city, and the offset that goes with the activity is that clock's.
      const wall = wallClock(a.city.zone, start);
      assert.ok(t.hours.includes(wall.hour), `"${a.input.title}" starts at ${wall.hour} by the clock in ${a.city.name}, not at one of ${t.hours}`);
      assert.ok([0, 30].includes(wall.minute));
      const there = new Date(start + a.input.utcOffsetMinutes! * MINUTE);
      assert.deepEqual({ hour: there.getUTCHours(), minute: there.getUTCMinutes() }, wall, `"${a.input.title}" carries the clock of ${a.city.name}`);
      assert.equal(end - start, t.lasts * HOUR);
      assert.ok(start >= NOW.getTime() + 20 * MINUTE, `"${a.input.title}" has not started`);
      assert.ok(start <= NOW.getTime() + 8 * 24 * HOUR, `"${a.input.title}" is within the week`);
    }
    // Spread over the week, and around the clock as the world is.
    const perDay = countBy(w, (a) => String(Math.floor((Date.parse(a.input.startsAt) - NOW.getTime()) / (24 * HOUR))));
    // Counted in days from now, the seventh holds only what is left of the last day in each place.
    for (let day = 0; day < 6; day++) assert.ok(perDay[day] >= w.length / 25 && perDay[day] <= w.length / 4, `seed ${seed}: ${perDay[day]} of ${w.length} on day ${day}`);
    assert.ok(perDay[6] > 0, `seed ${seed}: the last day has something too`);
    const hoursOfDay = new Set(w.map((a) => new Date(a.input.startsAt).getUTCHours()));
    assert.ok(hoursOfDay.size >= 20, `seed ${seed}: something starts in ${hoursOfDay.size} of the 24 hours`);
  }
  // Late in the day where the city is, today's morning run is tomorrow's.
  const lateInTokyo = new Date('2026-06-01T11:00:00.000Z');
  const runs = SEEDS.flatMap((seed) => generateWorld({ random: seededRandom(seed), now: lateInTokyo, cities: [cityOf('Tokyo')], activities: 3 })).filter((a) => a.template === 'morning-run');
  assert.ok(runs.length > 0);
  for (const run of runs) assert.ok(Date.parse(run.input.startsAt) > lateInTokyo.getTime() + 9 * HOUR, 'not before tomorrow morning in Tokyo');
});

test('world: every city keeps its real clock, summer time and the date line included', () => {
  const winter = new Date('2026-12-28T12:00:00.000Z');
  const summer = new Date('2026-06-28T12:00:00.000Z');
  const clock = (name: string, at: Date): number => clockOfCity(cityOf(name), at);
  // No summer time, and not on the full hour of the sun everywhere.
  for (const [name, minutes] of [['Seoul', 540], ['Tokyo', 540], ['Honolulu', -600], ['Mumbai', 330], ['Kathmandu', 345], ['Tehran', 210], ['Lagos', 60], ['Moscow', 180], ['Singapore', 480]] as const) {
    assert.deepEqual([clock(name, winter), clock(name, summer)], [minutes, minutes], name);
  }
  // Summer time, north and south of the equator.
  for (const [name, inDecember, inJune] of [['Prague', 60, 120], ['Madrid', 60, 120], ['Los Angeles', -480, -420], ['Christchurch', 780, 720], ['Sydney', 660, 600], ['Santiago', -180, -240]] as const) {
    assert.deepEqual([clock(name, winter), clock(name, summer)], [inDecember, inJune], name);
  }
  // West of the date line by the sun, and a day ahead by the calendar they keep.
  assert.deepEqual([utcOffsetAt(cityOf('Apia').lng), clock('Apia', winter)], [-660, 780]);
  assert.deepEqual([utcOffsetAt(cityOf("Nuku'alofa").lng), clock("Nuku'alofa", winter)], [-720, 780]);

  // Every zone of the table is one the runtime knows, and one that is kept in the city's country: a slip in the
  // source (it had Prague on the clock of Chicago) cannot come back unnoticed.
  const sameZone = (zone: string): string => new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  for (const city of WORLD_CITIES) {
    assert.doesNotThrow(() => sameZone(city.zone), `${city.name}: ${city.zone}`);
    const kept = (new Intl.Locale(`und-${city.country}`) as Intl.Locale & { timeZones?: string[] }).timeZones;
    if (kept?.length) assert.ok(kept.map(sameZone).includes(sameZone(city.zone)), `${city.name}: ${city.zone} is not a time zone of ${city.country}`);
    // Never further from the time of the sun than a clock can be, the day aside.
    for (const at of [winter, summer]) {
      const apart = Math.abs(clockOfCity(city, at) - (city.lng / 15) * 60) % 1440;
      assert.ok(Math.min(apart, 1440 - apart) <= 180, `${city.name}: ${clockOfCity(city, at)} minutes from UTC at ${city.lng} degrees east`);
    }
  }

  // In a week in which the clocks change, each day's hour is the hour of that day: nothing starts an hour early or late.
  const weeks = ['2026-03-05', '2026-03-26', '2026-04-02', '2026-09-24', '2026-10-22', '2026-10-29'].map((day) => new Date(`${day}T12:00:00.000Z`));
  let changed = 0;
  for (const now of weeks) {
    for (const seed of SEEDS.slice(0, 6)) {
      for (const a of generateWorld({ random: seededRandom(seed), now })) {
        const t = WORLD_TEMPLATES.find((x) => x.id === a.template)!;
        const start = Date.parse(a.input.startsAt);
        const wall = wallClock(a.city.zone, start);
        assert.ok(t.hours.includes(wall.hour) && [0, 30].includes(wall.minute), `"${a.input.title}" starts at ${wall.hour}:${wall.minute} in ${a.city.name}`);
        assert.equal(a.input.utcOffsetMinutes, clockOfCity(a.city, new Date(start)));
        if (clockOfCity(a.city, new Date(start)) !== clockOfCity(a.city, now)) changed++;
        assert.ok(start >= now.getTime() + 20 * MINUTE && start <= now.getTime() + 8 * 24 * HOUR + HOUR);
      }
    }
  }
  assert.ok(changed > 50, `${changed} activities start after the clocks of their city have changed`);

  // A city whose time zone the runtime has not heard of, or that has none, keeps the time of the sun.
  const tokyo = cityOf('Tokyo');
  for (const zone of ['Nowhere/Made_Up', '', undefined]) {
    assert.equal(clockOfCity({ lng: tokyo.lng, zone }, winter), utcOffsetAt(tokyo.lng));
  }
  const lost = { ...cityOf('Madrid'), zone: 'Nowhere/Made_Up' };
  const sunny = SEEDS.slice(0, 5).flatMap((seed) => generateWorld({ random: seededRandom(seed), now: summer, cities: [lost], activities: 3 }));
  assert.equal(sunny.length, 15);
  for (const a of sunny) {
    const t = WORLD_TEMPLATES.find((x) => x.id === a.template)!;
    assert.equal(a.input.utcOffsetMinutes, 0, 'Madrid by the sun is on the clock of Greenwich');
    assert.ok(t.hours.includes(new Date(a.input.startsAt).getUTCHours()));
  }
});

test('world: no picnic in the snow', () => {
  const on = (month: number): Date => new Date(Date.UTC(2026, month - 1, 15, 12));
  const stockholm = cityOf('Stockholm');
  const melbourne = cityOf('Melbourne');
  const singapore = cityOf('Singapore');
  assert.deepEqual([12, 1, 3, 4, 7, 10, 11].map((month) => isWinterAt(stockholm, on(month))), [true, true, true, false, false, false, true]);
  assert.deepEqual([12, 1, 4, 5, 7, 9, 10].map((month) => isWinterAt(melbourne, on(month))), [false, false, false, true, true, true, false]);
  assert.ok([1, 4, 7, 10].every((month) => !isWinterAt(singapore, on(month))), 'near the equator it never is');
  assert.ok(!isWinterAt(cityOf('Los Angeles'), on(1)) && !isWinterAt(cityOf('Cairo'), on(1)) && isWinterAt(cityOf('Tokyo'), on(1)));

  const mild = new Set(WORLD_TEMPLATES.filter((t) => t.mild).map((t) => t.id));
  assert.ok(mild.size >= 10 && mild.size <= WORLD_TEMPLATES.length / 2, `${mild.size} kinds of activity need a mild day`);
  for (const t of WORLD_TEMPLATES) if (t.mild) assert.ok(t.tags.includes('outdoor'), `${t.id} is outdoors`);
  // What is left for the winter is of every category and vibe all the same.
  const hardy = WORLD_TEMPLATES.filter((t) => !t.mild);
  assert.deepEqual(new Set(hardy.map((t) => t.category)), new Set(CATEGORY_IDS));
  assert.deepEqual(new Set(hardy.map((t) => t.vibe)), new Set(VIBE_IDS));

  for (const month of [1, 7]) {
    // In January that is most of Europe, half of Asia and North America. In July it is a handful of cities in the far south.
    let coldInAll = 0;
    for (const seed of SEEDS.slice(0, 15)) {
      const w = generateWorld({ random: seededRandom(seed), now: on(month) });
      const cold = w.filter((a) => isWinterAt(a.city, on(month)));
      const warm = w.filter((a) => !isWinterAt(a.city, on(month)));
      coldInAll += cold.length;
      assert.ok((month === 7 || cold.length > 30) && warm.length > 60, `month ${month}, seed ${seed}: ${cold.length} activities where it is winter`);
      assert.ok(!cold.some((a) => mild.has(a.template)), `month ${month}, seed ${seed}: "${cold.find((a) => mild.has(a.template))?.input.title}" in winter`);
      assert.ok(warm.some((a) => mild.has(a.template)));
      // Every kind of activity still turns up somewhere, and a city where it is winter gets as many as any other.
      assert.deepEqual(new Set(w.map((a) => a.template)), new Set(WORLD_TEMPLATES.map((t) => t.id)));
      if (month === 1) assert.ok(cold.some((a) => a.input.tags.includes('outdoor')), 'a walk and a run are for every season');
    }
    assert.ok(coldInAll > 15, `month ${month}: ${coldInAll} activities where it is winter over these worlds`);
  }
});

test('world: prices, spots, who gets in, who hosts', () => {
  for (const seed of SEEDS.slice(0, 20)) {
    const w = world(seed);
    const free = w.filter((a) => a.input.priceCents === 0).length;
    assert.ok(free >= w.length * 0.1 && free <= w.length * 0.4, `seed ${seed}: ${free} of ${w.length} are free`);
    for (const a of w) {
      const t = WORLD_TEMPLATES.find((x) => x.id === a.template)!;
      // Every price is one of the template's, as priceFor gives it for the country.
      assert.ok(t.usd.map((usd) => priceFor(usd, a.city.country)).includes(a.input.priceCents), `"${a.input.title}" costs ${a.input.priceCents}`);
      assert.equal(a.input.priceCents === 0, t.usd.includes(0), 'what is free is free, what costs something costs something');
      assert.ok(t.spots.includes(a.input.capacity));
      assert.ok(a.going >= 0 && a.going < a.input.capacity && a.going <= 6, `"${a.input.title}": ${a.going} of ${a.input.capacity} going`);
      // An age can only be checked against an ID.
      if (a.input.minAge !== null) assert.equal(a.input.security, 'verified');
      assert.ok(a.input.minAge === null || [16, 18].includes(a.input.minAge));
      assert.equal(WORLD_HOSTS[a.host].continent, a.city.continent, `${WORLD_HOSTS[a.host].name} hosts at home`);
      assert.deepEqual(a.input.tags, t.tags);
    }
    for (const here of byCity(w)) assert.equal(new Set(here.map((a) => a.host)).size, 1, `${here[0].city.name} has one host`);
    const withGuests = w.filter((a) => a.going > 0).length;
    assert.ok(withGuests > w.length * 0.2 && withGuests < w.length * 0.55, `seed ${seed}: ${withGuests} of ${w.length} have guests, some and not all`);
    const featured = w.filter((a) => a.featured).length;
    assert.ok(featured <= w.length * 0.12, `seed ${seed}: ${featured} featured`);
    const doors = countBy(w, (a) => (a.input.minAge ? 'age' : a.input.security));
    assert.ok(doors.open > w.length / 2 && doors.verified > 5 && doors.age > 3, `seed ${seed}: ${JSON.stringify(doors)}`);
    assert.ok(w.some((a) => a.picture && !a.picture.drawn) && w.some((a) => a.picture?.drawn) && w.some((a) => !a.picture), 'photographs, drawings and neither');
  }
  assert.ok(SEEDS.some((seed) => world(seed).some((a) => a.featured)));
  // No dance party is made up for a country where it would be against the law; everything else goes on there as anywhere.
  const inIran = SEEDS.flatMap((seed) => world(seed)).filter((a) => a.city.country === 'IR');
  assert.ok(inIran.length > 40 && new Set(inIran.map((a) => a.template)).size > 25, `${inIran.length} activities in Iran over these worlds`);
  assert.ok(!inIran.some((a) => a.input.tags.includes('dancing') || /danc|disco/i.test(a.input.title + a.input.description)));
  assert.ok(SEEDS.flatMap((seed) => world(seed)).some((a) => a.input.tags.includes('dancing') && a.city.country === 'TR'), 'next door there is dancing');
  // Free, or a friendly amount: two to twenty dollars, never now one and now the other. And what is free is free everywhere.
  for (const t of WORLD_TEMPLATES) {
    assert.ok(t.usd.length > 0 && t.usd.every((usd) => usd === 0 || (usd >= 200 && usd <= 2000 && usd % 100 === 0)), `${t.id}: ${t.usd}`);
    assert.ok(!t.usd.includes(0) || t.usd.length === 1, `${t.id} is free or it is not`);
  }
  for (const country of ['US', 'JP', 'NG', 'BR', 'FR']) assert.equal(priceFor(0, country), 0);
  // The amount is in the money of the country, a friendly number in its smallest unit: two dollars, 300 yen, 3,000 naira, two euros.
  assert.deepEqual(['US', 'JP', 'NG', 'BR', 'FR', 'CH', 'KW'].map((country) => priceFor(200, country)), [200, 300, 300000, 1000, 200, 200, 600]);
  // Every city of the table is in a country whose money the app prices in, and its centre is found in that country.
  for (const city of WORLD_CITIES) {
    const local = currencyOfCountry(city.country);
    assert.ok(local && CURRENCIES.includes(local), `${city.name} (${city.country}) has a currency the app prices in`);
    assert.equal(worldCurrency(city.country), local);
    assert.deepEqual(currencyAt(city.lat, city.lng), { country: city.country, currency: local }, `${city.name} is found in ${city.country}`);
  }
  // In every one of those currencies the lowest and the highest price of the world lie within what a member may ask.
  for (const currency of new Set(WORLD_CITIES.map((city) => worldCurrency(city.country)))) {
    const [low, high] = [fromUsd(200, currency), fromUsd(2000, currency)];
    assert.ok(low >= localAmount(100, 'USD', currency) && high <= localAmount(50000, 'USD', currency) && low < high, `${currency}: ${low} to ${high}`);
  }
  // Where the youngest member is older than an age limit, the limit moves up with it.
  const older = generateWorld({ random: seededRandom(1), now: NOW, youngest: 18 });
  assert.deepEqual(new Set(older.map((a) => a.input.minAge)), new Set([null, 18]));
  assert.ok(!older.some((a) => a.input.description.includes('16 and up')), 'and the text with it');

  // Six hosts to a continent, each with a name nobody else has.
  for (const id of CONTINENT_IDS) assert.equal(WORLD_HOSTS.filter((h) => h.continent === id).length, 6);
  assert.equal(new Set(WORLD_HOSTS.map((h) => h.name)).size, WORLD_HOSTS.length);
  for (const h of WORLD_HOSTS) {
    assert.match(h.name, /^[A-Z][a-z]+$/, 'a first name and no more');
    assert.ok(h.bio.length > 10 && named(h.bio, NAMES_TO_AVOID) === undefined && mentionsDrink(h.bio) === undefined, h.bio);
    assert.ok(!WORLD_CITIES.some((c) => c.name === h.name), `${h.name} is not also a city`);
  }
});

test('world: a top-up goes where the world has thinned out, and never to a city that still has something on', () => {
  const full = world(9);
  // Africa and Oceania are over; the rest of the world is still on.
  const still = full.filter((a) => !['AF', 'OC'].includes(a.city.continent));
  const inUse = [...new Set(still.map((a) => a.city))];
  const more = generateWorld({ random: seededRandom(10), now: NOW, activities: 40, inUse });
  assert.equal(more.length, 40);
  assert.ok(more.every((a) => !inUse.includes(a.city)), 'only cities with nothing on');
  const where = countBy(byCity(more), (here) => here[0].city.continent);
  assert.deepEqual(Object.keys(where).sort(), ['AF', 'OC'], `the new ones go where there are none: ${JSON.stringify(where)}`);
  assert.ok(where.AF > where.OC, 'Africa has more cities to fill');

  // With few cities left, they get up to three each, and no more than that.
  const fewLeft = WORLD_CITIES.slice(10);
  const tight = generateWorld({ random: seededRandom(3), now: NOW, activities: 25, inUse: fewLeft });
  assert.equal(tight.length, 25);
  assert.ok(byCity(tight).every((here) => here.length <= 3) && byCity(tight).length === 10);
  const tighter = generateWorld({ random: seededRandom(3), now: NOW, activities: 50, inUse: fewLeft });
  assert.equal(tighter.length, 30, 'three to a city is the most');
  assert.deepEqual(generateWorld({ random: seededRandom(3), now: NOW, activities: 50, inUse: WORLD_CITIES }), []);
  assert.deepEqual(generateWorld({ random: seededRandom(3), now: NOW, activities: 0 }), []);
  // A single activity is a world too.
  assert.equal(generateWorld({ random: seededRandom(3), now: NOW, activities: 1 }).length, 1);
});

// ----------------------------------------------------------- on a real server

/** Run a test against a fresh server in demo mode, with the four cities on the map. */
function scenario(name: string, fn: (t: TestApp) => Promise<void>, config: Partial<Config> = {}) {
  test(name, async () => {
    const t = await startTestApp(config);
    try {
      await ensureDemoData(t.ctx, { allCities: true });
      await fn(t);
    } finally {
      t.close();
    }
  });
}

async function as(t: TestApp, persona: string): Promise<Client> {
  const c = t.anonymous();
  const res = await c.post('/demo/login-as', { persona });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  c.id = res.body.user.id;
  return c;
}

const PAY = { paymentMethod: 'demo_card_ok' };
const activities = async (c: Client): Promise<any[]> => (await c.get('/activities')).body.activities;
const count = (t: TestApp, sql: string): number => t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`)!.n;
const upcomingSamples = (t: TestApp): number =>
  count(t, `activities a JOIN users u ON u.id = a.host_id WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > '${t.ctx.now().toISOString()}'`);
/** The same box the server looks in when it asks "are there samples around here?". */
const around = (p: { lat: number; lng: number }) => (a: { lat: number; lng: number }) => Math.abs(a.lat - p.lat) < 0.04 && Math.abs(a.lng - p.lng) < 0.06;
const HOST_NAMES = WORLD_HOSTS.map((h) => h.name);
const ofTheWorld = (list: any[]): any[] => list.filter((a) => HOST_NAMES.includes(a.host.displayName));
/** The city of the table a pin on the map belongs to. A hidden address is shown up to 350 m from where it is. */
const cityAt = (pin: { lat: number; lng: number }): WorldCity | undefined => WORLD_CITIES.find((c) => kmApart(c, pin) <= PIN_REACH_KM + 0.36);

test("world: every activity passes the server's own checks when a member posts it", async () => {
  const t = await startTestApp();
  try {
    const host = await t.person('Hana', { verified: true });
    const kinds = new Set<string>();
    for (const seed of [1, 2]) {
      const w = generateWorld({ random: seededRandom(seed), now: t.ctx.now() });
      for (const a of w) {
        const res = await host.post('/activities', { ...a.input, photos: [], featured: a.featured, ...PAY });
        assert.equal(res.status, 201, `"${a.input.title}": ${JSON.stringify(res.body)}`);
        kinds.add(a.template);
      }
    }
    assert.equal(kinds.size, WORLD_TEMPLATES.length, 'every kind of activity was posted');
    // And the check is a real one: the same activity with an age limit and no ID check is turned down.
    const [first] = generateWorld({ random: seededRandom(1), now: t.ctx.now() });
    assert.equal((await host.post('/activities', { ...first.input, photos: [], security: 'open', minAge: 18, ...PAY })).status, 400);
    assert.equal((await host.post('/activities', { ...first.input, photos: [], title: 'x'.repeat(81), ...PAY })).status, 400);
  } finally {
    t.close();
  }
});

scenario('world: planted next to the four cities, which stay as they were', async (t) => {
  const before = await activities(t.anonymous());
  assert.equal(before.length, 4 * SAMPLE_IDS.length);
  const commission = t.platform('commission');
  const photographs = count(t, `images WHERE mime <> '${DRAWING_TYPE}'`);
  const pictures = count(t, 'images');
  const people = count(t, 'users');

  const planted = ensureDemoWorld(t.ctx, { random: seededRandom(5) });
  assert.ok(planted >= WORLD_SIZE.least && planted <= WORLD_SIZE.most, `${planted} activities`);
  const list = await activities(t.anonymous());
  assert.equal(list.length, before.length + planted);
  const theWorld = ofTheWorld(list);
  assert.equal(theWorld.length, planted);

  // The four cities keep theirs, and the people who try the demo keep exactly their own.
  for (const city of t.ctx.config.demoCities) assert.equal(list.filter(around(city)).length, SAMPLE_IDS.length, `${city.name} has the full set`);
  assert.deepEqual(list.filter((a) => !HOST_NAMES.includes(a.host.displayName)).map((a) => a.id).sort(), before.map((a) => a.id).sort());
  assert.equal(list.filter((a) => a.host.displayName === 'Maya').length, 3, 'Maya hosts her three');
  assert.ok(!list.some((a) => ['Demo', 'Sam', 'Lia', 'Tim'].includes(a.host.displayName)));

  // The hosts are sample members the app has drawn a picture for, and no two people share a name.
  assert.equal(count(t, 'users') - people, WORLD_HOSTS.length);
  const names = t.ctx.db.all<{ display_name: string }>('SELECT display_name FROM users').map((u) => u.display_name);
  assert.equal(new Set(names).size, names.length, 'nobody is on screen twice');
  const hosts = t.ctx.db.all<{ display_name: string; is_demo: number; bio: string; id_verified_at: string | null; password_hash: string; mime: string }>(
    `SELECT u.display_name, u.is_demo, u.bio, u.id_verified_at, u.password_hash, i.mime FROM users u JOIN images i ON i.id = u.avatar_image WHERE u.display_name IN (${HOST_NAMES.map(() => '?').join(', ')})`,
    ...HOST_NAMES,
  );
  assert.equal(hosts.length, WORLD_HOSTS.length);
  for (const h of hosts) {
    assert.deepEqual([h.is_demo, h.mime, h.password_hash, Boolean(h.id_verified_at), h.bio.length > 10], [1, DRAWING_TYPE, '!', true, true], `${h.display_name} is a sample member with a drawn picture and no way to log in`);
  }

  // On every continent, each activity in a city of the table.
  const cities = new Map<string, any[]>();
  for (const a of theWorld) {
    const city = cityAt(a);
    assert.ok(city, `"${a.title}" is in a city of the table`);
    assert.ok(a.title.includes(city.name), `"${a.title}" is in ${city.name}`);
    assert.deepEqual([a.approximate, a.address], [true, null], 'the exact spot is not shown to a stranger');
    assert.equal(WORLD_HOSTS.find((h) => h.name === a.host.displayName)!.continent, city.continent);
    assert.ok(a.host.avatarUrl && a.host.verified);
    // Priced in the money of its country, and the pin says the same country on its own.
    const local = currencyOfCountry(city.country)!;
    assert.equal(a.currency, local, `"${a.title}" is priced in ${a.currency}`);
    assert.equal(a.country, city.country, `"${a.title}" says which country it is in`);
    assert.equal(currencyAt(a.lat, a.lng).currency, local, `the pin of "${a.title}" lies in ${city.country}`);
    assert.ok(a.priceCents === 0 || PRICES_USD.some((usd) => fromUsd(usd, local) === a.priceCents), `"${a.title}" costs ${a.priceCents} ${local}`);
    cities.set(city.name, [...(cities.get(city.name) ?? []), a]);
  }
  const continents = countBy([...cities.keys()], (name) => cityOf(name).continent);
  for (const id of CONTINENT_IDS) assert.ok(continents[id] >= 6, `${CONTINENTS[id]}: ${continents[id]} cities`);
  for (const [name, here] of cities) {
    assert.ok(here.length <= 3, `${name} has ${here.length}`);
    // As shown on the map, with hidden addresses shifted: no two pins of a city on top of each other.
    for (const a of here) for (const b of here) if (a !== b) assert.ok(kmApart(a, b) >= 0.25, `${name}: two pins ${kmApart(a, b).toFixed(2)} km apart`);
  }
  for (const demo of t.ctx.config.demoCities) assert.ok(theWorld.every((a) => kmApart(a, demo) > CLEAR_OF_DEMO_CITY_KM - 2), `nothing of the world near ${demo.name}`);

  // What is stored is what the generator made up.
  const made = generateWorld({ random: (() => { const r = seededRandom(5); r(); return r; })(), now: t.ctx.now(), activities: planted });
  const rows = t.ctx.db.all<{ title: string; lat: number; lng: number; address: string; price_cents: number; featured: number; taken: number }>(
    `SELECT a.title, a.lat, a.lng, a.address, a.price_cents, a.featured, (SELECT COUNT(*) FROM tickets k WHERE k.activity_id = a.id AND k.status = 'active') AS taken
       FROM activities a JOIN users u ON u.id = a.host_id WHERE u.display_name IN (${HOST_NAMES.map(() => '?').join(', ')}) ORDER BY a.id`,
    ...HOST_NAMES,
  );
  assert.deepEqual(
    rows.map((r) => [r.title, r.lat, r.lng, r.address, r.price_cents, Boolean(r.featured), r.taken]),
    made.map((a) => [a.input.title, a.input.lat, a.input.lng, a.input.address, a.input.priceCents, a.featured, a.going]),
  );
  assert.ok(theWorld.some((a) => a.spotsLeft < a.capacity) && theWorld.every((a) => a.spotsLeft > 0), 'some have guests, none is sold out');
  assert.equal(t.platform('commission'), commission, 'sample guests are not revenue');

  // Pictures: a photograph only where the app already keeps it, a drawing otherwise, and each stored once.
  assert.equal(count(t, `images WHERE mime <> '${DRAWING_TYPE}'`), photographs, 'no photograph is stored a second time');
  const drawings = new Set(made.filter((a) => a.picture?.drawn).map((a) => a.picture!.scene)).size;
  assert.equal(count(t, 'images') - pictures, WORLD_HOSTS.length + drawings, 'a picture for every host and one copy of every drawing');
  const covers = countBy(theWorld, (a) => (a.coverUrl ? 'with' : 'without'));
  assert.equal(covers.with, made.filter((a) => a.picture).length);
  assert.ok(covers.without > 20, 'where no picture is honest there is none');
  const cover = await t.anonymous().download(theWorld.find((a) => a.coverUrl).coverUrl);
  assert.ok(cover.status === 200 && cover.bytes.length > 2000, 'and the picture is there');

  // Planting again adds nothing.
  assert.equal(ensureDemoWorld(t.ctx, { random: seededRandom(6) }), 0);
  assert.equal(ensureDemoWorld(t.ctx), 0);
  assert.equal((await activities(t.anonymous())).length, list.length);
  assert.equal(count(t, 'images') - pictures, WORLD_HOSTS.length + drawings);
});

scenario('world: a visitor finds them, sees the rough area, and gets the meeting point after joining', async (t) => {
  ensureDemoWorld(t.ctx, { random: seededRandom(11) });
  const me = await as(t, 'you');
  // Searching for a city finds what is on there.
  const inLagos = (await me.get('/activities?q=Lagos')).body.activities;
  const everything = ofTheWorld(await activities(me));
  assert.deepEqual(inLagos.map((a: any) => a.id).sort(), everything.filter((a) => a.title.includes('Lagos')).map((a) => a.id).sort());

  // Only what is in view is loaded: around Tokyo, nothing of New York.
  const tokyo = cityOf('Tokyo');
  const near = (await me.get(`/activities?bbox=${tokyo.lat - 5},${tokyo.lng - 5},${tokyo.lat + 5},${tokyo.lng + 5}`)).body.activities;
  assert.ok(near.length < everything.length / 4 && near.every((a: any) => kmApart(a, tokyo) < 900), `${near.length} around Tokyo`);

  const free = everything.find((a) => a.priceCents === 0 && a.security === 'open' && a.spotsLeft > 1);
  const city = cityAt(free)!;
  const seen = (await me.get(`/activities/${free.id}`)).body.activity;
  assert.deepEqual([seen.approximate, seen.address], [true, null]);
  assert.ok(seen.description.length > 40 && !/[{}]/.test(seen.description));
  assert.equal((await me.post(`/activities/${free.id}/join`, PAY)).status, 201);
  const joined = (await me.get(`/activities/${free.id}`)).body.activity;
  assert.deepEqual([joined.approximate, joined.address], [false, `Sample meeting point near the centre of ${city.name}`]);
  assert.ok(kmApart(joined, city) <= PIN_REACH_KM + 0.002, 'the meeting point is within a kilometre of the centre');
  assert.ok(kmApart(joined, seen) >= 0.14 && kmApart(joined, seen) <= 0.36, 'and was shown a few hundred metres off before');

  // One that costs something, with an ID check at the door: the demo visitor has a verified ID and a card.
  const paid = everything.find((a) => a.priceCents > 0 && a.security === 'verified' && a.spotsLeft > 1);
  const res = await me.post(`/activities/${paid.id}/join`, PAY);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  // The host's profile shows a handful of activities, not a whole continent's.
  const profile = (await me.get(`/users/${paid.host.id}`)).body.profile;
  assert.equal(profile.user.displayName, paid.host.displayName);
  assert.ok(profile.bio.length > 10 && profile.activities.length >= 1 && profile.activities.length <= 24);
  const hostsMost = Math.max(...Object.values(countBy(everything, (a) => a.host.displayName)));
  assert.ok(hostsMost <= 24, `the busiest host has ${hostsMost}`);
});

scenario('world: as activities end the world is filled up again, in cities that have nothing left', async (t) => {
  const first = ensureDemoWorld(t.ctx, { random: seededRandom(21) });
  const guest = t.anonymous();
  const worldNow = async (): Promise<any[]> => ofTheWorld(await activities(guest));

  // An hour later hardly anything has ended, and nothing is added.
  t.advance(HOUR);
  assert.equal(ensureDemoWorld(t.ctx, { random: seededRandom(22) }), 0);

  // Three days on a good part of the week is over.
  t.advance(3 * 24 * HOUR);
  const left = await worldNow();
  assert.ok(left.length < WORLD_SIZE.least && left.length > first / 4, `${left.length} of ${first} are left`);
  const citiesLeft = new Set(left.map((a) => cityAt(a)!.name));
  const added = ensureDemoWorld(t.ctx, { random: seededRandom(23) });
  const topped = await worldNow();
  assert.equal(topped.length, left.length + added);
  assert.ok(topped.length >= WORLD_SIZE.least && topped.length <= WORLD_SIZE.most, `${topped.length} after the top-up`);
  const fresh = topped.filter((a) => !left.some((b) => b.id === a.id));
  assert.ok(fresh.every((a) => !citiesLeft.has(cityAt(a)!.name)), 'new ones only where nothing was on');
  assert.ok(fresh.every((a) => Date.parse(a.startsAt) > t.ctx.now().getTime()), 'and all of them still to come');
  const perCity = countBy(topped, (a) => cityAt(a)!.name);
  assert.ok(Math.max(...Object.values(perCity)) <= 3);
  const continents = countBy(Object.keys(perCity), (name) => cityOf(name).continent);
  for (const id of CONTINENT_IDS) assert.ok(continents[id] >= 6, `${CONTINENTS[id]}: ${continents[id]} cities`);
  assert.equal(ensureDemoWorld(t.ctx), 0, 'full again');

  // Ten days on everything is over, and the next start brings the four cities and a whole new world.
  t.advance(10 * 24 * HOUR);
  assert.equal((await activities(guest)).length, 0);
  await ensureDemoData(t.ctx, { allCities: true });
  const again = ensureDemoWorld(t.ctx, { random: seededRandom(24) });
  assert.ok(again >= WORLD_SIZE.least && again <= WORLD_SIZE.most);
  const list = await activities(guest);
  assert.equal(list.length, 4 * SAMPLE_IDS.length + again);
  assert.equal(count(t, `users WHERE display_name IN (${HOST_NAMES.map((n) => `'${n}'`).join(', ')})`), WORLD_HOSTS.length, 'the same hosts as before');
});

scenario('world: it keeps to the ceiling all sample activities share', async (t) => {
  ensureDemoWorld(t.ctx, { random: seededRandom(31) });
  const me = await as(t, 'you');
  /** Drop sample activities in the middle of the ocean, place after place, until the map is full. */
  let place = 0;
  const fillTheMap = async (): Promise<void> => {
    for (;;) {
      const res = await me.post('/demo/populate', { lat: -40 + (place % 20), lng: -150 + 2 * Math.floor(place++ / 20), tzOffsetMinutes: 0 });
      if (res.status === 409 && res.body.error.code === 'demo_full') return;
      assert.equal(res.status, 201, JSON.stringify(res.body));
    }
  };
  await fillTheMap();
  assert.ok(upcomingSamples(t) > MAX_UPCOMING_SAMPLES - SAMPLE_IDS.length && upcomingSamples(t) <= MAX_UPCOMING_SAMPLES);

  // Half the world is called off, and visitors fill the room that makes with samples of their own.
  const hosts = t.ctx.db.all<{ id: number }>(`SELECT id FROM users WHERE display_name IN (${HOST_NAMES.map(() => '?').join(', ')})`, ...HOST_NAMES).map((u) => u.id);
  const theirs = t.ctx.db.all<{ id: number }>(`SELECT id FROM activities WHERE host_id IN (${hosts.join(', ')}) ORDER BY id`);
  for (const a of theirs.slice(0, Math.ceil(theirs.length / 2))) t.ctx.db.run(`UPDATE activities SET status = 'cancelled' WHERE id = ?`, a.id);
  await fillTheMap();
  const room = MAX_UPCOMING_SAMPLES - upcomingSamples(t);
  assert.ok(room >= 0 && room < SAMPLE_IDS.length);
  const worldLeft = theirs.length - Math.ceil(theirs.length / 2);
  assert.ok(worldLeft < WORLD_SIZE.least - SAMPLE_IDS.length, 'the world would like a good many more');

  assert.equal(ensureDemoWorld(t.ctx, { random: seededRandom(32) }), room, 'it takes the room there is and no more');
  assert.equal(upcomingSamples(t), MAX_UPCOMING_SAMPLES);
  assert.equal(ensureDemoWorld(t.ctx, { random: seededRandom(33) }), 0);
  assert.equal(upcomingSamples(t), MAX_UPCOMING_SAMPLES);
  // The list every screen reads from still holds all of it: the samples, and the three a persona hosts.
  const list = await activities(me);
  assert.equal(list.length, count(t, `activities WHERE status = 'active'`));
  assert.ok(list.length >= MAX_UPCOMING_SAMPLES && list.length < 500, `${list.length} activities fit the list`);
});

scenario('world: a server that opens its map somewhere else keeps the world clear of there too', async (t) => {
  const paris = cityOf('Paris');
  assert.ok(kmApart(paris, t.ctx.config.mapCenter) < 5);
  for (const seed of [41, 42, 43, 44]) {
    t.ctx.db.run(`UPDATE activities SET status = 'cancelled' WHERE host_id IN (SELECT id FROM users WHERE display_name IN (${HOST_NAMES.map((n) => `'${n}'`).join(', ')}))`);
    ensureDemoWorld(t.ctx, { random: seededRandom(seed) });
    const list = ofTheWorld(await activities(t.anonymous()));
    assert.ok(list.length >= WORLD_SIZE.least);
    assert.ok(list.every((a) => kmApart(a, paris) > CLEAR_OF_DEMO_CITY_KM), `seed ${seed}: nothing of the world in Paris, where the home samples are`);
    assert.ok(!list.some((a) => a.title.includes('Paris')));
  }
}, { mapCenter: { lat: 48.8566, lng: 2.3522, zoom: 13 } });

test('world: outside demo mode nothing is planted', async () => {
  const t = await startTestApp({ demoMode: false });
  try {
    assert.equal(ensureDemoWorld(t.ctx, { random: seededRandom(1) }), 0);
    assert.equal(count(t, 'users') + count(t, 'activities') + count(t, 'images'), 0);
  } finally {
    t.close();
  }
});

test('world: switching demo mode off takes the world off the map with the rest', async () => {
  const t = await startTestApp();
  try {
    await ensureDemoData(t.ctx, { allCities: true });
    ensureDemoWorld(t.ctx, { random: seededRandom(51) });
    assert.ok((await activities(t.anonymous())).length > 4 * SAMPLE_IDS.length + 100);
    t.ctx.config.demoMode = false;
    await ensureDemoData(t.ctx, { allCities: true });
    assert.equal(ensureDemoWorld(t.ctx), 0);
    assert.equal((await activities(t.anonymous())).length, 0);
  } finally {
    t.close();
  }
});
