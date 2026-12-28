import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { loadConfig, type Config } from '../config';
import { BASE_SCHEMA, Db, MIGRATIONS } from '../db';
import { ensureDemoData } from '../demo';
import { getAdminStats, getWallet } from '../hosting';
import { loadUser } from '../auth';
import { DemoIdentityProvider } from '../identity';
import { DemoPaymentProvider } from '../payments';
import type { Ctx } from '../util';
import { HOUR, hostActivity, inOneCurrency, revenueIn, startTestApp, type Client, type TestApp } from './helpers';

const PAY = { paymentMethod: 'demo_card_ok' };

const NEW_YORK = { lat: 40.73, lng: -73.99 };
const ZURICH = { lat: 47.385, lng: 8.522 };
const TOKYO = { lat: 35.6812, lng: 139.7671 };
const KUWAIT = { lat: 29.3759, lng: 47.9774 };
const MID_ATLANTIC = { lat: 30, lng: -40 };
/** The old town of Konstanz: in Germany, and a few hundred metres from Switzerland. */
const KONSTANZ = { lat: 47.6603, lng: 9.1758 };

function scenario(name: string, fn: (t: TestApp) => Promise<void>, config: Partial<Config> = {}) {
  test(name, async () => {
    const t = await startTestApp(config);
    try {
      await fn(t);
    } finally {
      t.close();
    }
  });
}

const activityOf = async (c: Client, id: number) => (await c.get(`/activities/${id}`)).body.activity;
const walletOf = async (c: Client) => (await c.get('/wallet')).body.wallet;
const charges = (t: TestApp) => [...t.payments.charges.values()].map((c) => [c.amountCents, c.currency, c.status]);
/** Every ledger row of an activity as "kind amount currency", in the order they were written. */
const ledgerOf = (t: TestApp, activityId: number) =>
  t.ctx.db.all<{ kind: string; amount_cents: number; currency: string | null; user_id: number | null }>('SELECT kind, amount_cents, currency, user_id FROM ledger WHERE activity_id = ? ORDER BY id', activityId)
    .map((r) => `${r.user_id === null ? 'OTS ' : ''}${r.kind} ${r.amount_cents} ${r.currency}`);

// ------------------------------------------------------------ the pin decides

scenario('currency: an activity is priced in the money of the country its pin is in', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const make = async (place: object, priceCents: number) => {
    const res = await host.post('/activities', t.activity({ ...place, priceCents }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.activity ?? (await activityOf(host, res.body.id));
  };
  assert.deepEqual([(await make(NEW_YORK, 1200)).currency, (await make(ZURICH, 1200)).currency, (await make(TOKYO, 1800)).currency], ['USD', 'CHF', 'JPY']);
  assert.equal((await make(KUWAIT, 3500)).currency, 'KWD');
  assert.equal((await make(MID_ATLANTIC, 1200)).currency, 'USD', 'on the open sea, the currency the server is set to');

  // The list, the pins on the map and the host's own page say the same.
  const listed = (await host.get('/activities')).body.activities;
  assert.deepEqual(listed.map((a: any) => a.currency).sort(), ['CHF', 'JPY', 'KWD', 'USD', 'USD']);
  assert.deepEqual((await host.get('/hosting')).body.activities.map((a: any) => a.currency).sort(), ['CHF', 'JPY', 'KWD', 'USD', 'USD']);
});

scenario('currency: where no country is found the activity takes the currency the server is set to', async (t) => {
  const { host, id } = await hostActivity(t, { ...MID_ATLANTIC, priceCents: 1200 });
  assert.equal((await activityOf(host, id)).currency, 'EUR');
  // And a pin in a country is in that country's money, whatever the server is set to.
  const zurich = await host.post('/activities', t.activity({ ...ZURICH, priceCents: 1200 }));
  assert.equal((await activityOf(host, zurich.body.id)).currency, 'CHF');
}, { currency: 'EUR' });

scenario('currency: a currency sent with the request is not believed', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const res = await host.post('/activities', t.activity({ ...NEW_YORK, priceCents: 1200, currency: 'JPY' }));
  assert.equal(res.status, 201);
  assert.equal((await activityOf(host, res.body.id)).currency, 'USD');
  // The listing fee was charged in dollars as well: one dollar, not one yen.
  assert.deepEqual(charges(t), [[100, 'USD', 'captured']]);

  assert.equal((await host.patch(`/activities/${res.body.id}`, { currency: 'JPY' })).status, 200);
  assert.equal((await activityOf(host, res.body.id)).currency, 'USD');
});

scenario('currency: a host whose screen showed other money than the pin is in pays nothing and is asked to look again', async (t) => {
  const host = await t.person('Hana', { verified: true });
  // The form still showed dollars when the pin had been moved to Zürich: 12 dollars and a one-dollar fee were on the screen.
  const stale = await host.post('/activities', t.activity({ ...ZURICH, priceCents: 1200, expectedCurrency: 'USD' }));
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'currency_changed']);
  assert.match(stale.body.error.message, /CHF/);
  // Said in words a host knows, with the codes for whoever needs them.
  assert.equal(stale.body.error.message, 'This place pays in Swiss francs (CHF), not US dollars (USD). Check the price, then send it again.');
  assert.deepEqual(charges(t), [], 'no listing fee was taken');
  assert.equal((await host.get('/hosting')).body.activities.length, 0);

  const right = await host.post('/activities', t.activity({ ...ZURICH, priceCents: 1200, expectedCurrency: 'CHF' }));
  assert.equal(right.status, 201, JSON.stringify(right.body));
  const id = right.body.id;

  // The same when the pin of an activity is moved: what the screen showed has to be what the pin is in.
  const moved = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 1800, expectedCurrency: 'CHF' });
  assert.deepEqual([moved.status, moved.body.error.code], [409, 'currency_changed']);
  assert.equal((await activityOf(host, id)).currency, 'CHF');
  assert.equal((await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 1800, expectedCurrency: 'JPY' })).status, 200);
  assert.deepEqual([(await activityOf(host, id)).currency, (await activityOf(host, id)).priceCents], ['JPY', 1800]);
});

