import { z } from 'zod';
import { CATEGORY_IDS, TAG_IDS, VIBE_IDS, type CategoryId, type TagId, type VibeId } from '../shared/catalog';
import { canBeClockAt } from '../shared/clock';
import type { ActivityInput, ActivitySummary, Security } from '../shared/types';
import type { UserRow } from './auth';
import { checkVenuePhotos, imageUrl } from './images';
import { ceilingByCurrency, countryOfPin, currencyOf, currencySql, listingFeeCents, moneyAt, priceLimits, say } from './money';
import { currencyName } from '../shared/money';
import { HttpError, iso, nowIso, type Ctx } from './util';

export interface ActivityRow {
  id: number;
  host_id: number;
  title: string;
  description: string;
  category: string;
  vibe: string;
  tags: string;
  lat: number;
  lng: number;
  public_lat: number;
  public_lng: number;
  address: string;
  hide_exact: number;
  starts_at: string;
  ends_at: string;
  capacity: number;
  price_cents: number;
  /** The currency of the price: that of the country the pin is in. Null on a row from before currencies were kept (see currencyOf). */
  currency: string | null;
  security: string;
  featured: number;
  status: string;
  cancelled_at: string | null;
  created_at: string;
  photos: string;
  min_age: number | null;
  /** Minutes east of UTC at the place and start time. 0 for activities listed before this was kept. */
  utc_offset_minutes: number;
}

/** An activity plus the bits every screen needs: its host, how full it is, and whether the viewer is going. */
export interface ActivityView extends ActivityRow {
  host_name: string;
  host_color: string;
  host_avatar: string | null;
  host_verified: string | null;
  taken: number;
  viewer_ticket: number;
}

/** A solo checkout keeps its spot for this long while the payment goes through. */
export const PENDING_TTL_MS = 2 * 60_000;

// Spots taken = tickets + spots a group is holding while its members pay.
const VIEW_SQL = `
SELECT a.*, u.display_name AS host_name, u.avatar_color AS host_color, u.avatar_image AS host_avatar, u.id_verified_at AS host_verified,
  (SELECT COUNT(*) FROM tickets t
     WHERE t.activity_id = a.id AND (t.status = 'active' OR (t.status = 'pending' AND t.created_at > ?)))
  + (SELECT COUNT(*) FROM group_members gm JOIN groups g ON g.id = gm.group_id
     WHERE g.activity_id = a.id AND g.status = 'holding' AND g.hold_expires_at > ?) AS taken,
  EXISTS (SELECT 1 FROM tickets t WHERE t.activity_id = a.id AND t.user_id = ? AND t.status = 'active') AS viewer_ticket
FROM activities a JOIN users u ON u.id = a.host_id`;

function viewParams(ctx: Ctx, viewerId: number | undefined): [string, string, number] {
  const now = ctx.now();
  return [iso(new Date(now.getTime() - PENDING_TTL_MS)), iso(now), viewerId ?? 0];
}

export function getActivityView(ctx: Ctx, id: number, viewerId?: number): ActivityView {
  const row = ctx.db.get<ActivityView>(`${VIEW_SQL} WHERE a.id = ?`, ...viewParams(ctx, viewerId), id);
  if (!row) throw new HttpError(404, 'That activity does not exist.', 'not_found');
  return row;
}

/**
 * The clock of the place an activity is in, at its start, in minutes east of
 * UTC. What is written down with an activity is the clock of whoever posted
 * it, which is the clock of the place when they posted where they were. It is
 * believed only where it can be the clock of the place (see canBeClockAt): a
 * party in Seoul posted from a laptop in Zürich, a sample that keeps the
 * visitor's own clock in every city, and a row from before clocks were kept
 * all come out as null, and the app then says no more than it knows. Two
 * clocks an hour apart in one country cannot be told from each other.
 */
export function clockOfPlace(row: Pick<ActivityRow, 'lat' | 'lng' | 'starts_at' | 'utc_offset_minutes'>): number | null {
  const place = { lng: row.lng, country: countryOfPin(row.lat, row.lng) };
  return canBeClockAt(row.utc_offset_minutes, place, Date.parse(row.starts_at)) ? row.utc_offset_minutes : null;
}

