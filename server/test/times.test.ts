import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canBeClockAt, clockAtPlace, clocksOfCountry, fitsTheSun, zoneMoment, zoneOffsetMinutes } from '../../shared/clock';
import {
  LOCAL_TIME, dayLabel, formatDateTime, formatDay, formatDuration, formatExact, formatStart, formatTime, formatWhen, isLocalTime, startElsewhere, timingLabel, type Reader,
} from '../../src/lib/format';
import { clockOfPlace } from '../activities';
import { ensureDemoData } from '../demo';
import { clockOfCity, ensureDemoWorld, seededRandom } from '../demo-world';
import { WORLD_CITIES } from '../demo-world-cities';
import { countryOfPin } from '../money';
import { HOUR, MINUTE, startTestApp, type TestApp } from './helpers';

/** Run a test against a fresh server and database. */
function scenario(name: string, fn: (t: TestApp) => Promise<void>, config = {}) {
  test(name, async () => {
    const t = await startTestApp(config);
    try {
      await fn(t);
    } finally {
      t.close();
    }
  });
}

/** Readers in three places, all of them writing dates the same way so that one text can be demanded of them. */
const IN_UTC: Reader = { timeZone: 'UTC', locale: 'en-US' };
const IN_ZURICH: Reader = { timeZone: 'Europe/Zurich', locale: 'en-US' };
const IN_LOS_ANGELES: Reader = { timeZone: 'America/Los_Angeles', locale: 'en-US' };
const ELSEWHERE = [IN_UTC, IN_ZURICH, IN_LOS_ANGELES];
/** Some runtimes put a narrow space before "PM". What is demanded here are the words. */
const plain = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');
const at = (iso: string): Date => new Date(iso);

/** An activity that starts when the clock on the wall of a time zone shows this, with the clock of that zone on it as the server sends it. */
function activityIn(zone: string, wall: string, hours = 2): { startsAt: string; endsAt: string; utcOffsetMinutes: number; status: 'active' } {
  const start = zoneMoment(zone, Date.parse(`${wall}:00.000Z`))!;
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + hours * HOUR).toISOString(), utcOffsetMinutes: zoneOffsetMinutes(zone, start)!, status: 'active' };
}

test('clocks: how far a time zone is from UTC, and the moment its clock shows an hour', () => {
  const winter = Date.parse('2026-12-28T12:00:00.000Z');
  const summer = Date.parse('2026-06-28T12:00:00.000Z');
  const offsets = (zone: string): (number | null)[] => [zoneOffsetMinutes(zone, winter), zoneOffsetMinutes(zone, summer)];
  assert.deepEqual(offsets('Asia/Seoul'), [540, 540]);
  assert.deepEqual(offsets('Pacific/Auckland'), [780, 720]);
  assert.deepEqual(offsets('Pacific/Honolulu'), [-600, -600]);
  assert.deepEqual(offsets('Europe/Zurich'), [60, 120]);
  assert.deepEqual(offsets('America/Los_Angeles'), [-480, -420]);
  assert.deepEqual(offsets('Asia/Kathmandu'), [345, 345]);
  assert.deepEqual(offsets('UTC'), [0, 0]);
  // A zone nobody has heard of, and none at all.
  assert.deepEqual([zoneOffsetMinutes('Nowhere/Made_Up', winter), zoneOffsetMinutes('', winter), zoneOffsetMinutes(undefined, winter), zoneOffsetMinutes(null, winter)], [null, null, null, null]);
  assert.equal(zoneOffsetMinutes('Asia/Seoul', Number.NaN), null);

  const moment = (zone: string, wall: string): string | null => {
    const found = zoneMoment(zone, Date.parse(`${wall}:00.000Z`));
    return found === null ? null : new Date(found).toISOString();
  };
  assert.equal(moment('Asia/Seoul', '2026-12-29T19:00'), '2026-12-29T10:00:00.000Z');
  assert.equal(moment('Pacific/Honolulu', '2026-12-28T19:00'), '2026-12-29T05:00:00.000Z');
  // The day before and the day after the clocks go back in Zürich (25 October 2026): the same hour on the wall, an hour apart by UTC.
  assert.equal(moment('Europe/Zurich', '2026-10-24T19:00'), '2026-10-24T17:00:00.000Z');
  assert.equal(moment('Europe/Zurich', '2026-10-25T19:00'), '2026-10-25T18:00:00.000Z');
  // And around the night they go forward (29 March 2026). Half past two does not exist that night: it is half past three.
  assert.equal(moment('Europe/Zurich', '2026-03-28T19:00'), '2026-03-28T18:00:00.000Z');
  assert.equal(moment('Europe/Zurich', '2026-03-29T19:00'), '2026-03-29T17:00:00.000Z');
  assert.equal(moment('Europe/Zurich', '2026-03-29T02:30'), '2026-03-29T01:30:00.000Z');
  assert.equal(moment('Nowhere/Made_Up', '2026-03-29T02:30'), null);
});