scenario('currency: the country named by the address search counts only where the pin is in or near that country', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const at = async (place: object, country?: string) => {
    const res = await host.post('/activities', t.activity({ ...place, priceCents: 1200, ...(country === undefined ? {} : { country }) }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return (await activityOf(host, res.body.id)).currency;
  };
  // A few hundred metres from the border, the outlines alone are not exact enough. The address search is.
  assert.equal(await at(KONSTANZ, 'DE'), 'EUR');
  assert.equal(await at(KONSTANZ, 'de'), 'EUR');
  assert.equal(await at(KONSTANZ, 'CH'), 'CHF');
  // Nowhere near: New York does not become Swiss, nor Zürich Japanese.
  assert.equal(await at(NEW_YORK, 'CH'), 'USD');
  assert.equal(await at(ZURICH, 'JP'), 'CHF');
  // Nonsense is passed over, not complained about.
  assert.equal(await at(ZURICH, 'Switzerland'), 'CHF');
  assert.equal(await at(ZURICH, ''), 'CHF');
});

scenario('place: the host form can ask what a pin will be charged in', async (t) => {
  const anyone = t.anonymous();
  const place = async (query: string) => (await anyone.get(`/place?${query}`)).body.place;
  assert.deepEqual(await place('lat=47.385&lng=8.522'), { country: 'CH', currency: 'CHF', listingFeeCents: { standard: 100, featured: 200 }, minPriceCents: 100, maxPriceCents: 50_000 });
  assert.deepEqual(await place('lat=35.6812&lng=139.7671'), { country: 'JP', currency: 'JPY', listingFeeCents: { standard: 150, featured: 300 }, minPriceCents: 150, maxPriceCents: 75_000 });
  assert.deepEqual(await place('lat=29.3759&lng=47.9774'), { country: 'KW', currency: 'KWD', listingFeeCents: { standard: 300, featured: 600 }, minPriceCents: 300, maxPriceCents: 150_000 });
  assert.deepEqual(await place('lat=30&lng=-40'), { country: null, currency: 'USD', listingFeeCents: { standard: 100, featured: 200 }, minPriceCents: 100, maxPriceCents: 50_000 });
  assert.equal((await place(`lat=${KONSTANZ.lat}&lng=${KONSTANZ.lng}&country=de`)).country, 'DE');
  assert.equal((await place('lat=40.73&lng=-73.99&country=ch')).country, 'US');
  for (const bad of ['', 'lat=47', 'lat=abc&lng=8', 'lat=91&lng=8', 'lat=47&lng=181']) {
    assert.equal((await anyone.get(`/place?${bad}`)).status, 400, bad);
  }
  // Nothing, a blank and numbers in other notations are no degrees: none of them is taken for a place on the equator.
  for (const bad of ['lat=&lng=', 'lat=%20&lng=%20', 'lat=47.385&lng=', 'lat=&lng=8.522', 'lat=0x10&lng=0b11', 'lat=0o17&lng=8', 'lat=47,385&lng=8,522', 'lat=%2047.385&lng=8.522', 'lat=Infinity&lng=8', 'lat=47&lat=48&lng=8', 'lat[]=47&lng=8', 'lat=4_7&lng=8', 'lat=47.3.8&lng=8']) {
    const refused = await anyone.get(`/place?${bad}`);
    assert.deepEqual([refused.status, refused.body.error?.code], [400, 'validation'], bad);
  }
  // Plain decimal numbers are, however they are written: the middle of a map is sent as "-0.00", a tiny one with an exponent.
  assert.deepEqual(await place('lat=47.385&lng=8.522'), await place('lat=%2B47.3850&lng=8.522e0'));
  assert.equal((await place('lat=-0.00&lng=-25')).currency, 'USD');
  assert.equal((await place('lat=1e-7&lng=-25.')).country, null);
  assert.equal((await place('lat=.5&lng=32.5')).country, 'UG');
});

// ------------------------------------------------------------ fees and limits

scenario('listing fees: a host pays the friendly amount of the place, charged in its currency', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const list = async (place: object, featured: boolean) => {
    const res = await host.post('/activities', t.activity({ ...place, priceCents: 0, featured }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as number;
  };
  const zurich = await list(ZURICH, false);
  const tokyo = await list(TOKYO, false);
  const tokyoFeatured = await list(TOKYO, true);
  const kuwait = await list(KUWAIT, true);
  assert.deepEqual(charges(t), [[100, 'CHF', 'captured'], [150, 'JPY', 'captured'], [300, 'JPY', 'captured'], [600, 'KWD', 'captured']]);
  assert.deepEqual(ledgerOf(t, zurich), ['listing_fee -100 CHF', 'OTS listing_fee 100 CHF']);
  assert.deepEqual(ledgerOf(t, tokyo), ['listing_fee -150 JPY', 'OTS listing_fee 150 JPY']);
  assert.deepEqual(ledgerOf(t, tokyoFeatured), ['listing_fee -300 JPY', 'OTS listing_fee 300 JPY']);
  assert.deepEqual(ledgerOf(t, kuwait), ['listing_fee -600 KWD', 'OTS listing_fee 600 KWD']);
  assert.deepEqual(
    t.ctx.db.all<{ amount_cents: number; currency: string }>(`SELECT amount_cents, currency FROM payments WHERE purpose = 'listing' ORDER BY id`).map((p) => `${p.amount_cents} ${p.currency}`),
    ['100 CHF', '150 JPY', '300 JPY', '600 KWD'],
  );
});

scenario('prices: the lowest and the highest price follow the currency of the place', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const tryPrice = async (place: object, priceCents: number) => {
    const res = await host.post('/activities', t.activity({ ...place, priceCents }));
    return res.status === 201 ? 'ok' : `${res.status} ${res.body.error.message}`;
  };
  // Dollars: 1 to 500.
  assert.equal(await tryPrice(NEW_YORK, 99), '400 Make it free, or charge between $1 and $500.');
  assert.equal(await tryPrice(NEW_YORK, 100), 'ok');
  assert.equal(await tryPrice(NEW_YORK, 50_000), 'ok');
  assert.equal(await tryPrice(NEW_YORK, 50_001), '400 Make it free, or charge between $1 and $500.');
  // Yen: 150 to 75,000. A hundred yen is too little, sixty thousand is fine though the number is above 50,000.
  assert.equal(await tryPrice(TOKYO, 100), '400 Make it free, or charge between ¥150 and ¥75,000.');
  assert.equal(await tryPrice(TOKYO, 150), 'ok');
  assert.equal(await tryPrice(TOKYO, 60_000), 'ok');
  assert.equal(await tryPrice(TOKYO, 75_001), '400 Make it free, or charge between ¥150 and ¥75,000.');
  // Francs, and a currency with three decimals.
  assert.equal(await tryPrice(ZURICH, 50), '400 Make it free, or charge between CHF 1 and CHF 500.');
  assert.equal(await tryPrice(KUWAIT, 200), '400 Make it free, or charge between KWD 0.300 and KWD 150.');
  assert.equal(await tryPrice(KUWAIT, 300), 'ok');
  // Free is fine everywhere, and an amount is a whole number of the smallest unit.
  assert.equal(await tryPrice(TOKYO, 0), 'ok');
  assert.equal((await host.post('/activities', t.activity({ ...TOKYO, priceCents: 1800.5 }))).status, 400);
  assert.equal((await host.post('/activities', t.activity({ ...TOKYO, priceCents: -150 }))).status, 400);
  // Nobody was charged a listing fee for an activity that was turned down.
  assert.equal(charges(t).length, 6);
});

// --------------------------------------------------------- paying and refunds

scenario('paying: the card is charged in the currency of the activity, and the 5% cut is rounded in its smallest unit', async (t) => {
  // 1,850 yen: 5% are 92.5 yen, and there is no half yen.
  const { host, id } = await hostActivity(t, { ...TOKYO, priceCents: 1850 });
  const guest = await t.person('Gus');
  const join = await guest.post(`/activities/${id}/join`, { ...PAY, expected: { priceCents: 1850, currency: 'JPY' } });
  assert.equal(join.status, 201, JSON.stringify(join.body));
  const ticket = join.body.activity.viewer.ticket;
  assert.deepEqual([ticket.priceCents, ticket.currency, ticket.activity.currency], [1850, 'JPY', 'JPY']);
  assert.deepEqual((await guest.get('/tickets')).body.tickets.map((x: any) => [x.priceCents, x.currency]), [[1850, 'JPY']]);
  assert.deepEqual(charges(t), [[150, 'JPY', 'captured'], [1850, 'JPY', 'captured']]);
  assert.deepEqual(ledgerOf(t, id), [
    'listing_fee -150 JPY', 'OTS listing_fee 150 JPY',
    'ticket -1850 JPY', 'earning 1757 JPY', 'OTS commission 93 JPY',
  ]);
  assert.deepEqual(
    t.ctx.db.all<{ price_cents: number; fee_cents: number; currency: string }>('SELECT price_cents, fee_cents, currency FROM tickets').map((r) => ({ ...r })),
    [{ price_cents: 1850, fee_cents: 93, currency: 'JPY' }],
  );

  const wallet = inOneCurrency(await walletOf(host), 'JPY');
  assert.deepEqual([wallet.pendingCents, wallet.availableCents, wallet.earnedCents], [1757, 0, 1757]);
  assert.ok(wallet.entries.every((e: any) => e.currency === 'JPY'));
  const door = (await host.get(`/activities/${id}/attendees`)).body.attendees;
  assert.deepEqual(door.map((g: any) => [g.priceCents, g.currency]), [[1850, 'JPY']]);
  const hosting = (await host.get('/hosting')).body.activities[0];
  assert.deepEqual([hosting.currency, hosting.grossCents, hosting.netCents], ['JPY', 1850, 1757]);
});

scenario('paying: a price in a currency with three decimals keeps its thousandths', async (t) => {
  // 3.550 dinars: 5% are 177.5 fils.
  const { host, id } = await hostActivity(t, { ...KUWAIT, priceCents: 3550 });
  assert.equal((await (await t.person('Gus')).post(`/activities/${id}/join`, PAY)).status, 201);
  assert.deepEqual(charges(t), [[300, 'KWD', 'captured'], [3550, 'KWD', 'captured']]);
  const wallet = inOneCurrency(await walletOf(host), 'KWD');
  assert.deepEqual([wallet.pendingCents, wallet.earnedCents], [3372, 3372]);
});

scenario('paying: a guest who was shown the price in other money is asked to look again', async (t) => {
  const { id } = await hostActivity(t, { ...ZURICH, priceCents: 1200 });
  const guest = await t.person('Gus');
  // The page said 12 dollars. It is 12 francs.
  const stale = await guest.post(`/activities/${id}/join`, { ...PAY, expected: { priceCents: 1200, currency: 'USD' } });
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'terms_changed']);
  assert.deepEqual(charges(t), [[100, 'CHF', 'captured']], 'and is not charged');
  assert.equal((await guest.post(`/activities/${id}/join`, { ...PAY, expected: { priceCents: 1200, currency: 'CHF' } })).status, 201);
});