export function toSummary(ctx: Ctx, row: ActivityView, viewerId?: number): ActivitySummary {
  // The exact spot of a hide_exact activity is only for the host and people who are going.
  const exact = !row.hide_exact || row.host_id === viewerId || Boolean(row.viewer_ticket);
  return {
    id: row.id,
    title: row.title,
    category: row.category as CategoryId,
    vibe: row.vibe as VibeId,
    tags: JSON.parse(row.tags) as TagId[],
    lat: exact ? row.lat : row.public_lat,
    lng: exact ? row.lng : row.public_lng,
    approximate: !exact,
    address: exact ? row.address : null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
    spotsLeft: Math.max(0, row.capacity - row.taken),
    priceCents: row.price_cents,
    currency: currencyOf(ctx, row),
    country: countryOfPin(row.lat, row.lng),
    utcOffsetMinutes: clockOfPlace(row),
    security: row.security as Security,
    minAge: row.min_age,
    featured: Boolean(row.featured),
    status: row.status as 'active' | 'cancelled',
    coverUrl: imageUrl((JSON.parse(row.photos) as string[])[0]),
    host: { id: row.host_id, displayName: row.host_name, avatarColor: row.host_color, avatarUrl: imageUrl(row.host_avatar), verified: Boolean(row.host_verified) },
  };
}

export interface ActivityFilters {
  categories?: string[];
  vibes?: string[];
  tags?: string[];
  free?: boolean;
  /** The highest price to show, in the smallest unit of `priceCurrency`. Activities in another currency are compared through OTS's table of prices. */
  maxPriceCents?: number;
  /** The currency `maxPriceCents` is in. Left out: the one the server is set to. */
  priceCurrency?: string;
  verifiedOnly?: boolean;
  /** Only activities starting at or after this instant. */
  from?: string;
  /** Only activities starting before this instant. */
  to?: string;
  q?: string;
  minSpots?: number;
  /** minLat, minLng, maxLat, maxLng */
  bbox?: [number, number, number, number];
}

/*
 * Every filter is part of the query, ahead of the cut-off at 500. Applied to
 * the 500 rows afterwards, a filter could come back empty while activities
 * that match it exist. The lists of categories, vibes and tags are handed over
 * as JSON text, so the statement stays the same whatever is being asked for.
 * So is the highest price: as the amount it comes to in every currency.
 */
export const LIST_SQL = `SELECT * FROM (${VIEW_SQL}
WHERE a.status = 'active' AND a.ends_at > ?
  AND (? IS NULL OR a.price_cents = 0)
  AND (? IS NULL OR a.price_cents <= json_extract(?, '$.' || ${currencySql('a')}))
  AND (? IS NULL OR a.security = ?)
  AND (? IS NULL OR a.starts_at >= ?)
  AND (? IS NULL OR a.starts_at < ?)
  AND (? IS NULL OR a.title LIKE ? ESCAPE '\\' OR a.description LIKE ? ESCAPE '\\')
  AND (? IS NULL OR (a.public_lat BETWEEN ? AND ? AND a.public_lng BETWEEN ? AND ?))
  AND (? IS NULL OR a.category IN (SELECT value FROM json_each(?)))
  AND (? IS NULL OR a.vibe IN (SELECT value FROM json_each(?)))
  AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(?) wanted WHERE wanted.value NOT IN (SELECT value FROM json_each(a.tags))))
)
WHERE (? IS NULL OR capacity - taken >= ?)
ORDER BY featured DESC, starts_at ASC
LIMIT 500`;