test('clocks: which clocks a country keeps, and whether an offset can be the clock of a place', () => {
  const winter = Date.parse('2026-12-28T12:00:00.000Z');
  const summer = Date.parse('2026-06-28T12:00:00.000Z');
  assert.deepEqual([clocksOfCountry('JP', winter), clocksOfCountry('KR', summer), clocksOfCountry('IN', winter)], [[540], [540], [330]]);
  assert.deepEqual([clocksOfCountry('CH', winter), clocksOfCountry('ch', summer), clocksOfCountry('GB', winter), clocksOfCountry('GB', summer)], [[60], [120], [0], [60]]);
  // A country with more than one: every one of them, each once.
  const states = clocksOfCountry('US', winter)!;
  assert.ok([-600, -480, -360, -300].every((clock) => states.includes(clock)) && !states.includes(-240) && new Set(states).size === states.length, String(states));
  assert.ok(clocksOfCountry('US', summer)!.includes(-240));
  assert.deepEqual([clocksOfCountry('ZZ', winter), clocksOfCountry(null, winter), clocksOfCountry('', winter), clocksOfCountry('JP', Number.NaN)], [null, null, null, null]);

  const seoul = { lng: 126.98, country: 'KR' };
  assert.ok(canBeClockAt(540, seoul, winter));
  assert.ok(!canBeClockAt(60, seoul, winter), 'the clock of a laptop in Zürich is not the clock of Seoul');
  assert.ok(!canBeClockAt(480, seoul, winter), 'nor is the one of Beijing next door');
  const zurich = { lng: 8.54, country: 'CH' };
  assert.deepEqual([60, 120, 0, -480].map((clock) => canBeClockAt(clock, zurich, winter)), [true, false, false, false]);
  assert.deepEqual([60, 120, 0, -480].map((clock) => canBeClockAt(clock, zurich, summer)), [false, true, false, false]);
  // In a country with several clocks the sun tells them apart as far as it can: New York may keep its own clock or
  // that of Chicago next door, not that of Los Angeles, and nothing that is no clock of the country at all.
  const newYork = { lng: -73.99, country: 'US' };
  assert.deepEqual([-300, -360, -480, -600, 0, 60, 330].map((clock) => canBeClockAt(clock, newYork, winter)), [true, true, false, false, false, false, false]);
  // The other way round it cannot tell: a clock three hours ahead of the sun is what the west of China keeps.
  assert.deepEqual([-480, -420, -300, -240].map((clock) => canBeClockAt(clock, { lng: -118.24, country: 'US' }, winter)), [true, true, true, false]);
  // Out at sea, and in a country the runtime has no list for, the sun decides alone, whatever the day.
  const atSea = { lng: -40, country: null };
  assert.deepEqual([-300, -240, -180, -120, 0, 60, 120, 540].map((clock) => canBeClockAt(clock, atSea, winter)), [false, true, true, true, true, true, false, false]);
  assert.ok(canBeClockAt(840, { lng: -157.4, country: null }, winter), 'the Line Islands: fourteen hours ahead, ten and a half behind by the sun');
  assert.ok(canBeClockAt(60, { lng: 21.17, country: 'XK' }, winter) && !canBeClockAt(540, { lng: 21.17, country: 'XK' }, winter));
  // The clocks that are furthest from the sun are still clocks: Madrid and the west of Spain in summer, Kashgar on
  // the time of Beijing, the north-west of Greenland in summer, Nome in Alaska, and the eastern end of China.
  for (const [offset, lng] of [[120, -3.7], [120, -9.26], [480, 75.99], [-60, -69.23], [-480, -165.4], [480, 134.3], [330, 97]]) {
    assert.ok(fitsTheSun(offset, lng), `${offset} minutes from UTC at ${lng} degrees east`);
  }
  assert.ok(!fitsTheSun(60, 126.98) && !fitsTheSun(540, 8.54) && !fitsTheSun(-480, -73.99));
});

test('clocks: what a host can know about the clock at a pin from their own', () => {
  const winter = Date.parse('2026-12-28T12:00:00.000Z');
  const summer = Date.parse('2026-06-28T12:00:00.000Z');
  const zurich = { lng: 8.54, country: 'CH' };
  const seoul = { lng: 126.98, country: 'KR' };
  const athens = { lng: 23.73, country: 'GR' };
  const newYork = { lng: -73.99, country: 'US' };
  // At home, and in a country that keeps the same clock: nothing to say.
  assert.equal(clockAtPlace(60, zurich, winter), 'same');
  assert.equal(clockAtPlace(120, zurich, summer), 'same');
  assert.equal(clockAtPlace(60, { lng: 13.4, country: 'DE' }, winter), 'same');
  assert.equal(clockAtPlace(60, { lng: 3.39, country: 'NG' }, winter), 'same', 'Lagos keeps the clock of Zürich in winter');
  // A country with one clock that is not the host's: that clock, to the minute, summer time included.
  assert.equal(clockAtPlace(60, seoul, winter), 540);
  assert.equal(clockAtPlace(60, athens, winter), 120);
  assert.equal(clockAtPlace(120, athens, summer), 180);
  assert.equal(clockAtPlace(120, { lng: 3.39, country: 'NG' }, summer), 60, 'in summer Lagos is an hour behind Zürich');
  assert.equal(clockAtPlace(60, { lng: 85.32, country: 'NP' }, winter), 345);
  assert.equal(clockAtPlace(-480, zurich, winter), 60);
  // A country with several: from Zürich it is none of them, and which one is not known. From Chicago it might be the same.
  assert.equal(clockAtPlace(60, newYork, winter), 'other');
  assert.equal(clockAtPlace(-480, newYork, winter), 'other', 'the clock of Los Angeles is too far behind the sun of New York');
  assert.equal(clockAtPlace(-360, newYork, winter), 'same');
  assert.equal(clockAtPlace(-300, newYork, winter), 'same');
  // Nothing known about the country (not asked yet, out at sea, or a runtime without lists): only the sun speaks.
  assert.equal(clockAtPlace(60, { lng: 126.98, country: null }, winter), 'other');
  assert.equal(clockAtPlace(60, { lng: 23.73, country: null }, winter), 'same', 'an hour off cannot be told by the sun');
  assert.equal(clockAtPlace(60, { lng: -40, country: null }, winter), 'same');
  // The clock that was written down with an activity and is stood behind is not guessed at again when it is edited:
  // from Chicago the clock of New York stays that of New York, and from Zürich it is known after all.
  assert.equal(clockAtPlace(-360, newYork, winter, -300), -300);
  assert.equal(clockAtPlace(60, newYork, winter, -300), -300);
  assert.equal(clockAtPlace(-300, newYork, winter, -300), 'same');
  assert.equal(clockAtPlace(60, seoul, winter, 540), 540);
  assert.equal(clockAtPlace(-360, newYork, winter, null), 'same', 'nothing written down: as without');
});

