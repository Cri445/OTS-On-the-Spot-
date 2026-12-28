import { countryAt, placeAt, type PlaceMoney } from '../shared/currencies';
import { CURRENCIES, comparableAmount, formatMoney, localAmount } from '../shared/money';
import type { PlaceDTO } from '../shared/types';
import type { Ctx } from './util';

/*
 * Money on the server. Every activity is priced in the currency of the
 * country its pin is in; its tickets, payments and ledger rows carry that
 * currency. The settings (listing fees, price limits) are written in the
 * currency the server is set to, and are turned into each other currency
 * through OTS's own table of prices (shared/money.ts), never through an
 * exchange rate.
 */

/**
 * The currency of a row. One written before currencies were kept has none,
 * and is in the currency the server is set to.
 */
export const currencyOf = (ctx: Ctx, row: { currency: string | null }): string => row.currency ?? ctx.config.currency;

/** For SQL: the currency of a row of `table`, with the same rule. Takes the server's currency as its one parameter. */
export const currencySql = (table: string): string => `COALESCE(${table}.currency, ?)`;

/**
 * The country a pin lies in and the currency an activity there is priced in.
 * `said` is the country the address search named, if any; it is believed only
 * where the server's own outlines agree (see placeAt).
 */
export function moneyAt(ctx: Ctx, lat: number, lng: number, said?: string | null): PlaceMoney {
  return placeAt(lat, lng, said, ctx.config.currency);
}

/** Answers already given by `countryOfPin`. Pins are looked up far more often than they move. */
const countriesFound = new Map<string, string | null>();

/**
 * The country a pin lies in, by the server's own outlines, for saying where
 * an activity is ("Japan"). Null out at sea. Pins within about a kilometre of
 * one another share an answer, so a list of several hundred activities is
 * looked up once and not with every request.
 */
export function countryOfPin(lat: number, lng: number): string | null {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  let found = countriesFound.get(key);
  if (found === undefined) {
    if (countriesFound.size >= 20_000) countriesFound.clear();
    found = countryAt(lat, lng);
    countriesFound.set(key, found);
  }
  return found;
}

/** What it costs to put an activity on the map, in the activity's currency. */
export function listingFeeCents(ctx: Ctx, featured: boolean, currency: string): number {
  const fee = featured ? ctx.config.listingFeeFeaturedCents : ctx.config.listingFeeStandardCents;
  return localAmount(fee, ctx.config.currency, currency);
}

/** The lowest and the highest price a paid activity can have, in its currency. */
export function priceLimits(ctx: Ctx, currency: string): { min: number; max: number } {
  return {
    min: localAmount(ctx.config.minPriceCents, ctx.config.currency, currency),
    max: localAmount(ctx.config.maxPriceCents, ctx.config.currency, currency),
  };
}

/** Everything the host form needs to know about a point on the map. */
export function describePlace(ctx: Ctx, lat: number, lng: number, said?: string | null): PlaceDTO {
  const { country, currency } = moneyAt(ctx, lat, lng, said);
  const { min, max } = priceLimits(ctx, currency);
  return {
    country,
    currency,
    listingFeeCents: { standard: listingFeeCents(ctx, false, currency), featured: listingFeeCents(ctx, true, currency) },
    minPriceCents: min,
    maxPriceCents: max,
  };
}

/**
 * "Up to 20 francs" for every currency: the highest price that is not above
 * `amount` of `currency`, as JSON by currency code. An activity priced in
 * yen is compared with what 20 francs are in yen by OTS's table.
 */
export function ceilingByCurrency(ctx: Ctx, amount: number, currency: string): string {
  const codes = new Set([...CURRENCIES, ctx.config.currency, currency]);
  return JSON.stringify(Object.fromEntries([...codes].map((code) => [code, Math.floor(comparableAmount(amount, currency, code) + 1e-6)])));
}

/** An amount in words for a message from the server, which does not know the reader's language: "CHF 12", "$1". */
export const say = (cents: number, currency: string): string => formatMoney(cents, currency, 'en-US').replace(/\u00a0/g, ' ');