/** Upcoming and in-progress activities, featured ones first, then soonest. */
export function listActivities(ctx: Ctx, viewerId: number | undefined, f: ActivityFilters): ActivitySummary[] {
  const free = f.free ? 1 : null;
  const ceilings = f.maxPriceCents === undefined ? null : ceilingByCurrency(ctx, f.maxPriceCents, f.priceCurrency ?? ctx.config.currency);
  const security = f.verifiedOnly ? 'verified' : null;
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const [minLat, minLng, maxLat, maxLng] = f.bbox ?? [null, null, null, null];
  // An empty list asks for nothing in particular.
  const anyOf = (list: string[] | undefined) => (list?.length ? JSON.stringify(list) : null);
  const [categories, vibes, tags] = [anyOf(f.categories), anyOf(f.vibes), anyOf(f.tags)];
  const minSpots = f.minSpots && f.minSpots > 0 ? f.minSpots : null;
  const rows = ctx.db.all<ActivityView>(
    LIST_SQL,
    ...viewParams(ctx, viewerId),
    nowIso(ctx),
    free,
    ceilings, ceilings, ctx.config.currency,
    security, security,
    f.from ?? null, f.from ?? null,
    f.to ?? null, f.to ?? null,
    like, like, like,
    minLat, minLat, maxLat, minLng, maxLng,
    categories, categories,
    vibes, vibes,
    tags, tags,
    minSpots, minSpots,
  );
  return rows.map((r) => toSummary(ctx, r, viewerId));
}

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Pick a valid date and time.');

export function activityInputSchema(ctx: Ctx) {
  const { minAccountAge } = ctx.config;
  return z.object({
    title: z.string().trim().min(3, 'Give your activity a title (at least 3 characters).').max(80, 'Keep the title under 80 characters.'),
    description: z.string().trim().max(2000, 'Keep the description under 2000 characters.').default(''),
    category: z.enum(CATEGORY_IDS, 'Pick a category.'),
    vibe: z.enum(VIBE_IDS, 'Pick a vibe: calm, lively or active.'),
    tags: z.array(z.enum(TAG_IDS)).max(8, 'Pick up to 8 tags.').default([]),
    lat: z.number('Drop a pin on the map.').min(-90).max(90),
    lng: z.number('Drop a pin on the map.').min(-180).max(180),
    address: z.string().trim().min(3, 'Add an address or a meeting point.').max(200),
    hideExact: z.boolean().default(false),
    startsAt: isoDate,
    endsAt: isoDate,
    capacity: z.number().int('Spots must be a whole number.').min(1, 'Offer at least 1 spot.').max(500, 'At most 500 spots.'),
    // How little and how much depends on the currency, which depends on where the pin is: see checkPrice.
    priceCents: z.number('Enter the price as a number.').int('Enter the price as a number.').min(0, 'Enter the price as a number.'),
    // A hint, so a strange one is dropped and not complained about.
    country: z.string().regex(/^[A-Za-z]{2}$/).optional().catch(undefined),
    // The currency the host's screen showed the price and the fee in. Never used, only compared: see checkShown.
    expectedCurrency: z.string().regex(/^[A-Z]{3}$/).optional().catch(undefined),
    security: z.enum(['open', 'verified'], 'Choose who can join.'),
    minAge: z
      .number()
      .int()
      .min(minAccountAge, `The age limit can't be lower than ${minAccountAge}, the youngest age on OTS.`)
      .max(99, 'That age limit is too high.')
      .nullable()
      .default(null),
    utcOffsetMinutes: z.number(NO_SUCH_ZONE).int(NO_SUCH_ZONE).min(-840, NO_SUCH_ZONE).max(840, NO_SUCH_ZONE).default(0),
    photos: z.array(z.string().regex(/^[0-9a-f]{32}$/, 'That photo could not be found.')).max(MAX_PHOTOS, `Add up to ${MAX_PHOTOS} photos.`).default([]),
  });
}

export const MAX_PHOTOS = 8;

// The app works the time zone out by itself, so nobody should ever read this.
const NO_SUCH_ZONE = 'That time zone does not exist.';

/** Rules that span several fields. */
function checkRules(input: ActivityInput): void {
  // An age can only be checked against a scanned ID.
  if (input.minAge !== null && input.security !== 'verified') {
    throw new HttpError(400, 'An age limit needs ID-verified guests — that is how the age is checked.', 'validation');
  }
}