test('times: an activity elsewhere is read on the clock of its place, marked as local time', () => {
  // Monday 28 December 2026, 20:00 UTC: nine in the evening in Zürich, noon in Los Angeles, five on Tuesday morning in Seoul.
  const now = at('2026-12-28T20:00:00.000Z');
  const walk = activityIn('Asia/Seoul', '2026-12-29T19:00');
  assert.equal(walk.utcOffsetMinutes, 540);
  assert.equal(LOCAL_TIME, 'local time');
  for (const reader of ELSEWHERE) {
    const who = reader.timeZone!;
    // Tuesday evening in Seoul is today there, whatever day the reader is on.
    assert.equal(plain(formatStart(walk, now, reader)), 'Today 7:00 PM local time', who);
    assert.equal(plain(formatWhen(walk, now, reader)), 'Today · 7:00 PM – 9:00 PM local time', who);
    assert.equal(plain(formatDateTime(walk.startsAt, walk.utcOffsetMinutes, reader)), 'Tue, Dec 29, 7:00 PM local time', who);
    assert.equal(plain(formatTime(walk.startsAt, walk.utcOffsetMinutes, reader)), '7:00 PM', who);
    assert.equal(dayLabel(walk.startsAt, now, walk.utcOffsetMinutes, reader), 'Today', who);
    assert.equal(plain(formatExact(walk.startsAt, walk.utcOffsetMinutes, reader)), '12/29/2026, 7:00:00 PM', who);
    assert.ok(isLocalTime(walk.startsAt, walk.utcOffsetMinutes, reader), who);
  }
  // What each of them would have read before: the same moment on their own clock, and nothing says whose.
  const own = { ...walk, utcOffsetMinutes: null };
  assert.deepEqual(ELSEWHERE.map((reader) => plain(formatStart(own, now, reader))), ['Tomorrow 10:00 AM', 'Tomorrow 11:00 AM', 'Tomorrow 2:00 AM']);
  // Somebody in Seoul reads it as ever.
  const there: Reader = { timeZone: 'Asia/Seoul', locale: 'en-US' };
  assert.equal(plain(formatStart(walk, now, there)), 'Today 7:00 PM');
  assert.equal(plain(formatWhen(walk, now, there)), 'Today · 7:00 PM – 9:00 PM');
  assert.ok(!isLocalTime(walk.startsAt, walk.utcOffsetMinutes, there));

  // A morning run in Christchurch on Wednesday, thirteen hours ahead of UTC in its summer: tomorrow there.
  const run = activityIn('Pacific/Auckland', '2026-12-30T07:00', 1);
  assert.equal(run.utcOffsetMinutes, 780);
  for (const reader of ELSEWHERE) {
    assert.equal(plain(formatStart(run, now, reader)), 'Tomorrow 7:00 AM local time', reader.timeZone);
    assert.equal(plain(formatWhen(run, now, reader)), 'Tomorrow · 7:00 AM – 8:00 AM local time', reader.timeZone);
  }
  assert.deepEqual(ELSEWHERE.map((reader) => plain(formatStart({ ...run, utcOffsetMinutes: null }, now, reader))), ['Tomorrow 6:00 PM', 'Tomorrow 7:00 PM', 'Tomorrow 10:00 AM']);

  // Sunset in Honolulu on Monday, ten hours behind: today there, and already tomorrow morning for Zürich.
  const sunset = activityIn('Pacific/Honolulu', '2026-12-28T18:30', 1.5);
  assert.equal(sunset.utcOffsetMinutes, -600);
  for (const reader of ELSEWHERE) assert.equal(plain(formatWhen(sunset, now, reader)), 'Today · 6:30 PM – 8:00 PM local time', reader.timeZone);
  assert.deepEqual(ELSEWHERE.map((reader) => plain(formatStart({ ...sunset, utcOffsetMinutes: null }, now, reader))), ['Tomorrow 4:30 AM', 'Tomorrow 5:30 AM', 'Today 8:30 PM']);

  // Further off than tomorrow it is the date of the place: Saturday in Seoul is still Friday in Los Angeles.
  const later = activityIn('Asia/Seoul', '2027-01-02T08:00');
  for (const reader of ELSEWHERE) assert.equal(plain(formatStart(later, now, reader)), 'Sat, Jan 2 8:00 AM local time', reader.timeZone);
  assert.equal(plain(formatStart({ ...later, utcOffsetMinutes: null }, now, IN_LOS_ANGELES)), 'Fri, Jan 1 3:00 PM');
});

