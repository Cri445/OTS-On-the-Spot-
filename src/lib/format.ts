import { zoneOffsetMinutes } from '../../shared/clock';
import type { ActivitySummary } from '../../shared/types';

/*
 * Times of an activity are written on the clock of the place it is in.
 * Someone in Zürich who looks at a walk in Seoul reads the hour it is in
 * Seoul, and the day by Seoul's calendar, followed by LOCAL_TIME so that
 * nobody takes it for their own. Where the two clocks agree at that moment,
 * which is the usual case, a time is written as it always was and nothing is
 * added. So is the time of an activity whose clock is not known (see
 * utcOffsetMinutes in shared/types.ts).
 *
 * Countdowns and states ("Starts in 2 h", "Happening now") are about moments,
 * not about clocks, and read the same wherever the reader is.
 */

/** What follows a time that is on the clock of the place and not on the reader's own. */
export const LOCAL_TIME = 'local time';

/** Who is reading: where their clock is and how they write a date. Left out: the browser's own. The tests name both. */
export interface Reader {
  timeZone?: string;
  locale?: string;
}

/** A moment of an activity with the clock of its place: the offset an activity summary carries. */
type Placed = { utcOffsetMinutes?: number | null };

type Shape = 'time' | 'day' | 'full';
const SHAPES: Record<Shape, Intl.DateTimeFormatOptions> = {
  time: { hour: 'numeric', minute: '2-digit' },
  day: { weekday: 'short', month: 'short', day: 'numeric' },
  full: { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
};
const formats = new Map<string, Intl.DateTimeFormat>();

function formatOf(shape: Shape, timeZone: string | undefined, locale: string | undefined): Intl.DateTimeFormat {
  const key = `${shape} ${timeZone ?? ''} ${locale ?? ''}`;
  let made = formats.get(key);
  if (!made) formats.set(key, (made = new Intl.DateTimeFormat(locale, { ...SHAPES[shape], timeZone })));
  return made;
}

/**
 * A moment as the reader's language writes it, with "2:00 PM" and "Dec 29" each in one piece: the space inside
 * them is one a line cannot end at. Left to the browser it is a plain space before "PM" in some and a narrow one
 * in others, and where it was plain a narrow column showed "9:00 PM – 2:00" with "AM" under it. Here it is the
 * same in all of them, and as wide as a plain one. Nothing else of the text is touched.
 */
function written(format: Intl.DateTimeFormat, at: number): string {
  const parts = format.formatToParts(at);
  const between = (i: number, a: string, b: string): boolean => (parts[i - 1]?.type === a && parts[i + 1]?.type === b) || (parts[i - 1]?.type === b && parts[i + 1]?.type === a);
  return parts
    .map((part, i) => {
      // Only a gap that is nothing but a space: "29. Dez." has a full stop in its gap, and that one stays as it is.
      if (part.type !== 'literal' || part.value.trim()) return part.value;
      const inTheHour = parts[i - 1]?.type === 'dayPeriod' || parts[i + 1]?.type === 'dayPeriod';
      return inTheHour || between(i, 'month', 'day') ? '\u00a0' : part.value;
    })
    .join('');
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** How far the reader's clock is ahead of UTC at a moment, in minutes. */
function readerOffset(at: number, reader: Reader | undefined): number {
  return (reader?.timeZone ? zoneOffsetMinutes(reader.timeZone, at) : null) ?? -new Date(at).getTimezoneOffset();
}

/** The clock a moment is written on: the reader's own, or that of the place. */
interface Clock {
  /** True for the clock of the place. What is written on it is marked with LOCAL_TIME. */
  there: boolean;
  write(shape: Shape, at: number): string;
  /** The day it is on this clock at a moment, as a count of days: for telling today from tomorrow. */
  day(at: number): number;
}

/**
 * The clock to write a moment on. `offset` is the clock of the place, in
 * minutes east of UTC. It is used where it shows another hour than the
 * reader's clock does at that moment; otherwise, and where it is not known,
 * the reader's own clock is, exactly as before places had clocks.
 */
function clockFor(at: number, offset: number | null | undefined, reader?: Reader): Clock {
  if (offset === null || offset === undefined || !Number.isFinite(at) || offset === readerOffset(at, reader)) {
    return {
      there: false,
      write: (shape, t) => written(formatOf(shape, reader?.timeZone, reader?.locale), t),
      day: (t) => Math.floor((t + readerOffset(t, reader) * MINUTE_MS) / DAY_MS),
    };
  }
  // The hour there is the hour UTC shows that much later.
  const ahead = offset * MINUTE_MS;
  return {
    there: true,
    write: (shape, t) => written(formatOf(shape, 'UTC', reader?.locale), t + ahead),
    day: (t) => Math.floor((t + ahead) / DAY_MS),
  };
}

const marked = (text: string, clock: Clock): string => (clock.there ? `${text} ${LOCAL_TIME}` : text);

function dayOn(clock: Clock, at: number, now: number): string {
  const diff = clock.day(at) - clock.day(now);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return clock.write('day', at);
}

/** Whether a moment is written on the clock of the place: it shows another hour than the reader's own. */
export const isLocalTime = (iso: string, offset: number | null | undefined, reader?: Reader): boolean => clockFor(Date.parse(iso), offset, reader).there;

/**
 * "9:00 PM": the hour alone, on the clock of the place where one is given and
 * it differs from the reader's. It carries no mark of its own; whoever uses it
 * says whose clock it is, or uses one of the functions below, which do.
 */
export function formatTime(iso: string, offset?: number | null, reader?: Reader): string {
  const at = Date.parse(iso);
  return clockFor(at, offset, reader).write('time', at);
}

/** "Sat, Nov 14, 9:00 PM", or "Sat, Nov 14, 9:00 PM local time" on the clock of the place. */
export function formatDateTime(iso: string, offset?: number | null, reader?: Reader): string {
  const at = Date.parse(iso);
  const clock = clockFor(at, offset, reader);
  return marked(clock.write('full', at), clock);
}

/** A date and time to the second, the way a spreadsheet takes it. On the clock of the place where it differs; isLocalTime says whether it does. */
export function formatExact(iso: string, offset?: number | null, reader?: Reader): string {
  const at = Date.parse(iso);
  const there = clockFor(at, offset, reader).there;
  return new Date(there ? at + offset! * MINUTE_MS : at).toLocaleString(reader?.locale, { timeZone: there ? 'UTC' : reader?.timeZone });
}

/** "Today", "Tomorrow", "Yesterday" or "Sat, Nov 14": by the calendar of the place where its clock is given and differs from the reader's. */
export function dayLabel(iso: string, now = new Date(), offset?: number | null, reader?: Reader): string {
  const at = Date.parse(iso);
  return dayOn(clockFor(at, offset, reader), at, now.getTime());
}

/**
 * The day something began, for a line without an hour ("Ended · Yesterday").
 * By the calendar of the place, and marked only where the reader's own
 * calendar would call that day something else.
 */
export function formatDay(a: Pick<ActivitySummary, 'startsAt'> & Placed, now = new Date(), reader?: Reader): string {
  const at = Date.parse(a.startsAt);
  const there = dayOn(clockFor(at, a.utcOffsetMinutes, reader), at, now.getTime());
  return there === dayOn(clockFor(at, null, reader), at, now.getTime()) ? there : `${there} ${LOCAL_TIME}`;
}

/** "Today 9:00 PM", or "Tomorrow 7:00 PM local time" for a place that keeps another clock than the reader. */
export function formatStart(a: Pick<ActivitySummary, 'startsAt'> & Placed, now = new Date(), reader?: Reader): string {
  const at = Date.parse(a.startsAt);
  const clock = clockFor(at, a.utcOffsetMinutes, reader);
  return marked(`${dayOn(clock, at, now.getTime())} ${clock.write('time', at)}`, clock);
}

/**
 * What is said to somebody who is about to pay for a spot at an hour that is
 * not on their own clock, where a day turns into a booking:
 * "It starts Tue, Dec 29, 7:00 PM local time. That is the time at the place, not on your own clock."
 * Null where the start is written on the reader's own clock: nothing can be mistaken then.
 */
export function startElsewhere(a: Pick<ActivitySummary, 'startsAt'> & Placed, reader?: Reader): string | null {
  if (!isLocalTime(a.startsAt, a.utcOffsetMinutes, reader)) return null;
  return `It starts ${formatDateTime(a.startsAt, a.utcOffsetMinutes, reader)}. That is the time at the place, not on your own clock.`;
}

/** "Today · 9:00 PM – 2:00 AM", or "Tomorrow · 7:00 PM – 9:00 PM local time" */
export function formatWhen(a: Pick<ActivitySummary, 'startsAt' | 'endsAt'> & Placed, now = new Date(), reader?: Reader): string {
  const at = Date.parse(a.startsAt);
  // The end is written on the clock the start is on.
  const clock = clockFor(at, a.utcOffsetMinutes, reader);
  // The dash stays with the hour before it: a line may end after it, and none begins with it.
  return marked(`${dayOn(clock, at, now.getTime())} · ${clock.write('time', at)}\u00a0– ${clock.write('time', Date.parse(a.endsAt))}`, clock);
}

export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  // Whole days that have still to pass, not the nearest number of them: rounded, an activity 39 hours away
  // "starts in 2 days" under a line that says "Tomorrow".
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

export type Phase = 'upcoming' | 'live' | 'ended' | 'cancelled';

export function phaseOf(a: Pick<ActivitySummary, 'startsAt' | 'endsAt' | 'status'>, now = Date.now()): Phase {
  if (a.status === 'cancelled') return 'cancelled';
  if (Date.parse(a.endsAt) <= now) return 'ended';
  return Date.parse(a.startsAt) <= now ? 'live' : 'upcoming';
}

/** A short status line: "Happening now", "Starts in 45 min", "Ended", ... */
export function timingLabel(a: Pick<ActivitySummary, 'startsAt' | 'endsAt' | 'status'>, now = Date.now()): string {
  switch (phaseOf(a, now)) {
    case 'cancelled':
      return 'Cancelled';
    case 'ended':
      return 'Ended';
    case 'live':
      return `Happening now · ${formatDuration(Date.parse(a.endsAt) - now)} left`;
    default:
      return `Starts in ${formatDuration(Date.parse(a.startsAt) - now)}`;
  }
}

export interface LatLng {
  lat: number;
  lng: number;
}

export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export const formatDistance = (km: number) => (km < 1 ? `${Math.max(50, Math.round(km * 20) * 50)} m` : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`);

/** "ABCD2345" → "ABCD-2345", easier to read out at the door. */
export const prettyCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