/** A paid activity costs at least and at most what the server is set to, in the currency of its place. */
function checkPrice(ctx: Ctx, priceCents: number, currency: string): void {
  const { min, max } = priceLimits(ctx, currency);
  if (priceCents !== 0 && (priceCents < min || priceCents > max)) {
    throw new HttpError(400, `Make it free, or charge between ${say(min, currency)} and ${say(max, currency)}.`, 'validation');
  }
}

/**
 * The host typed a price, and was shown a listing fee, in the currency their screen had for the pin. If
 * that is not the currency the pin is in, the amounts mean something else than what was on the screen:
 * nothing is charged or saved, and the form is told to ask again.
 */
/** "Swiss francs (CHF)": a host reads the answer, and knows the money by its name before its code. */
const named = (currency: string): string => `${currencyName(currency, 'en')} (${currency})`;

function checkShown(shown: string | undefined, currency: string): void {
  if (shown !== undefined && shown !== currency) {
    throw new HttpError(409, `This place pays in ${named(currency)}, not ${named(shown)}. Check the price, then send it again.`, 'currency_changed');
  }
}

function checkTimes(ctx: Ctx, startsAt: string, endsAt: string): void {
  const now = ctx.now().getTime();
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (start < now - 15 * 60_000) throw new HttpError(400, 'The start time is in the past.', 'validation');
  if (start > now + 90 * 86_400_000) throw new HttpError(400, 'Activities can be posted up to 90 days ahead.', 'validation');
  if (end <= start) throw new HttpError(400, 'The end has to be after the start.', 'validation');
  if (end - start > 24 * 3_600_000) throw new HttpError(400, 'An activity can last at most 24 hours.', 'validation');
}

/** A point 150–350 m away, so the pin gives the neighbourhood but not the door. */
function fuzz(lat: number, lng: number): { lat: number; lng: number } {
  const metres = 150 + Math.random() * 200;
  const angle = Math.random() * 2 * Math.PI;
  const dLat = (metres * Math.cos(angle)) / 111_320;
  const dLng = (metres * Math.sin(angle)) / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return { lat: lat + dLat, lng: lng + dLng };
}

export function addLedger(
  ctx: Ctx,
  e: { userId: number | null; kind: string; amountCents: number; currency: string; affectsBalance?: boolean; activityId?: number | null; ticketId?: number | null; memo?: string },
): void {
  ctx.db.run(
    'INSERT INTO ledger (user_id, kind, amount_cents, currency, affects_balance, activity_id, ticket_id, memo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    e.userId,
    e.kind,
    e.amountCents,
    e.currency,
    e.affectsBalance ? 1 : 0,
    e.activityId ?? null,
    e.ticketId ?? null,
    e.memo ?? '',
    nowIso(ctx),
  );
}

/**
 * Write an activity down. Its price is in the currency of the country the pin
 * is in, which is worked out here from the pin (and the country the address
 * search named, where the outlines agree) unless the caller has done so.
 */