test('times: today and tomorrow go by the calendar of the place, across midnight and across the date line', () => {
  // Half past midnight in Seoul, seen at eleven the evening before there: tomorrow, though it is this afternoon in Zürich.
  const late = activityIn('Asia/Seoul', '2026-12-30T00:30', 1.5);
  const before = at('2026-12-29T14:00:00.000Z');
  assert.equal(plain(formatWhen(late, before, IN_ZURICH)), 'Tomorrow · 12:30 AM – 2:00 AM local time');
  assert.equal(plain(formatStart({ ...late, utcOffsetMinutes: null }, before, IN_ZURICH)), 'Today 4:30 PM');
  // An hour and a half later it is past midnight there, and the same activity is today's.
  assert.equal(plain(formatWhen(late, at('2026-12-29T15:10:00.000Z'), IN_ZURICH)), 'Today · 12:30 AM – 2:00 AM local time');
  // A party that runs past midnight ends on the same clock it started on.
  assert.equal(plain(formatWhen(activityIn('Asia/Seoul', '2026-12-29T23:00', 3), before, IN_LOS_ANGELES)), 'Today · 11:00 PM – 2:00 AM local time');

  // The date line. Tuesday 1:30 in the morning in Christchurch is Monday 4:30 in Los Angeles, the day before.
  const early = at('2026-12-28T12:30:00.000Z');
  const dinner = activityIn('Pacific/Auckland', '2026-12-29T19:00');
  assert.equal(plain(formatStart(dinner, early, IN_LOS_ANGELES)), 'Today 7:00 PM local time');
  assert.equal(plain(formatStart({ ...dinner, utcOffsetMinutes: null }, early, IN_LOS_ANGELES)), 'Today 10:00 PM');
  // The other way round: Monday evening in Honolulu, read in Christchurch, where it is Tuesday already.
  const inChristchurch: Reader = { timeZone: 'Pacific/Auckland', locale: 'en-US' };
  const luau = activityIn('Pacific/Honolulu', '2026-12-28T19:00');
  assert.equal(plain(formatStart(luau, early, inChristchurch)), 'Today 7:00 PM local time');
  assert.equal(plain(formatStart({ ...luau, utcOffsetMinutes: null }, early, inChristchurch)), 'Today 6:00 PM');
  assert.equal(plain(formatStart(luau, at('2026-12-28T09:00:00.000Z'), inChristchurch)), 'Tomorrow 7:00 PM local time', 'Sunday night in Honolulu, Monday evening is tomorrow');
  // Samoa keeps the calendar of New Zealand though the sun puts it with Hawaii: a day ahead of what its longitude says.
  const apia = activityIn('Pacific/Apia', '2026-12-29T09:00');
  assert.equal(apia.utcOffsetMinutes, 780);
  assert.equal(plain(formatStart(apia, early, IN_UTC)), 'Today 9:00 AM local time');

  // What is over is said with its day there, marked where the reader's own calendar calls that day something else.
  const done = activityIn('Asia/Seoul', '2026-12-29T20:00');
  const after = at('2026-12-29T18:00:00.000Z');
  assert.equal(formatDay(done, after, IN_ZURICH), 'Yesterday local time', 'two in the morning on Wednesday in Seoul');
  assert.equal(formatDay({ ...done, utcOffsetMinutes: null }, after, IN_ZURICH), 'Today');
  assert.equal(formatDay(done, at('2026-12-29T14:00:00.000Z'), IN_ZURICH), 'Today', 'the same day on both calendars needs no mark');
  assert.equal(plain(formatDay(done, at('2027-01-05T12:00:00.000Z'), IN_ZURICH)), 'Tue, Dec 29');
  assert.equal(plain(formatDateTime(done.startsAt, done.utcOffsetMinutes, IN_LOS_ANGELES)), 'Tue, Dec 29, 8:00 PM local time');
});

test('times: where the two clocks agree, and where nothing is known, a time reads as it always did', () => {
  const now = at('2026-12-28T20:00:00.000Z');
  // Lagos keeps the clock of Zürich in winter. So does Berlin.
  const lagos = activityIn('Africa/Lagos', '2026-12-29T19:00');
  assert.equal(lagos.utcOffsetMinutes, 60);
  assert.equal(plain(formatStart(lagos, now, IN_ZURICH)), 'Tomorrow 7:00 PM');
  assert.equal(plain(formatWhen(lagos, now, IN_ZURICH)), 'Tomorrow · 7:00 PM – 9:00 PM');
  assert.equal(plain(formatDateTime(lagos.startsAt, lagos.utcOffsetMinutes, IN_ZURICH)), 'Tue, Dec 29, 7:00 PM');
  assert.equal(formatDay(lagos, now, IN_ZURICH), 'Tomorrow');
  assert.ok(!isLocalTime(lagos.startsAt, lagos.utcOffsetMinutes, IN_ZURICH));
  // The same activity for somebody whose clock is another one.
  assert.equal(plain(formatStart(lagos, now, IN_UTC)), 'Tomorrow 7:00 PM local time');
  assert.equal(plain(formatStart(lagos, now, IN_LOS_ANGELES)), 'Tomorrow 7:00 PM local time');

  // No clock known for the place (null from the server, or an answer from before clocks were sent): the reader's own, unmarked.
  for (const unknown of [{ utcOffsetMinutes: null }, { utcOffsetMinutes: undefined }, {}]) {
    const a = { startsAt: lagos.startsAt, endsAt: lagos.endsAt, ...unknown };
    assert.equal(plain(formatWhen(a, now, IN_LOS_ANGELES)), 'Tomorrow · 10:00 AM – 12:00 PM');
    assert.equal(plain(formatStart(a, now, IN_LOS_ANGELES)), 'Tomorrow 10:00 AM');
  }
  assert.equal(plain(formatDateTime(lagos.startsAt, undefined, IN_LOS_ANGELES)), 'Tue, Dec 29, 10:00 AM');
  assert.equal(plain(formatTime(lagos.startsAt, null, IN_LOS_ANGELES)), '10:00 AM');
  assert.equal(dayLabel(lagos.startsAt, now, undefined, IN_LOS_ANGELES), 'Tomorrow');

  // Without a reader named it is the clock of the machine, as in a browser: the text of before, to the letter,
  // but for the space before AM or PM, plain or narrow as the machine has it, which is now one a line cannot end at.
  const before = (iso: string): string => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(/[ \u202f](?=[AP]M$)/, '\u00a0');
  const mine = -new Date(lagos.startsAt).getTimezoneOffset();
  const here = { ...lagos, utcOffsetMinutes: mine };
  assert.equal(formatTime(here.startsAt, mine), before(here.startsAt));
  assert.equal(formatWhen(here, now), `${dayLabel(here.startsAt, now)} · ${before(here.startsAt)}\u00a0– ${before(here.endsAt)}`);
  assert.ok(!formatWhen(here, now).includes(LOCAL_TIME) && !formatStart(here, now).includes(LOCAL_TIME));
  assert.ok(formatStart({ ...here, utcOffsetMinutes: mine + 60 }, now).endsWith(` ${LOCAL_TIME}`));

  // Half-hour clocks are clocks too: Kathmandu is a quarter of an hour ahead of Delhi.
  const inDelhi: Reader = { timeZone: 'Asia/Kolkata', locale: 'en-US' };
  const trek = activityIn('Asia/Kathmandu', '2026-12-29T07:00');
  assert.equal(plain(formatStart(trek, now, inDelhi)), 'Today 7:00 AM local time');
  assert.equal(plain(formatStart({ ...trek, utcOffsetMinutes: null }, now, inDelhi)), 'Today 6:45 AM');

  // Countdowns and states are about moments, and say the same to everybody.
  const soon = { ...activityIn('Asia/Seoul', '2026-12-29T07:00'), status: 'active' as const };
  assert.equal(timingLabel(soon, now.getTime()), 'Starts in 2 h');
  assert.equal(timingLabel(soon, Date.parse(soon.startsAt) + 30 * MINUTE), 'Happening now · 1 h 30 min left');
  assert.equal(timingLabel(soon, Date.parse(soon.endsAt) + 1), 'Ended');
});