scenario('refunds: the money goes back in the currency it came in', async (t) => {
  const { host, id } = await hostActivity(t, { ...TOKYO, priceCents: 1850 });
  const guest = await t.person('Gus');
  const ticket = (await guest.post(`/activities/${id}/join`, PAY)).body.activity.viewer.ticket;
  assert.equal((await guest.post(`/tickets/${ticket.id}/cancel`)).status, 200);

  const charge = [...t.payments.charges.values()].find((c) => c.amountCents === 1850)!;
  assert.deepEqual([charge.currency, charge.refundedCents], ['JPY', 1850]);
  assert.deepEqual(ledgerOf(t, id).slice(5), ['refund 1850 JPY', 'earning_reversal -1757 JPY', 'OTS commission_reversal -93 JPY']);
  const wallet = inOneCurrency(await walletOf(host), 'JPY');
  assert.deepEqual([wallet.pendingCents, wallet.earnedCents], [0, 0]);
  assert.deepEqual((await walletOf(guest)).entries.map((e: any) => [e.kind, e.amountCents, e.currency]), [['refund', 1850, 'JPY'], ['ticket', -1850, 'JPY']]);
});

scenario('refunds: when the host cancels, every guest is refunded in the activity\'s currency', async (t) => {
  const { host, id } = await hostActivity(t, { ...ZURICH, priceCents: 1250 });
  for (const name of ['Gus', 'Gil']) assert.equal((await (await t.person(name)).post(`/activities/${id}/join`, PAY)).status, 201);
  assert.equal(inOneCurrency(await walletOf(host), 'CHF').pendingCents, 2 * (1250 - 63));
  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  assert.deepEqual(charges(t), [[100, 'CHF', 'captured'], [1250, 'CHF', 'captured'], [1250, 'CHF', 'captured']]);
  assert.deepEqual([...t.payments.charges.values()].map((c) => c.refundedCents), [0, 1250, 1250]);
  assert.deepEqual([inOneCurrency(await walletOf(host), 'CHF').pendingCents, inOneCurrency(await walletOf(host), 'CHF').earnedCents], [0, 0]);
  const stats = revenueIn((await getStats(t)), 'CHF');
  assert.deepEqual([stats.listingFeesCents, stats.commissionCents, stats.ticketVolumeCents], [100, 0, 0]);
});

