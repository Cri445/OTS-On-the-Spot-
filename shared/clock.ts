/*
 * The clocks of places. An activity happens somewhere, and the hour that
 * matters to whoever goes is the hour on the wall there. This file works out
 * how far a clock is from UTC with the time zones the runtime knows (Intl,
 * in Node and in every browser), and nothing else: no table of its own and
 * no network. Safe for the client.
 *
 * An offset is in minutes east of UTC throughout: 60 for Zürich in winter,
 * 540 for Seoul, -600 for Honolulu.
 */

const MINUTE_MS = 60_000;

/** One formatter for every zone asked about. Null for a zone the runtime does not know. */
const zoneFormats = new Map<string, Intl.DateTimeFormat | null>();

function zoneFormat(timeZone: string): Intl.DateTimeFormat | null {
  let made = zoneFormats.get(timeZone);
  if (made === undefined) {
    try {
      made = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    } catch {
      // A RangeError: no such zone here.
      made = null;
    }
    zoneFormats.set(timeZone, made);
  }
  return made;
}

/**
 * How far the clock of an IANA time zone ("Asia/Seoul") is ahead of UTC at a
 * moment, in minutes, summer time included. Null where the runtime does not
 * know the zone, or none was given.
 */
export function zoneOffsetMinutes(timeZone: string | null | undefined, at: number): number | null {
  const format = timeZone ? zoneFormat(timeZone) : null;
  if (!format || !Number.isFinite(at)) return null;
  const read: Record<string, number> = {};
  for (const part of format.formatToParts(at)) read[part.type] = Number(part.value);
  // What the clock there shows, read as if it were UTC. The difference is how far it is ahead.
  const wall = Date.UTC(read.year, read.month - 1, read.day, read.hour % 24, read.minute, read.second);
  return Math.round((wall - Math.floor(at / 1000) * 1000) / MINUTE_MS);
}

/**
 * The moment the clock of a zone shows a date and an hour. `wall` is that
 * date and hour written as if it were UTC (Date.UTC(2026, 11, 29, 19, 0) for
 * 19:00 on 29 December). Null where the runtime does not know the zone. An
 * hour that the clock skips when summer time begins gives the moment an hour
 * on; one it shows twice gives one of the two.
 */
export function zoneMoment(timeZone: string | null | undefined, wall: number): number | null {
  const first = zoneOffsetMinutes(timeZone, wall);
  if (first === null) return null;
  // The offset is that of the moment looked for, which is not known yet: a guess, then one or two corrections.
  let offset = zoneOffsetMinutes(timeZone, wall - first * MINUTE_MS)!;
  for (let round = 0; round < 2; round++) {
    const there = zoneOffsetMinutes(timeZone, wall - offset * MINUTE_MS)!;
    if (there === offset) break;
    offset = there;
  }
  return wall - offset * MINUTE_MS;
}

/** The time the sun keeps at a longitude, as minutes east of UTC: fifteen degrees to the hour. */
export const sunOffsetMinutes = (lng: number): number => (lng / 15) * 60;

/**
 * No clock on Earth is further than this from the sun's time where it hangs.
 * The far west of China and the north-west of Greenland in summer come
 * closest, with a little over three and a half hours.
 */
export const FARTHEST_FROM_SUN_MINUTES = 240;

/** The time zones of a country as the runtime lists them, by two-letter code. Null where it has no such list. */
const zonesFound = new Map<string, readonly string[] | null>();

function zonesOfCountry(country: string): readonly string[] | null {
  const code = country.toUpperCase();
  let zones = zonesFound.get(code);
  if (zones === undefined) {
    zones = null;
    try {
      // Newer runtimes have the method, those of the years before a property of the same content. Older ones have neither.
      const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & { getTimeZones?: () => string[] | undefined; timeZones?: string[] };
      const listed = typeof locale.getTimeZones === 'function' ? locale.getTimeZones() : locale.timeZones;
      if (Array.isArray(listed) && listed.length > 0) zones = listed;
    } catch {
      // Not a code the runtime can read.
    }
    zonesFound.set(code, zones);
  }
  return zones;
}

/** Answers already given by `clocksOfCountry`, by country and quarter of an hour. Clocks change on the quarter hour at the finest. */
const clocksFound = new Map<string, readonly number[] | null>();
const QUARTER_MS = 15 * MINUTE_MS;

/**
 * Every clock kept in a country at a moment, as offsets: one for Japan, six
 * for the United States. Null where the runtime cannot say: it has no list of
 * a country's time zones, or the code is none it knows.
 */
export function clocksOfCountry(country: string | null | undefined, at: number): readonly number[] | null {
  if (!country || !Number.isFinite(at)) return null;
  const key = `${country.toUpperCase()} ${Math.floor(at / QUARTER_MS)}`;
  let clocks = clocksFound.get(key);
  if (clocks === undefined) {
    const offsets = new Set<number>();
    for (const zone of zonesOfCountry(country) ?? []) {
      const offset = zoneOffsetMinutes(zone, at);
      if (offset !== null) offsets.add(offset);
    }
    clocks = offsets.size > 0 ? [...offsets].sort((a, b) => a - b) : null;
    if (clocksFound.size >= 20_000) clocksFound.clear();
    clocksFound.set(key, clocks);
  }
  return clocks;
}

/**
 * Whether an offset can be the clock of a place at a moment: it is one of the
 * clocks kept in the country, as far as the runtime knows them. Where it
 * knows nothing about the country, or the place is out at sea, the offset has
 * to be within four hours of the sun's time at that longitude, which every
 * real clock is. Two clocks a whole day apart show the same hour, so the Line
 * Islands, fourteen hours ahead of UTC and ten behind by the sun, pass.
 */
export function canBeClockAt(offset: number, place: { lng: number; country: string | null }, at: number): boolean {
  const clocks = clocksOfCountry(place.country, at);
  if (clocks) return clocks.includes(offset);
  const apart = Math.abs(offset - sunOffsetMinutes(place.lng)) % 1440;
  return Math.min(apart, 1440 - apart) <= FARTHEST_FROM_SUN_MINUTES;
}