test('times: a countdown in days never says more days than there are, so "Tomorrow" is not "in 2 days"', () => {
  const HOUR = 60 * MINUTE;
  assert.equal(formatDuration(23 * HOUR + 59 * MINUTE), '23 h 59 min');
  assert.equal(formatDuration(24 * HOUR), '1 day');
  // From nine in the morning to midnight of the next day: as far away as "Tomorrow" can be, give or take an hour of summer time.
  assert.equal(formatDuration(39 * HOUR), '1 day');
  assert.equal(formatDuration(47 * HOUR + 59 * MINUTE), '1 day');
  assert.equal(formatDuration(48 * HOUR), '2 days');
  assert.equal(formatDuration(71 * HOUR), '2 days');
  assert.equal(formatDuration(30 * 24 * HOUR), '30 days');
  // And on a screen: an activity tomorrow evening, seen this morning.
  const now = new Date('2026-12-28T08:00:00Z');
  const tomorrowEvening = { startsAt: '2026-12-29T23:00:00Z', endsAt: '2026-12-30T01:00:00Z', status: 'active' as const };
  assert.equal(timingLabel(tomorrowEvening, now.getTime()), 'Starts in 1 day');
});

test('times: a clock time and a date are one piece each, so that no line ends between "2:00" and "AM" or between "Dec" and "29"', () => {
  const party = { startsAt: '2026-12-29T21:00:00Z', endsAt: '2026-12-30T02:00:00Z', utcOffsetMinutes: 0, status: 'active' as const };
  const later = { startsAt: '2027-01-03T18:30:00Z', endsAt: '2027-01-03T20:30:00Z', utcOffsetMinutes: 540, status: 'active' as const };
  const now = at('2026-12-29T08:00:00Z');
  /** Where a line may end: at a plain space. */
  const pieces = (text: string): string[] => text.split(' ');
  for (const reader of ELSEWHERE) {
    const said = [formatWhen(party, now, reader), formatWhen(later, now, reader), formatStart(later, now, reader), formatDateTime(later.startsAt, later.utcOffsetMinutes, reader), formatTime(party.endsAt, 0, reader), formatDay(later, now, reader)];
    for (const text of said) {
      for (const piece of pieces(text)) {
        // No piece is the figures of an hour without its AM or PM, an AM or PM alone, a month alone, or the day of the month alone.
        assert.ok(!/^\d{1,2}:\d{2}$/.test(piece), `"${piece}" stands alone in "${text}"`);
        assert.ok(!/^[AP]M[.,]?$/.test(piece), `"${piece}" stands alone in "${text}"`);
        assert.ok(!/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/.test(piece), `"${piece}" stands alone in "${text}"`);
        assert.ok(!/^\d{1,2},?$/.test(piece), `"${piece}" stands alone in "${text}"`);
      }
    }
  }
  // The words are what they were, and a line can still end after the day of the week, after the date and after the dash.
  assert.equal(plain(formatWhen(party, now, IN_UTC)), 'Today · 9:00 PM – 2:00 AM');
  // And the dash between two hours stays with the first of them, so that no line begins with it.
  assert.deepEqual(pieces(formatWhen(party, now, IN_UTC)).map(plain), ['Today', '·', '9:00 PM –', '2:00 AM']);
  assert.equal(formatWhen(party, now, IN_UTC), 'Today · 9:00\u00a0PM\u00a0– 2:00\u00a0AM');
  assert.deepEqual(pieces(formatDateTime(later.startsAt, null, IN_UTC)).map(plain), ['Sun,', 'Jan 3,', '6:30 PM']);
  // The space that holds a piece together is as wide as a plain one, on every machine: not the narrow one some of them write.
  assert.equal(formatDateTime(later.startsAt, null, IN_UTC), 'Sun, Jan\u00a03, 6:30\u00a0PM');
  // A reader whose language writes the hour without AM and PM gets it as their language writes it.
  assert.equal(formatTime(party.startsAt, 0, { timeZone: 'UTC', locale: 'de-DE' }), '21:00');
  assert.equal(formatDateTime(later.startsAt, null, { timeZone: 'UTC', locale: 'de-DE' }), 'So., 3. Jan., 18:30');
});