const getStats = async (t: TestApp) => getAdminStats(t.ctx);

scenario('groups: the share and the total are in the activity\'s currency, whoever pays', async (t) => {
  const { host, id } = await hostActivity(t, { ...TOKYO, priceCents: 1850 });
  const leader = await t.person('Lea');
  const friend = await t.person('Fay');

  // The leader pays for both.
  const code = (await leader.post(`/activities/${id}/groups`)).body.code;
  assert.equal((await friend.post(`/groups/${code}/join`)).status, 200);
  const lobby = (await leader.get(`/groups/${code}`)).body.group;
  assert.deepEqual([lobby.shareCents, lobby.totalCents, lobby.currency], [1850, 3700, 'JPY']);
  const lock = await leader.post(`/groups/${code}/lock`, { ...PAY, payMode: 'leader', expected: { priceCents: 1850, currency: 'JPY' } });
  assert.equal(lock.status, 200, JSON.stringify(lock.body));
  assert.deepEqual(charges(t).slice(1), [[3700, 'JPY', 'captured']]);
  assert.equal(inOneCurrency(await walletOf(host), 'JPY').pendingCents, 2 * 1757);
  assert.deepEqual((await walletOf(leader)).entries.map((e: any) => [e.amountCents, e.currency]), [[-3700, 'JPY']]);

  // Everyone pays their own.
  const second = await t.person('Sol');
  const third = await t.person('Tia');
  const split = (await second.post(`/activities/${id}/groups`)).body.code;
  assert.equal((await third.post(`/groups/${split}/join`)).status, 200);
  assert.equal((await second.post(`/groups/${split}/lock`, { payMode: 'split' })).status, 200);
  const stale = await second.post(`/groups/${split}/pay`, { ...PAY, expected: { priceCents: 1850, currency: 'USD' } });
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'terms_changed']);
  for (const member of [second, third]) assert.equal((await member.post(`/groups/${split}/pay`, { ...PAY, expected: { priceCents: 1850, currency: 'JPY' } })).status, 200);
  assert.deepEqual(charges(t).slice(2), [[1850, 'JPY', 'captured'], [1850, 'JPY', 'captured']]);
  assert.equal(inOneCurrency(await walletOf(host), 'JPY').pendingCents, 4 * 1757);
  assert.deepEqual(
    t.ctx.db.all<{ purpose: string; currency: string }>(`SELECT purpose, currency FROM payments WHERE purpose != 'listing' ORDER BY id`).map((p) => `${p.purpose} ${p.currency}`),
    ['group_total JPY', 'group_share JPY', 'group_share JPY'],
  );
});

// ------------------------------------------------------------ moving the pin