export function insertActivity(ctx: Ctx, hostId: number, input: ActivityInput, featured: boolean, currency: string = moneyAt(ctx, input.lat, input.lng, input.country).currency): number {
  const pub = input.hideExact ? fuzz(input.lat, input.lng) : { lat: input.lat, lng: input.lng };
  return ctx.db.run(
    `INSERT INTO activities (host_id, title, description, category, vibe, tags, lat, lng, public_lat, public_lng, address, hide_exact,
       starts_at, ends_at, utc_offset_minutes, capacity, price_cents, currency, security, min_age, photos, featured, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    hostId,
    input.title,
    input.description,
    input.category,
    input.vibe,
    JSON.stringify(input.tags),
    input.lat,
    input.lng,
    pub.lat,
    pub.lng,
    input.address,
    input.hideExact ? 1 : 0,
    iso(new Date(input.startsAt)),
    iso(new Date(input.endsAt)),
    input.utcOffsetMinutes ?? 0,
    input.capacity,
    input.priceCents,
    currency,
    input.security,
    input.minAge,
    JSON.stringify(input.photos),
    featured ? 1 : 0,
    nowIso(ctx),
  ).lastId;
}

/** Book a listing fee: the host paid it, the platform earned it. It is in the currency of the activity. */
export function recordListingFee(ctx: Ctx, hostId: number, activityId: number, title: string, featured: boolean): void {
  const currency = currencyOf(ctx, ctx.db.get<{ currency: string | null }>('SELECT currency FROM activities WHERE id = ?', activityId)!);
  const fee = listingFeeCents(ctx, featured, currency);
  if (fee <= 0) return;
  const memo = `${featured ? 'Featured listing' : 'Listing'} · ${title}`;
  addLedger(ctx, { userId: hostId, kind: 'listing_fee', amountCents: -fee, currency, activityId, memo });
  addLedger(ctx, { userId: null, kind: 'listing_fee', amountCents: fee, currency, activityId, memo });
}

/** Put an activity on the map. The host pays the listing fee first; nothing is saved if the payment fails. */
export async function createActivity(ctx: Ctx, host: UserRow, body: unknown): Promise<number> {
  const extra = z.object({ featured: z.boolean().default(false), paymentMethod: z.string().default('') });
  const result = activityInputSchema(ctx).extend(extra.shape).safeParse(body);
  if (!result.success) throw new HttpError(400, result.error.issues[0].message, 'validation');
  const { featured, paymentMethod, ...input } = result.data;
  checkTimes(ctx, input.startsAt, input.endsAt);
  checkRules(input);
  // The pin decides the currency: of the price, and of the listing fee the host pays now.
  const { currency } = moneyAt(ctx, input.lat, input.lng, input.country);
  checkShown(input.expectedCurrency, currency);
  checkPrice(ctx, input.priceCents, currency);
  input.photos = checkVenuePhotos(ctx, host.id, input.photos);

  const fee = listingFeeCents(ctx, featured, currency);
  let ref: string | null = null;
  if (fee > 0) {
    const charge = await ctx.payments.authorize({
      amountCents: fee,
      currency,
      method: paymentMethod,
      description: `OTS listing: ${input.title}`,
    });
    if (!charge.ok) throw new HttpError(402, charge.message, 'payment_declined');
    await ctx.payments.capture(charge.ref);
    ref = charge.ref;
  }

  return ctx.db.tx(() => {
    const id = insertActivity(ctx, host.id, input, featured, currency);
    if (ref) {
      ctx.db.run(
        `INSERT INTO payments (user_id, purpose, amount_cents, status, provider, provider_ref, activity_id, created_at, currency)
         VALUES (?, 'listing', ?, 'captured', ?, ?, ?, ?, ?)`,
        host.id, fee, ctx.payments.name, ref, id, nowIso(ctx), currency,
      );
      recordListingFee(ctx, host.id, id, input.title, featured);
    }
    return id;
  });
}

/** Fields that can't change once someone has a spot — they agreed to this time, place and price. */
const LOCKED_ONCE_JOINED = ['startsAt', 'endsAt', 'lat', 'lng', 'address', 'hideExact', 'priceCents', 'security', 'minAge'] as const;

export function updateActivity(ctx: Ctx, host: UserRow, id: number, body: unknown): void {
  const row = getActivityView(ctx, id, host.id);
  if (row.host_id !== host.id) throw new HttpError(403, 'Only the host can edit this activity.', 'forbidden');
  if (row.status !== 'active') throw new HttpError(409, 'This activity was cancelled.', 'cancelled');
  if (row.ends_at <= nowIso(ctx)) throw new HttpError(409, 'This activity is already over.', 'ended');

  const current: ActivityInput = {
    title: row.title,
    description: row.description,
    category: row.category as CategoryId,
    vibe: row.vibe as VibeId,
    tags: JSON.parse(row.tags) as TagId[],
    lat: row.lat,
    lng: row.lng,
    address: row.address,
    hideExact: Boolean(row.hide_exact),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
    priceCents: row.price_cents,
    security: row.security as Security,
    minAge: row.min_age,
    utcOffsetMinutes: row.utc_offset_minutes,
    photos: JSON.parse(row.photos) as string[],
  };
  const patch = activityInputSchema(ctx).partial().safeParse(body);
  if (!patch.success) throw new HttpError(400, patch.error.issues[0].message, 'validation');
  // Only what was sent changes. The schema fills in a default for every field left out — right for a new
  // activity, but here it would quietly wipe the description, tags, photos, age limit and hidden address.
  const sent = new Set(Object.keys(body ?? {}));
  const defined = Object.fromEntries(Object.entries(patch.data).filter(([key, v]) => sent.has(key) && v !== undefined));
  const next: ActivityInput = { ...current, ...defined };
  next.startsAt = iso(new Date(next.startsAt));
  next.endsAt = iso(new Date(next.endsAt));
  // The time zone decides on which day ages are counted, so like the time itself it stays once someone
  // has a spot. It is kept without complaint: the form sends it with every edit, also for a new title.
  if (row.taken > 0) next.utcOffsetMinutes = current.utcOffsetMinutes;

  const changed = (k: keyof ActivityInput) => JSON.stringify(next[k]) !== JSON.stringify(current[k]);
  if (row.taken > 0 && LOCKED_ONCE_JOINED.some(changed)) {
    throw new HttpError(409, 'People have already joined, so the time, place, price and guest rules are locked.', 'locked');
  }
  if (next.capacity < row.taken) {
    throw new HttpError(409, `${row.taken} spots are already taken — you can't go below that.`, 'capacity');
  }
  if (changed('startsAt') || changed('endsAt')) checkTimes(ctx, next.startsAt, next.endsAt);
  checkRules(next);

  // The currency follows the pin. Until the first guest joins, a pin moved to another country takes that
  // country's currency; afterwards place and price are locked anyway. A pin that stays keeps the currency
  // it was given, unless the address search now names the country for it.
  const before = currencyOf(ctx, row);
  const placedAnew = changed('lat') || changed('lng') || next.country !== undefined;
  const currency = row.taken === 0 && placedAnew ? moneyAt(ctx, next.lat, next.lng, next.country).currency : before;
  if (currency !== before && next.priceCents !== 0 && (!sent.has('priceCents') || next.expectedCurrency === undefined)) {
    // 12 dollars are not 12 yen. An amount is never carried into another currency by itself. A price that comes
    // without the money it is meant in cannot be told from one that was carried over, and is not guessed at either.
    throw new HttpError(409, `The pin is now in a place that pays in ${named(currency)}, not ${named(before)}. Set the price again in ${named(currency)}.`, 'currency_changed');
  }
  checkShown(next.expectedCurrency, currency);
  if (currency !== before || changed('priceCents')) checkPrice(ctx, next.priceCents, currency);
  // Only what this edit adds has to be the host's own upload; what the page already shows stays valid.
  if (changed('photos')) next.photos = checkVenuePhotos(ctx, host.id, next.photos, current.photos);

  const moved = changed('lat') || changed('lng') || changed('hideExact');
  const pub = !moved ? { lat: row.public_lat, lng: row.public_lng } : next.hideExact ? fuzz(next.lat, next.lng) : { lat: next.lat, lng: next.lng };
  ctx.db.run(
    `UPDATE activities SET title = ?, description = ?, category = ?, vibe = ?, tags = ?, lat = ?, lng = ?, public_lat = ?, public_lng = ?,
       address = ?, hide_exact = ?, starts_at = ?, ends_at = ?, utc_offset_minutes = ?, capacity = ?, price_cents = ?, currency = ?, security = ?, min_age = ?, photos = ? WHERE id = ?`,
    next.title, next.description, next.category, next.vibe, JSON.stringify(next.tags), next.lat, next.lng, pub.lat, pub.lng,
    next.address, next.hideExact ? 1 : 0, next.startsAt, next.endsAt, next.utcOffsetMinutes ?? 0, next.capacity, next.priceCents, currency, next.security, next.minAge, JSON.stringify(next.photos), id,
  );
}
