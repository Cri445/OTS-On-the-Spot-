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
 * How far a clock on the wall can be from the sun's time where it hangs, in
 * minutes. Clocks run ahead of the sun far more than behind it: Madrid in
 * summer by two and a quarter hours, the far west of China by three, the
 * north-west of Greenland in summer by a little over three and a half. The
 * other way an hour is the most there is, at the eastern end of China and of
 * India.
 */
export const CLOCK_VERSUS_SUN = { behind: 90, ahead: 225 };

/**
 * Whether a clock could hang at a longitude at all, going by the sun alone.
 * Two clocks a whole day apart show the same hour, so the Line Islands,
 * fourteen hours ahead of UTC and ten and a half behind by the sun, pass.
 */
export function fitsTheSun(offset: number, lng: number): boolean {
  const ahead = ((((offset - sunOffsetMinutes(lng) + 720) % 1440) + 1440) % 1440) - 720;
  return ahead >= -CLOCK_VERSUS_SUN.behind && ahead <= CLOCK_VERSUS_SUN.ahead;
}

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
 * clocks kept in the country, as far as the runtime knows them, and it is no
 * further from the sun's time at that longitude than a clock ever is. The
 * second part tells the clock of Los Angeles from that of New York, which
 * are both clocks of one country. Where the runtime knows nothing about the
 * country, or the place is out at sea, the sun decides alone.
 */
export function canBeClockAt(offset: number, place: { lng: number; country: string | null }, at: number): boolean {
  const clocks = clocksOfCountry(place.country, at);
  return (!clocks || clocks.includes(offset)) && fitsTheSun(offset, place.lng);
}

/**
 * What somebody whose own clock is `own` minutes ahead of UTC can know about
 * the clock at a place, without asking anyone:
 *
 *  - 'same': nothing speaks against their clock being the one kept there;
 *  - a number: the country keeps one clock, this one, and it is not theirs;
 *  - 'other': theirs cannot be the clock there, and which one is cannot be
 *    said: the country keeps several, or nothing is known but the sun.
 *
 * `known` is the clock already written down for this very place and moment
 * and stood behind by the server: that of an activity somebody is editing
 * without moving its pin or its start. It is not guessed at again. Without it
 * a host who changed a title from a hotel room an hour to the west would put
 * the clock of the hotel on an activity in New York.
 */
export function clockAtPlace(own: number, place: { lng: number; country: string | null }, at: number, known: number | null = null): 'same' | 'other' | number {
  if (known !== null) return known === own ? 'same' : known;
  if (canBeClockAt(own, place, at)) return 'same';
  const clocks = clocksOfCountry(place.country, at);
  return clocks?.length === 1 && fitsTheSun(clocks[0], place.lng) ? clocks[0] : 'other';
}