scenario('moving the pin: until someone has joined, another country means another currency', async (t) => {
  const { host, id } = await hostActivity(t, { ...NEW_YORK, priceCents: 1200 });
  const currency = async () => (await activityOf(host, id)).currency;

  // Twelve dollars are not twelve yen: the price has to be said again.
  const moved = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station' });
  assert.deepEqual([moved.status, moved.body.error.code], [409, 'currency_changed']);
  assert.match(moved.body.error.message, /JPY/);
  assert.equal(moved.body.error.message, 'The pin is now in a place that pays in Japanese yen (JPY), not US dollars (USD). Set the price again in Japanese yen (JPY).');
  assert.deepEqual([await currency(), (await activityOf(host, id)).priceCents], ['USD', 1200], 'nothing was changed');

  // A price that does not say which money it is in cannot be told from the old one carried over: 1,200 could be
  // the twelve dollars again. It is refused the same way, and so is one whose money is no currency code.
  for (const unsaid of [{ priceCents: 1200 }, { priceCents: 1800 }, { priceCents: 1800, expectedCurrency: 'yen' }, { priceCents: 1800, expectedCurrency: null }]) {
    const guessed = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', ...unsaid });
    assert.deepEqual([guessed.status, guessed.body.error?.code], [409, 'currency_changed'], JSON.stringify(unsaid));
    assert.equal(guessed.body.error.message, 'The pin is now in a place that pays in Japanese yen (JPY), not US dollars (USD). Set the price again in Japanese yen (JPY).');
    assert.deepEqual([await currency(), (await activityOf(host, id)).priceCents, (await activityOf(host, id)).lat], ['USD', 1200, NEW_YORK.lat], 'nothing was changed');
  }
  // Said in the money of the old place, it is the form that is out of date.
  const stale = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 1800, expectedCurrency: 'USD' });
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'currency_changed']);

  // With a price in the money of the new place it moves, and the limits are those of the new currency.
  const tooLittle = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 120, expectedCurrency: 'JPY' });
  assert.deepEqual([tooLittle.status, tooLittle.body.error.message], [400, 'Make it free, or charge between ¥150 and ¥75,000.']);
  const ok = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 1800, expectedCurrency: 'JPY' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.activity.currency, ok.body.activity.priceCents], ['JPY', 1800]);

  // Within the country nothing changes, and other edits leave the currency alone.
  assert.equal((await host.patch(`/activities/${id}`, { lat: 34.6937, lng: 135.5023, address: 'Osaka' })).status, 200);
  assert.equal((await host.patch(`/activities/${id}`, { title: 'Renamed' })).status, 200);
  assert.deepEqual([await currency(), (await activityOf(host, id)).priceCents], ['JPY', 1800]);

  // A free activity has no price to say again.
  assert.equal((await host.patch(`/activities/${id}`, { priceCents: 0 })).status, 200);
  assert.equal((await host.patch(`/activities/${id}`, { ...ZURICH, address: 'Zürich HB' })).status, 200);
  assert.deepEqual([await currency(), (await activityOf(host, id)).priceCents], ['CHF', 0]);

  // The listing fee was paid where the activity was first put, and stays as it was booked.
  assert.deepEqual(ledgerOf(t, id), ['listing_fee -100 USD', 'OTS listing_fee 100 USD']);
});

scenario('moving the pin: once a guest has joined, place, price and currency are locked', async (t) => {
  const { host, id } = await hostActivity(t, { ...NEW_YORK, priceCents: 1200 });
  assert.equal((await (await t.person('Gus')).post(`/activities/${id}/join`, PAY)).status, 201);
  const moved = await host.patch(`/activities/${id}`, { ...TOKYO, address: 'Tokyo Station', priceCents: 1800 });
  assert.deepEqual([moved.status, moved.body.error.code], [409, 'locked']);
  // Naming another country for the same pin does not get around it either.
  assert.equal((await host.patch(`/activities/${id}`, { title: 'Renamed', country: 'CA' })).status, 200);
  const a = await activityOf(host, id);
  assert.deepEqual([a.currency, a.priceCents, a.lat], ['USD', 1200, NEW_YORK.lat]);
});

// --------------------------------------------------- never adding up currencies

scenario('wallet: a host with activities in two countries has two sets of figures, and is paid out one currency at a time', async (t) => {
  const { host, id: zurich } = await hostActivity(t, { ...ZURICH, priceCents: 2000 });
  const york = (await host.post('/activities', t.activity({ ...NEW_YORK, priceCents: 1000 }))).body.id;
  const guest = await t.person('Gus');
  const other = await t.person('Gil');
  for (const g of [guest, other]) assert.equal((await g.post(`/activities/${zurich}/join`, PAY)).status, 201);
  assert.equal((await guest.post(`/activities/${york}/join`, PAY)).status, 201);

  const figures = (wallet: any) => Object.fromEntries(wallet.balances.map((b: any) => [b.currency, [b.pendingCents, b.availableCents, b.paidOutCents, b.earnedCents]]));
  let wallet = await walletOf(host);
  assert.deepEqual(figures(wallet), { USD: [950, 0, 0, 950], CHF: [3800, 0, 0, 3800] });
  assert.deepEqual(wallet.balances.map((b: any) => b.currency), ['USD', 'CHF'], 'the currency of the latest entry first');
  assert.equal((await host.post('/wallet/payout')).status, 409, 'nothing is available before the activities are over');
  assert.equal((await host.post('/wallet/payout', { currency: 'CHF' })).status, 409);

  t.advance(12 * HOUR);
  wallet = await walletOf(host);
  assert.deepEqual(figures(wallet), { USD: [0, 950, 0, 950], CHF: [0, 3800, 0, 3800] });

  // Francs and dollars are not one amount: which one has to be said.
  const unclear = await host.post('/wallet/payout');
  assert.deepEqual([unclear.status, unclear.body.error.code], [409, 'choose_currency']);
  assert.match(unclear.body.error.message, /CHF 38/);
  assert.match(unclear.body.error.message, /\$9\.50/);
  assert.equal((await host.post('/wallet/payout', { currency: 'francs' })).status, 400);
  assert.deepEqual([(await host.post('/wallet/payout', { currency: 'JPY' })).status, (await host.post('/wallet/payout', { currency: 'JPY' })).body.error.code], [409, 'nothing_available']);

  const francs = await host.post('/wallet/payout', { currency: 'CHF' });
  assert.deepEqual([francs.status, francs.body.amountCents, francs.body.currency], [200, 3800, 'CHF']);
  assert.deepEqual(figures(francs.body.wallet), { CHF: [0, 0, 3800, 3800], USD: [0, 950, 0, 950] });
  assert.deepEqual(francs.body.wallet.entries[0], { ...francs.body.wallet.entries[0], kind: 'payout', amountCents: -3800, currency: 'CHF' });
  assert.equal((await host.post('/wallet/payout', { currency: 'CHF' })).status, 409, 'not twice');

  // With money in one currency left there is nothing to choose.
  const dollars = await host.post('/wallet/payout');
  assert.deepEqual([dollars.status, dollars.body.amountCents, dollars.body.currency], [200, 950, 'USD']);
  assert.deepEqual(figures(dollars.body.wallet), { USD: [0, 0, 950, 950], CHF: [0, 0, 3800, 3800] });
  assert.equal((await host.post('/wallet/payout')).status, 409);
});