test('times: before paying, the hour of another place is said once more, and nothing where the hour is the reader\'s own', () => {
  const run = activityIn('Asia/Seoul', '2026-12-29T19:00');
  assert.equal(plain(startElsewhere(run, IN_ZURICH) ?? ''), 'It starts Tue, Dec 29, 7:00 PM local time. That is the time at the place, not on your own clock.');
  assert.equal(plain(startElsewhere(run, IN_LOS_ANGELES) ?? ''), 'It starts Tue, Dec 29, 7:00 PM local time. That is the time at the place, not on your own clock.');
  // Across the date line the day is the day there: Monday evening in Los Angeles is Tuesday morning in Seoul.
  const early = activityIn('Asia/Seoul', '2026-12-29T07:00');
  assert.equal(plain(formatDateTime(early.startsAt, null, IN_LOS_ANGELES)), 'Mon, Dec 28, 2:00 PM');
  assert.equal(plain(startElsewhere(early, IN_LOS_ANGELES) ?? ''), 'It starts Tue, Dec 29, 7:00 AM local time. That is the time at the place, not on your own clock.');
  // The reader's own clock, a clock that agrees with it, and a clock nobody knows: nothing to add.
  assert.equal(startElsewhere(run, { timeZone: 'Asia/Seoul', locale: 'en-US' }), null);
  assert.equal(startElsewhere(run, { timeZone: 'Asia/Tokyo', locale: 'en-US' }), null);
  assert.equal(startElsewhere({ ...run, utcOffsetMinutes: null }, IN_ZURICH), null);
  assert.equal(startElsewhere({ startsAt: run.startsAt }, IN_ZURICH), null);
});

test('times: summer time that begins or ends between now and the start', () => {
  // Friday 23 October 2026. Zürich is still on summer time, two hours ahead; on Sunday the 25th it goes back to one.
  const now = at('2026-10-23T10:00:00.000Z');
  // Lagos stays an hour ahead all year. On Saturday its clock is an hour behind Zürich's, on Monday it is the same clock.
  const saturday = activityIn('Africa/Lagos', '2026-10-24T19:00');
  const monday = activityIn('Africa/Lagos', '2026-10-26T19:00');
  assert.deepEqual([saturday.utcOffsetMinutes, monday.utcOffsetMinutes], [60, 60]);
  assert.equal(plain(formatStart(saturday, now, IN_ZURICH)), 'Tomorrow 7:00 PM local time');
  assert.equal(plain(formatStart({ ...saturday, utcOffsetMinutes: null }, now, IN_ZURICH)), 'Tomorrow 8:00 PM');
  assert.equal(plain(formatStart(monday, now, IN_ZURICH)), 'Mon, Oct 26 7:00 PM', 'by then the two clocks agree');
  assert.ok(isLocalTime(saturday.startsAt, 60, IN_ZURICH) && !isLocalTime(monday.startsAt, 60, IN_ZURICH));
  // The reader's days are counted on the reader's own clock, also across the night the clocks change.
  assert.equal(dayLabel('2026-10-25T22:30:00.000Z', at('2026-10-24T21:30:00.000Z'), null, IN_ZURICH), 'Tomorrow');
  assert.equal(dayLabel('2026-10-25T23:30:00.000Z', at('2026-10-24T21:30:00.000Z'), null, IN_ZURICH), 'Mon, Oct\u00a026');

  // The place changes its clock and the reader does not: Christchurch goes from twelve hours ahead to thirteen on 27 September 2026.
  const then = at('2026-09-25T20:00:00.000Z');
  const beforeChange = activityIn('Pacific/Auckland', '2026-09-26T19:00');
  const afterChange = activityIn('Pacific/Auckland', '2026-09-28T19:00');
  assert.deepEqual([beforeChange.utcOffsetMinutes, afterChange.utcOffsetMinutes], [720, 780]);
  assert.equal(plain(formatWhen(beforeChange, then, IN_UTC)), 'Today · 7:00 PM – 9:00 PM local time');
  assert.equal(plain(formatWhen(afterChange, then, IN_UTC)), 'Mon, Sep 28 · 7:00 PM – 9:00 PM local time');
  assert.deepEqual([beforeChange, afterChange].map((a) => plain(formatStart({ ...a, utcOffsetMinutes: null }, then, IN_UTC))), ['Tomorrow 7:00 AM', 'Mon, Sep 28 6:00 AM']);
});

test('times: every city of the world has a clock the server stands behind, in winter and in summer', () => {
  for (const city of WORLD_CITIES) {
    const country = countryOfPin(city.lat, city.lng);
    for (const day of ['2026-12-28', '2026-03-29', '2026-06-28', '2026-10-25']) {
      const start = new Date(`${day}T12:00:00.000Z`);
      const clock = clockOfCity(city, start);
      assert.ok(canBeClockAt(clock, { lng: city.lng, country }, start.getTime()), `${city.name} (${country}) on ${day}: ${clock} minutes from UTC`);
      assert.equal(clockOfPlace({ lat: city.lat, lng: city.lng, starts_at: start.toISOString(), utc_offset_minutes: clock }), clock);
    }
  }
});

