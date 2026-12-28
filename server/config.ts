import type { AppConfig, DemoCity, DemoPersona } from '../shared/types';
import { areaOfPlaces } from './demo-places';

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  return n;
}

/**
 * A switch that is off unless it is set to 1 or true. Anything else is refused
 * instead of guessed at: read loosely, "false" and "0" used to switch it on.
 */
function flag(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = (env[name] ?? '').trim().toLowerCase();
  if (raw === '' || raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  throw new Error(`Environment variable ${name} must be 1 or left empty, got "${env[name]}"`);
}

/**
 * Where demo mode has sample activities to show. Every sample has a real
 * place within 3.5 km of its city's centre (see demo-places.ts), so a centre
 * cannot be moved without looking at those places again; a test fails if a
 * place ends up outside that circle.
 */
const DEMO_CITIES: DemoCity[] = [
  { id: 'new-york', name: 'New York', lat: 40.7359, lng: -73.9911 },
  { id: 'zurich', name: 'Zürich', lat: 47.385, lng: 8.522 },
  { id: 'berlin', name: 'Berlin', lat: 52.52, lng: 13.405 },
  { id: 'london', name: 'London', lat: 51.53, lng: -0.123 },
].map((city) => ({ ...city, area: areaOfPlaces(city.id) }));

export interface Config {
  port: number;
  dbPath: string;
  demoMode: boolean;
  /**
   * The currency the amounts below are written in, and the one an activity is priced in where its pin
   * lies in no country. Everywhere else an activity takes the currency of the country its pin is in, and
   * the fees and limits become the friendly amount they come to there (see fromUsd in shared/money.ts).
   * It is also the currency of every row a database held before currencies were kept.
   */
  currency: string;
  /** Platform cut of each ticket in basis points (500 = 5%), rounded in the smallest unit of the ticket's currency. */
  commissionBps: number;
  listingFeeStandardCents: number;
  listingFeeFeaturedCents: number;
  /** Guests can cancel for a full refund until this long before the start. */
  refundCutoffMinutes: number;
  /** How long a group's spots are held while everyone pays their share. */
  groupHoldMinutes: number;
  maxGroupSize: number;
  minPriceCents: number;
  maxPriceCents: number;
  /** Youngest age allowed to hold an account. Activities can ask for more. */
  minAccountAge: number;
  mapCenter: { lat: number; lng: number; zoom: number };
  /** Cities that get sample activities in demo mode. The first is where the map opens by default. */
  demoCities: DemoCity[];
  tileUrl: string;
  tileAttribution: string;
  geocoderUrl: string;
  adminEmails: string[];
  /** What it takes to sign up with one of the admin addresses. Empty: they cannot be signed up with at all. */
  adminSetupCode: string;
  trustProxy: boolean;
  /** Turn off request rate limiting (used by the test suite). */
  rateLimit: boolean;
}

/** The login every visitor of the demo shares. Its password is printed in the README. */
const DEMO_LOGIN = 'demo@ots.app';

/** The addresses in ADMIN_EMAILS, or what stands in for them when it is not set. */
function listedAdmins(env: NodeJS.ProcessEnv, demoMode: boolean): string[] {
  return (env.ADMIN_EMAILS ?? (demoMode ? DEMO_LOGIN : ''))
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const demoMode = env.DEMO_MODE !== 'false';
  return {
    port: num(env, 'PORT', 3001),
    dbPath: env.DATABASE_PATH ?? 'data/ots.db',
    demoMode,
    currency: (env.CURRENCY ?? 'USD').toUpperCase(),
    commissionBps: num(env, 'COMMISSION_BPS', 500),
    listingFeeStandardCents: num(env, 'LISTING_FEE_STANDARD_CENTS', 100),
    listingFeeFeaturedCents: num(env, 'LISTING_FEE_FEATURED_CENTS', 200),
    refundCutoffMinutes: num(env, 'REFUND_CUTOFF_MINUTES', 120),
    groupHoldMinutes: num(env, 'GROUP_HOLD_MINUTES', 10),
    maxGroupSize: num(env, 'MAX_GROUP_SIZE', 8),
    minPriceCents: num(env, 'MIN_PRICE_CENTS', 100),
    maxPriceCents: num(env, 'MAX_PRICE_CENTS', 50_000),
    minAccountAge: num(env, 'MIN_ACCOUNT_AGE', 16),
    mapCenter: {
      lat: num(env, 'MAP_CENTER_LAT', DEMO_CITIES[0].lat),
      lng: num(env, 'MAP_CENTER_LNG', DEMO_CITIES[0].lng),
      zoom: num(env, 'MAP_ZOOM', 14),
    },
    demoCities: DEMO_CITIES,
    tileUrl: env.TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileAttribution:
      env.TILE_ATTRIBUTION ??
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    geocoderUrl: env.GEOCODER_URL ?? 'https://nominatim.openstreetmap.org',
    // The Demo login is an admin so that visitors of the demo can open the revenue page. Outside demo mode that
    // would hand the page to anybody who has read the README, so there it does not count, listed or not.
    adminEmails: listedAdmins(env, demoMode).filter((email) => demoMode || email !== DEMO_LOGIN),
    adminSetupCode: (env.ADMIN_SETUP_CODE ?? '').trim(),
    trustProxy: flag(env, 'TRUST_PROXY'),
    rateLimit: env.RATE_LIMIT !== 'false',
  };
}

/**
 * Which of the two outside services are the built-in stand-ins. Switching demo
 * mode off does not replace them, so this is what the "simulated" notices in
 * the app go by, not demo mode.
 */
export function simulatedParts(payments: { name: string }, identity: { name: string }): AppConfig['simulated'] {
  return { payments: payments.name === 'demo', identity: identity.name === 'demo' };
}

/**
 * What whoever starts the server should be told, one line each. Nothing here
 * stops the server: these are set-ups that work, but not the way they look.
 */
export function startupWarnings(c: Config, opts: { production: boolean; simulated: AppConfig['simulated']; env?: NodeJS.ProcessEnv }): string[] {
  const warnings: string[] = [];
  if (!c.demoMode && listedAdmins(opts.env ?? {}, false).includes(DEMO_LOGIN)) {
    warnings.push(`ADMIN_EMAILS lists ${DEMO_LOGIN}, which is ignored while DEMO_MODE is off: it is the shared demo login, and its password is public. List your own address instead.`);
  }
  // In demo mode everybody is told on every screen. Without it, this line and the notes at the checkout and the ID check are all there is.
  if (!c.demoMode && opts.simulated.payments) {
    warnings.push('DEMO_MODE is off, but payments are still SIMULATED: no real money moves, whatever the app shows as paid, earned or paid out. Connect a payment provider in server/payments.ts before real members sign up.');
  }
  if (!c.demoMode && opts.simulated.identity) {
    warnings.push('DEMO_MODE is off, but ID checks are still SIMULATED: no document is looked at and any name and date of birth is accepted, so "ID-verified" and age limits are only as good as what people type. Connect an ID service in server/identity.ts before real members sign up.');
  }
  if (opts.production && !c.trustProxy) {
    warnings.push(
      'TRUST_PROXY is not set. If a reverse proxy or hosting platform sits in front of this server, set TRUST_PROXY=1: ' +
        'without it the login cookie is sent without the Secure flag and all visitors share one rate limit.',
    );
  }
  return warnings;
}

/** What the web app is told about the set-up. The demo extras stay empty outside demo mode. */
export function publicConfig(c: Config, paymentMethods: AppConfig['paymentMethods'], simulated: AppConfig['simulated'], demoPersonas: DemoPersona[] = []): AppConfig {
  return {
    demoMode: c.demoMode,
    simulated,
    currency: c.currency,
    commissionBps: c.commissionBps,
    listingFeeCents: { standard: c.listingFeeStandardCents, featured: c.listingFeeFeaturedCents },
    refundCutoffMinutes: c.refundCutoffMinutes,
    groupHoldMinutes: c.groupHoldMinutes,
    maxGroupSize: c.maxGroupSize,
    minPriceCents: c.minPriceCents,
    maxPriceCents: c.maxPriceCents,
    minAccountAge: c.minAccountAge,
    mapCenter: c.mapCenter,
    tileUrl: c.tileUrl,
    tileAttribution: c.tileAttribution,
    geocoderUrl: c.geocoderUrl,
    paymentMethods,
    demoCities: c.demoMode ? c.demoCities : [],
    demoPersonas: c.demoMode ? demoPersonas : [],
  };
}