scenario('wallet: a new host sees zeros in the currency they listed in, and a guest\'s payments open no balance', async (t) => {
  const nobody = await t.person('Nia');
  assert.deepEqual((await walletOf(nobody)).balances, [{ currency: 'USD', availableCents: 0, pendingCents: 0, paidOutCents: 0, earnedCents: 0 }]);

  const { host, id } = await hostActivity(t, { ...TOKYO, priceCents: 1850 });
  assert.deepEqual((await walletOf(host)).balances, [{ currency: 'JPY', availableCents: 0, pendingCents: 0, paidOutCents: 0, earnedCents: 0 }]);

  const guest = await t.person('Gus');
  assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 201);
  const wallet = await walletOf(guest);
  assert.deepEqual(wallet.balances, [{ currency: 'USD', availableCents: 0, pendingCents: 0, paidOutCents: 0, earnedCents: 0 }], 'what a guest paid is not a balance');
  assert.deepEqual(wallet.entries.map((e: any) => [e.kind, e.amountCents, e.currency]), [['ticket', -1850, 'JPY']]);
});

scenario('revenue page: listing fees, commission, sales and payouts are counted for each currency by itself', async (t) => {
  const boss = t.anonymous();
  assert.equal((await boss.post('/auth/register', { email: 'boss@example.com', password: 'correct horse', displayName: 'Boss', ageConfirmed: true, adminSetupCode: 'first-run' })).status, 201);
  const { host, id: zurich } = await hostActivity(t, { ...ZURICH, priceCents: 2000, featured: true });
  const tokyo = (await host.post('/activities', t.activity({ ...TOKYO, priceCents: 1850 }))).body.id;
  const free = (await host.post('/activities', t.activity({ ...KUWAIT, priceCents: 0 }))).body.id;
  const guest = await t.person('Gus');
  for (const id of [zurich, tokyo, free]) assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 201);
  assert.equal((await (await t.person('Gil')).post(`/activities/${tokyo}/join`, PAY)).status, 201);

  const stats = async () => (await boss.get('/admin/stats')).body.stats;
  const byCurrency = (s: any) => Object.fromEntries(s.money.map((m: any) => [m.currency, [m.listingFeesCents, m.commissionCents, m.ticketVolumeCents, m.payoutsCents]]));
  let s = await stats();
  assert.deepEqual(byCurrency(s), { CHF: [200, 100, 2000, 0], JPY: [150, 186, 3700, 0], KWD: [300, 0, 0, 0] });
  assert.equal(s.ticketsSold, 4, 'tickets are counted, free ones too');
  assert.ok(s.recent.every((e: any) => ['CHF', 'JPY', 'KWD'].includes(e.currency)));
  assert.deepEqual(s.recent.filter((e: any) => e.kind === 'commission').map((e: any) => [e.amountCents, e.currency]), [[93, 'JPY'], [93, 'JPY'], [100, 'CHF']]);

  t.advance(12 * HOUR);
  assert.equal((await host.post('/wallet/payout', { currency: 'JPY' })).status, 200);
  s = await stats();
  assert.deepEqual(byCurrency(s), { CHF: [200, 100, 2000, 0], JPY: [150, 186, 3700, 3514], KWD: [300, 0, 0, 0] });
}, { adminEmails: ['boss@example.com'], adminSetupCode: 'first-run' });

scenario('revenue page: with nothing booked yet there is one set of zeros in the server\'s currency', async (t) => {
  assert.deepEqual(getAdminStats(t.ctx).money, [{ currency: 'USD', listingFeesCents: 0, commissionCents: 0, ticketVolumeCents: 0, payoutsCents: 0 }]);
});

// ----------------------------------------------------------- the price filter