scenario('times: what the server says about the clock of an activity', async (t) => {
  // The server's clock stands at 1 June 2026, noon UTC: summer time in Zürich and in New York.
  const host = await t.person('Hana', { verified: true });
  const guest = await t.person('Gus');
  const make = async (over: Record<string, unknown>): Promise<number> => {
    const res = await host.post('/activities', t.activity({ priceCents: 0, ...over }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as number;
  };
  const clock = async (id: number): Promise<number | null | undefined> => (await guest.get(`/activities/${id}`)).body.activity.utcOffsetMinutes;
  const ZURICH = { lat: 47.3769, lng: 8.5417, address: 'Bahnhofplatz' };
  const SEOUL = { lat: 37.5665, lng: 126.978, address: 'Sejong-daero' };

  // Posted where the host is: the clock that was sent is the clock of the place.
  const atHome = await make({ ...ZURICH, utcOffsetMinutes: 120 });
  assert.equal(await clock(atHome), 120);
  const newYork = await make({ utcOffsetMinutes: -240 });
  assert.equal(await clock(newYork), -240);
  // A country with several clocks: the one next door is believed, the server cannot tell the two apart. One from the other coast is not.
  assert.equal(await clock(await make({ utcOffsetMinutes: -300 })), -300);
  assert.equal(await clock(await make({ utcOffsetMinutes: -420 })), null);

  // Posted from far away: the laptop was in Zürich, the party is in Seoul. Nothing is known, and nothing is claimed.
  const fromAfar = await make({ ...SEOUL, utcOffsetMinutes: 120 });
  assert.equal(await clock(fromAfar), null);
  assert.equal(await clock(await make({ ...SEOUL, utcOffsetMinutes: 540 })), 540);
  // The neighbour's clock is not believed either: an hour off is as wrong as eight.
  assert.equal(await clock(await make({ ...ZURICH, utcOffsetMinutes: 60 })), null);
  assert.equal(await clock(await make({ ...ZURICH, utcOffsetMinutes: 180 })), null);
  // Sent without a clock, as by something that is not the app: zero is written down, and it is not the clock of New York or of Zürich.
  assert.equal(await clock(await make({})), null);
  assert.equal(await clock(await make({ ...ZURICH })), null);
  // In winter the same zero is the clock of London, and is believed there.
  const london = { lat: 51.5074, lng: -0.1278, address: 'Trafalgar Square' };
  assert.equal(clockOfPlace({ ...london, starts_at: '2026-12-29T19:00:00.000Z', utc_offset_minutes: 0 }), 0);
  assert.equal(clockOfPlace({ ...london, starts_at: '2026-06-29T19:00:00.000Z', utc_offset_minutes: 0 }), null);
  assert.equal(clockOfPlace({ ...london, starts_at: '2026-06-29T19:00:00.000Z', utc_offset_minutes: 60 }), 60);
  // Out at sea no country is found, and the sun decides.
  const atSea = { lat: 35, lng: -40 };
  assert.equal(countryOfPin(atSea.lat, atSea.lng), null);
  assert.equal(clockOfPlace({ ...atSea, starts_at: '2026-06-29T19:00:00.000Z', utc_offset_minutes: -180 }), -180);
  assert.equal(clockOfPlace({ ...atSea, starts_at: '2026-06-29T19:00:00.000Z', utc_offset_minutes: 120 }), null);
  assert.equal(clockOfPlace({ ...atSea, starts_at: '2026-06-29T19:00:00.000Z', utc_offset_minutes: 540 }), null);

  // It is on everything that shows the activity: the list, the page, a ticket, a group, hosting, the profile and the check-in.
  const listed = (await guest.get('/activities')).body.activities as { id: number; utcOffsetMinutes: number | null }[];
  assert.deepEqual([atHome, newYork, fromAfar].map((id) => listed.find((a) => a.id === id)!.utcOffsetMinutes), [120, -240, null]);
  assert.equal((await guest.post(`/activities/${atHome}/join`, { paymentMethod: 'demo_card_ok' })).status, 201);
  const tickets = (await guest.get('/tickets')).body.tickets;
  assert.equal(tickets[0].activity.utcOffsetMinutes, 120);
  assert.equal((await guest.get(`/activities/${atHome}`)).body.activity.viewer.ticket.activity.utcOffsetMinutes, 120);
  const friend = await t.person('Fay');
  const code = (await friend.post(`/activities/${newYork}/groups`)).body.code as string;
  assert.equal((await friend.get(`/groups/${code}`)).body.group.activity.utcOffsetMinutes, -240);
  assert.equal((await friend.get('/tickets')).body.groups[0].activity.utcOffsetMinutes, -240);
  const hosting = (await host.get('/hosting')).body.activities as { id: number; utcOffsetMinutes: number | null }[];
  assert.deepEqual([atHome, fromAfar].map((id) => hosting.find((a) => a.id === id)!.utcOffsetMinutes), [120, null]);
  const profile = (await guest.get(`/users/${host.id}`)).body.profile.activities as { id: number; utcOffsetMinutes: number | null }[];
  assert.equal(profile.find((a) => a.id === atHome)!.utcOffsetMinutes, 120);
  const checkedIn = (await host.post('/checkin', { code: tickets[0].code })).body;
  assert.equal(checkedIn.utcOffsetMinutes, 120);
  assert.equal(checkedIn.activityId, atHome);

  // The age limit goes by the day of the clock that was written down, believed or not, as it did before.
  assert.equal(t.ctx.db.get<{ n: number }>('SELECT utc_offset_minutes AS n FROM activities WHERE id = ?', fromAfar)!.n, 120);
});

scenario('times: the samples of the world carry the clock of their city, those of the demo cities the visitor\'s own', async (t) => {
  await ensureDemoData(t.ctx, { allCities: true });
  assert.ok(ensureDemoWorld(t.ctx, { random: seededRandom(7) }) >= 150);
  const all = (await t.anonymous().get('/activities')).body.activities as { title: string; lat: number; lng: number; startsAt: string; utcOffsetMinutes: number | null }[];
  // Of the world: found by the city in the title, each with the clock on the wall there at its start.
  const ofWorld = all.filter((a) => WORLD_CITIES.some((city) => a.title.includes(city.name) && Math.abs(city.lat - a.lat) < 0.1 && Math.abs(city.lng - a.lng) < 0.1));
  assert.ok(ofWorld.length >= 150, `${ofWorld.length} activities of the world in the list`);
  for (const a of ofWorld) {
    const city = WORLD_CITIES.find((c) => a.title.includes(c.name) && Math.abs(c.lat - a.lat) < 0.1 && Math.abs(c.lng - a.lng) < 0.1)!;
    assert.equal(a.utcOffsetMinutes, zoneOffsetMinutes(city.zone, Date.parse(a.startsAt)), `${a.title}: the clock of ${city.zone}`);
  }
  assert.ok(new Set(ofWorld.map((a) => a.utcOffsetMinutes)).size >= 12, 'clocks all around the world');
  // Of the four cities: planted with the clock of the machine the server runs on, so that they read "tonight" for a
  // visitor of the browser demo wherever they are. That clock is believed only in a city that happens to keep it.
  const mine = -t.ctx.now().getTimezoneOffset();
  const ofCities = all.filter((a) => !ofWorld.includes(a));
  assert.ok(ofCities.length >= 80, `${ofCities.length} activities in the four cities`);
  for (const a of ofCities) {
    const believed = canBeClockAt(mine, { lng: a.lng, country: countryOfPin(a.lat, a.lng) }, Date.parse(a.startsAt));
    assert.equal(a.utcOffsetMinutes, believed ? mine : null, a.title);
  }
}, { demoMode: true });

/** Run something with the clock of this machine set to a time zone, as the browser of somebody who lives there has it. */
async function onTheClockOf(zone: string, fn: () => Promise<void>): Promise<void> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    await fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

/*
 * The samples of the four cities are planted on the visitor's own clock, and
 * the visitor reads them on it: never one of them marked as the time of
 * another place, also when the clocks change between now and the start. New
 * York keeps one of six clocks of its country, and the clock of the days
 * before the change is one the country still keeps afterwards, further west.
 */
for (const [zone, now, what] of [
  ['America/New_York', '2027-03-12T15:00:00.000Z', 'two days before summer time begins in New York'],
  ['America/New_York', '2027-11-05T15:00:00.000Z', 'two days before summer time ends in New York'],
  ['America/Chicago', '2027-03-12T15:00:00.000Z', 'two days before summer time begins in Chicago'],
  ['America/Chicago', '2027-11-05T15:00:00.000Z', 'two days before summer time ends in Chicago'],
  ['Europe/Zurich', '2027-03-26T10:00:00.000Z', 'two days before summer time begins in Zürich'],
  ['Europe/London', '2027-10-29T10:00:00.000Z', 'two days before summer time ends in London'],
  ['Europe/Zurich', '2026-12-28T10:00:00.000Z', 'in the middle of winter in Zürich'],
] as const) {
  scenario(`times: the samples of the four cities read on the visitor's own clock, ${what}`, async (t) => {
    await onTheClockOf(zone, async () => {
      t.advance(Date.parse(now) - t.ctx.now().getTime());
      const mine: Reader = { timeZone: zone, locale: 'en-US' };
      const clockNow = zoneOffsetMinutes(zone, Date.parse(now))!;
      assert.equal(-t.ctx.now().getTimezoneOffset(), clockNow, 'this machine keeps the clock of the visitor');
      await ensureDemoData(t.ctx, { allCities: true });
      const all = (await t.anonymous().get('/activities')).body.activities as { title: string; lat: number; lng: number; startsAt: string; endsAt: string; utcOffsetMinutes: number | null }[];
      assert.ok(all.length >= 80, `${all.length} activities in the four cities`);
      const afterAChange = all.filter((a) => zoneOffsetMinutes(zone, Date.parse(a.startsAt)) !== clockNow);
      if (!what.includes('winter')) assert.ok(afterAChange.length >= 8 && afterAChange.length < all.length, `${afterAChange.length} of ${all.length} start after the clocks have changed`);
      for (const a of all) {
        const atStart = zoneOffsetMinutes(zone, Date.parse(a.startsAt))!;
        const country = countryOfPin(a.lat, a.lng);
        // The clock written down is the visitor's at the start, and it is passed on where the city can keep it.
        assert.equal(a.utcOffsetMinutes, canBeClockAt(atStart, { lng: a.lng, country }, Date.parse(a.startsAt)) ? atStart : null, `${a.title} (${country}), ${a.startsAt}`);
        assert.ok(!isLocalTime(a.startsAt, a.utcOffsetMinutes, mine), `${a.title} (${country}), ${a.startsAt}: read on the visitor's own clock`);
        assert.equal(formatWhen(a, t.ctx.now(), mine), formatWhen({ ...a, utcOffsetMinutes: null }, t.ctx.now(), mine), a.title);
      }
      // At home the clock is known, before the change and after it.
      const home = t.ctx.config.demoCities.find((city) => zone.endsWith(city.name.replace(' ', '_').replace('ü', 'u')));
      if (home) {
        const there = all.filter((a) => Math.abs(a.lat - home.lat) < 0.5 && Math.abs(a.lng - home.lng) < 0.5);
        assert.ok(there.length >= 20, `${there.length} activities in ${home.name}`);
        for (const a of there) assert.equal(a.utcOffsetMinutes, zoneOffsetMinutes(zone, Date.parse(a.startsAt)), `${a.title} in ${home.name}, ${a.startsAt}`);
      }
    });
  }, { demoMode: true });
}