scenario('filter: "up to" an amount compares every activity in its own currency through the table', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const make = async (title: string, place: object, priceCents: number) => {
    const res = await host.post('/activities', t.activity({ ...place, title, priceCents }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
  };
  await make('NY 20', NEW_YORK, 2000);
  await make('NY 21', NEW_YORK, 2100);
  await make('ZH 20', ZURICH, 2000);
  await make('ZH 20.50', ZURICH, 2050);
  await make('TK 3000', TOKYO, 3000);
  await make('TK 3100', TOKYO, 3100);
  await make('KW 6', KUWAIT, 6000);
  await make('KW 6.5', KUWAIT, 6500);
  await make('TK free', TOKYO, 0);

  const upTo = async (query: string) => (await host.get(`/activities?${query}`)).body.activities.map((a: any) => a.title).sort();
  const twenty = ['KW 6', 'NY 20', 'TK 3000', 'TK free', 'ZH 20'];
  // Twenty francs are 3,000 yen, 20 dollars and 6 dinars by the table: the same activities whichever way it is asked.
  assert.deepEqual(await upTo('maxPrice=2000&currency=CHF'), twenty);
  assert.deepEqual(await upTo('maxPrice=2000&currency=USD'), twenty);
  assert.deepEqual(await upTo('maxPrice=3000&currency=JPY'), twenty);
  assert.deepEqual(await upTo('maxPrice=6000&currency=KWD'), twenty);
  assert.deepEqual(await upTo('maxPrice=2000'), twenty, 'without a currency, the one the server is set to');
  // Twenty million rials are twenty dollars too. One hundredth of a rial less is less than twenty of anything.
  assert.deepEqual(await upTo('maxPrice=2000000000&currency=IRR'), twenty);
  assert.deepEqual(await upTo('maxPrice=1999999999&currency=IRR'), ['TK free']);
  assert.deepEqual(await upTo('maxPrice=3099&currency=JPY'), ['KW 6', 'NY 20', 'TK 3000', 'TK free', 'ZH 20', 'ZH 20.50']);
  assert.deepEqual(await upTo('maxPrice=3100&currency=JPY'), ['KW 6', 'NY 20', 'TK 3000', 'TK 3100', 'TK free', 'ZH 20', 'ZH 20.50']);
  assert.deepEqual(await upTo('maxPrice=100&currency=USD'), ['TK free']);
  assert.deepEqual(await upTo('free=1'), ['TK free']);
  assert.deepEqual(await upTo('free=1&maxPrice=5000&currency=JPY'), ['TK free']);
  assert.equal((await upTo('maxPrice=2000&currency=nonsense')).length, 5, 'a currency that is none is passed over');
});

// ------------------------------------------------------------------ the demo

test('demo: the sample activities of each city are priced in its own money, in friendly amounts', async () => {
  const t = await startTestApp();
  try {
    await ensureDemoData(t.ctx, { allCities: true });
    const rows = t.ctx.db.all<{ title: string; lat: number; lng: number; price_cents: number; currency: string }>('SELECT title, lat, lng, price_cents, currency FROM activities');
    const cities = Object.fromEntries(t.ctx.config.demoCities.map((c) => [c.id, c]));
    const pricesIn = (id: string) => {
      const here = rows.filter((r) => Math.abs(r.lat - cities[id].lat) < 0.2 && Math.abs(r.lng - cities[id].lng) < 0.3);
      assert.equal(new Set(here.map((r) => r.currency)).size, 1, `${id} has one currency`);
      return { currency: here[0].currency, prices: Object.fromEntries(here.map((r) => [r.title, r.price_cents])) };
    };
    const [york, zurich, berlin, london] = ['new-york', 'zurich', 'berlin', 'london'].map(pricesIn);
    assert.deepEqual([york.currency, zurich.currency, berlin.currency, london.currency], ['USD', 'CHF', 'EUR', 'GBP']);
    // A franc, a euro and a pound buy what a dollar buys: the same friendly numbers in all four.
    assert.deepEqual(zurich.prices, york.prices);
    assert.deepEqual(berlin.prices, york.prices);
    assert.deepEqual(london.prices, york.prices);
    assert.ok(Object.values(york.prices).every((p) => p % 100 === 0), 'whole dollars');

    // Dropped somewhere else, the same samples cost what they come to there.
    const me = t.anonymous();
    assert.equal((await me.post('/demo/login-as', { persona: 'you' })).status, 200);
    assert.equal((await me.post('/demo/populate', { ...TOKYO, tzOffsetMinutes: -540 })).status, 201);
    const tokyo = t.ctx.db.all<{ title: string; price_cents: number; currency: string }>('SELECT title, price_cents, currency FROM activities WHERE lat BETWEEN 35 AND 36.4 AND lng BETWEEN 139 AND 140.5');
    assert.equal(tokyo.length, Object.keys(york.prices).length);
    assert.ok(tokyo.every((r) => r.currency === 'JPY'));
    for (const r of tokyo) {
      const dollars = york.prices[r.title];
      assert.ok(dollars === 0 ? r.price_cents === 0 : Math.abs(r.price_cents - dollars * 1.5) <= dollars * 0.08 && r.price_cents % 50 === 0, `${r.title}: ${dollars} US cents came to ${r.price_cents} yen`);
    }
    assert.ok(tokyo.some((r) => r.price_cents === 1800), 'the party that costs 12 dollars in New York costs 1,800 yen');
  } finally {
    t.close();
  }
});

scenario('demo: at home in Zürich the host persona lists, sells and earns in francs', async (t) => {
  await ensureDemoData(t.ctx);
  const maya = t.anonymous();
  assert.equal((await maya.post('/demo/login-as', { persona: 'host' })).status, 200);
  const hosting = (await maya.get('/hosting')).body.activities;
  assert.equal(hosting.length, 3);
  assert.ok(hosting.every((a: any) => a.currency === 'CHF' && a.sold > 0));
  const wallet = inOneCurrency(await walletOf(maya), 'CHF');
  assert.equal(wallet.pendingCents, hosting.reduce((n: number, a: any) => n + a.netCents, 0));
  assert.ok(wallet.entries.length > 0 && wallet.entries.every((e: any) => e.currency === 'CHF'));

  // The platform's page shows francs only: nothing in the demo was sold in dollars.
  const stats = revenueIn(getAdminStats(t.ctx), 'CHF');
  assert.equal(stats.listingFeesCents, hosting.reduce((n: number, a: any) => n + (a.featured ? 200 : 100), 0));
  assert.ok(stats.commissionCents > 0 && stats.ticketVolumeCents > 0);
  assert.ok([...t.payments.charges.values()].every((c) => c.currency === 'CHF'));
}, { mapCenter: { lat: 47.385, lng: 8.522, zoom: 14 } });

// ------------------------------------------------- a database from before

test('database: rows from before currencies were kept are in the currency the server is set to', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ots-'));
  const path = join(dir, 'old.db');
  try {
    // A database as the release before this one left it: every migration but the last.
    const old = new DatabaseSync(path);
    old.exec(BASE_SCHEMA);
    for (const migration of MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => /ADD COLUMN currency/.test(m)))) old.exec(migration);
    old.exec(`PRAGMA user_version = ${1 + MIGRATIONS.findIndex((m) => /ADD COLUMN currency/.test(m))}`);
    old.exec(`INSERT INTO users (email, password_hash, display_name, avatar_color, created_at) VALUES ('host@example.com', 'x', 'Host', '#000', '2026-01-01T00:00:00.000Z'), ('guest@example.com', 'x', 'Guest', '#000', '2026-01-01T00:00:00.000Z')`);
    old.exec(
      `INSERT INTO activities (host_id, title, category, vibe, lat, lng, public_lat, public_lng, address, starts_at, ends_at, capacity, price_cents, created_at)
       VALUES (1, 'Old party', 'party', 'lively', 47.385, 8.522, 47.385, 8.522, 'Somewhere in Zürich', '2026-05-30T18:00:00.000Z', '2026-05-30T21:00:00.000Z', 5, 2000, '2026-01-01T00:00:00.000Z'),
              (1, 'Next party', 'party', 'lively', 47.385, 8.522, 47.385, 8.522, 'Somewhere in Zürich', '2026-06-02T18:00:00.000Z', '2026-06-02T21:00:00.000Z', 5, 2000, '2026-01-01T00:00:00.000Z')`,
    );
    old.exec(`INSERT INTO payments (user_id, purpose, amount_cents, status, provider, provider_ref, activity_id, created_at) VALUES (2, 'ticket', 2000, 'captured', 'demo', 'demo_old', 1, '2026-05-01T00:00:00.000Z')`);
    old.exec(`INSERT INTO tickets (activity_id, user_id, payment_id, code, price_cents, fee_cents, status, created_at) VALUES (1, 2, 1, 'OLDCODE1', 2000, 100, 'active', '2026-05-01T00:00:00.000Z')`);
    old.exec(
      `INSERT INTO ledger (user_id, kind, amount_cents, affects_balance, activity_id, ticket_id, memo, created_at)
       VALUES (1, 'earning', 1900, 1, 1, 1, 'Ticket sold', '2026-05-01T00:00:00.000Z'), (NULL, 'commission', 100, 0, 1, 1, 'Commission', '2026-05-01T00:00:00.000Z'), (2, 'ticket', -2000, 0, 1, 1, 'Ticket', '2026-05-01T00:00:00.000Z')`,
    );
    old.close();

    const db = new Db(path);
    const stored = db.get<{ a: string | null; t: string | null; p: string | null; l: string | null }>(
      'SELECT (SELECT currency FROM activities LIMIT 1) AS a, (SELECT currency FROM tickets) AS t, (SELECT currency FROM payments) AS p, (SELECT currency FROM ledger LIMIT 1) AS l',
    )!;
    assert.deepEqual({ ...stored }, { a: null, t: null, p: null, l: null }, 'nothing is made up about what the old rows were in');

    // The server this database belongs to was set to francs. So are its rows, though nothing in them says so.
    const config: Config = { ...loadConfig({}), currency: 'CHF', rateLimit: false };
    const payments = new DemoPaymentProvider();
    const ctx: Ctx = { db, config, now: () => new Date('2026-06-01T12:00:00.000Z'), payments, identity: new DemoIdentityProvider() };
    const host = loadUser(ctx, 1);
    assert.deepEqual(getWallet(ctx, host).balances, [{ currency: 'CHF', availableCents: 1900, pendingCents: 0, paidOutCents: 0, earnedCents: 1900 }]);
    assert.deepEqual(getWallet(ctx, host).entries.map((e) => [e.kind, e.amountCents, e.currency]), [['earning', 1900, 'CHF']]);
    assert.deepEqual(getAdminStats(ctx).money, [{ currency: 'CHF', listingFeesCents: 0, commissionCents: 100, ticketVolumeCents: 2000, payoutsCents: 0 }]);

    // Read with the same settings by a server that is set to dollars, the same rows are dollars: the setting decides.
    assert.deepEqual(getWallet({ ...ctx, config: { ...config, currency: 'USD' } }, host).balances.map((b) => b.currency), ['USD']);
    db.close();
    new Db(path).close(); // opening it again changes nothing
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

scenario('database: an activity from before keeps selling in the server\'s currency, wherever its pin is', async (t) => {
  // As an old row is: a pin in Zürich, and no currency written down.
  const { host, id } = await hostActivity(t, { ...ZURICH, priceCents: 2000 });
  t.ctx.db.run('UPDATE activities SET currency = NULL WHERE id = ?', id);
  assert.equal((await activityOf(host, id)).currency, 'USD');

  const guest = await t.person('Gus');
  const join = await guest.post(`/activities/${id}/join`, { ...PAY, expected: { priceCents: 2000, currency: 'USD' } });
  assert.equal(join.status, 201, JSON.stringify(join.body));
  assert.equal(join.body.activity.viewer.ticket.currency, 'USD');
  assert.deepEqual(charges(t).slice(1), [[2000, 'USD', 'captured']]);
  assert.equal(t.ctx.db.get<{ currency: string }>('SELECT currency FROM tickets')!.currency, 'USD', 'what is sold from now on says what it was sold in');

  // An edit that leaves the pin where it is leaves the currency as well.
  assert.equal((await host.patch(`/activities/${id}`, { title: 'Renamed' })).status, 200);
  assert.equal((await activityOf(host, id)).currency, 'USD');
});
