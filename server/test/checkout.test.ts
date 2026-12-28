import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock, test } from 'node:test';
import { getActivityView, PENDING_TTL_MS } from '../activities';
import { issueTicket, refundTicket, type TicketRow } from '../booking';
import { BASE_SCHEMA, Db } from '../db';
import { retryOwedRefunds } from '../hosting';
import { DemoPaymentProvider, type PaymentProvider } from '../payments';
import { HOUR, MINUTE, hostActivity, inOneCurrency, startTestApp, type Client, type TestApp } from './helpers';

const PAY = { paymentMethod: 'demo_card_ok' };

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

async function formGroup(t: TestApp, id: number, names: string[], opts: { verified?: boolean } = {}) {
  const members = [];
  for (const n of names) members.push(await t.person(n, opts));
  const [leader, ...friends] = members;
  const code: string = (await leader.post(`/activities/${id}/groups`)).body.code;
  for (const f of friends) assert.equal((await f.post(`/groups/${code}/join`)).status, 200);
  return { leader, friends, members, code };
}

const ticketOf = async (c: Client) => (await c.get('/tickets')).body.tickets[0];
const spotsLeft = async (t: TestApp, id: number) => (await t.anonymous().get(`/activities/${id}`)).body.activity.spotsLeft;

/** Keep the server's error log out of the test output, and let the test see what was written to it. */
async function quietly<T>(fn: (errors: () => number) => Promise<T>): Promise<T> {
  const spy = mock.method(console, 'error', () => {});
  try {
    return await fn(() => spy.mock.callCount());
  } finally {
    spy.mock.restore();
  }
}

/** The demo provider with some of its answers replaced, to stand in for a processor that is slow or failing. */
function providerWith(inner: PaymentProvider, over: Partial<PaymentProvider>): PaymentProvider {
  return {
    name: inner.name,
    methods: () => inner.methods(),
    authorize: (req) => inner.authorize(req),
    capture: (ref) => inner.capture(ref),
    void: (ref) => inner.void(ref),
    refund: (ref, amountCents) => inner.refund(ref, amountCents),
    ...over,
  };
}

/**
 * Make the next charge, the next refund or the next release of a held share wait, the way a real
 * processor takes its time. `reached` resolves once the server is waiting for it and `carryOn` lets it
 * finish, or fail with `thenFails`. Every other payment goes straight through.
 */
function pauseNext(t: TestApp, step: 'authorize' | 'refund' | 'void', opts: { thenFails?: boolean } = {}) {
  let arrive!: () => void;
  let carryOn!: () => void;
  const reached = new Promise<void>((resolve, reject) => {
    // A test that waits for a payment the server never asks for should fail, not hang.
    const tooLong = setTimeout(() => reject(new Error(`The server never got to the ${step} this test is waiting for.`)), 10_000);
    arrive = () => (clearTimeout(tooLong), resolve());
  });
  const gate = new Promise<void>((resolve) => (carryOn = resolve));
  const wait = async () => {
    t.ctx.payments = t.payments;
    arrive();
    await gate;
    if (opts.thenFails) throw new Error('The processor is not answering.');
  };
  const waiting: Record<typeof step, Partial<PaymentProvider>> = {
    authorize: { authorize: async (req) => (await wait(), t.payments.authorize(req)) },
    refund: { refund: async (ref, amountCents) => (await wait(), t.payments.refund(ref, amountCents)) },
    void: { void: async (ref) => (await wait(), t.payments.void(ref)) },
  };
  t.ctx.payments = providerWith(t.payments, waiting[step]);
  return { reached, carryOn };
}

/** The processor is out of reach for the next `times` refunds. */
function failRefunds(t: TestApp, times: number): void {
  t.ctx.payments = providerWith(t.payments, {
    refund: async (ref, amountCents) => {
      if (times-- > 0) throw new Error('The processor is not answering.');
      return t.payments.refund(ref, amountCents);
    },
  });
}

const walletOf = async (c: Client) => inOneCurrency((await c.get('/wallet')).body.wallet);
const refundedCents = (t: TestApp) => [...t.payments.charges.values()].reduce((sum, c) => sum + c.refundedCents, 0);

// ------------------------------------------------------------ demo payments

scenario('demo payments: a share held before a restart is still taken, without an alarm in the log', async (t) => {
  const { id } = await hostActivity(t, { capacity: 2, priceCents: 1000 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  await leader.post(`/groups/${code}/lock`, { payMode: 'split' });
  assert.equal((await leader.post(`/groups/${code}/pay`, PAY)).body.group.status, 'holding');

  // A restart, or a reload of the browser demo, leaves the provider with no memory of the hold.
  t.ctx.payments = new DemoPaymentProvider();
  await quietly(async (errors) => {
    assert.equal((await friends[0].post(`/groups/${code}/pay`, PAY)).body.group.status, 'confirmed');
    assert.equal(errors(), 0, 'nothing is reported as a failed payment');
  });

  const ticket = await ticketOf(leader);
  assert.equal((await leader.post(`/tickets/${ticket.id}/cancel`)).status, 200, 'the forgotten share can still be refunded');
});

// ------------------------------------------------------------------ groups

scenario('groups: what holds a member up is only told to people in the group', async (t) => {
  const { id } = await hostActivity(t, { security: 'verified', minAge: 18 });
  const lia = await t.person('Lia', { verified: true });
  const kit = await t.person('Kit');
  await kit.post('/me/verify-id', { legalName: 'Kit Young', birthDate: '2009-01-01' }); // 17
  const max = await t.person('Max');
  const code = (await lia.post(`/activities/${id}/groups`)).body.code;
  await kit.post(`/groups/${code}/join`);
  await max.post(`/groups/${code}/join`);

  // Someone who only has the invite link.
  const outsider = (await (await t.person('Olo', { verified: true })).get(`/groups/${code}`)).body.group;
  assert.equal(outsider.viewer.isMember, false);
  assert.deepEqual(outsider.members.map((m: any) => m.user.displayName), ['Lia', 'Kit', 'Max'], 'the invite still shows who is in');
  assert.deepEqual(outsider.members.map((m: any) => m.issues), [[], [], []]);
  assert.deepEqual(outsider.blockers, []);

  for (const member of [lia, kit, max]) {
    const view = (await member.get(`/groups/${code}`)).body.group;
    assert.deepEqual(view.members.map((m: any) => m.issues), [[], ['Under 18'], ['Needs to verify ID']]);
    assert.deepEqual(view.blockers, ['Kit: under 18.', 'Max: needs to verify ID.']);
  }
});

// ----------------------------------------------------------------- refunds

scenario('refunds: a ticket that was checked in at the door cannot be handed back', async (t) => {
  const { host, id } = await hostActivity(t);
  const guest = await t.person('Gus');
  await guest.post(`/activities/${id}/join`, PAY);
  const ticket = await ticketOf(guest);
  assert.equal(ticket.refundable, true);

  await host.post(`/activities/${id}/attendees/${ticket.id}/checkin`, { checkedIn: true });
  assert.equal((await ticketOf(guest)).refundable, false);
  const refused = await guest.post(`/tickets/${ticket.id}/cancel`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'checked_in');
  assert.equal((await host.get(`/activities/${id}/attendees`)).body.attendees.length, 1, 'still on the door list');

  // A tick made by mistake can be undone, and then the ticket is an ordinary one again.
  await host.post(`/activities/${id}/attendees/${ticket.id}/checkin`, { checkedIn: false });
  assert.equal((await guest.post(`/tickets/${ticket.id}/cancel`)).status, 200);
});

scenario('refunds: when the host cancels, a guest who was already checked in is refunded too', async (t) => {
  const { host, id } = await hostActivity(t);
  const guest = await t.person('Gus');
  await guest.post(`/activities/${id}/join`, PAY);
  const ticket = await ticketOf(guest);
  await host.post(`/activities/${id}/attendees/${ticket.id}/checkin`, { checkedIn: true });

  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  assert.equal((await ticketOf(guest)).status, 'cancelled');
  assert.equal([...t.payments.charges.values()].find((c) => c.amountCents === 1000)?.refundedCents, 1000);
});

// ---------------------------------------------------------------- checkout

const TERMS_CHANGED = 'The host changed the price or the guest rules. Have another look before you pay.';

/** What a page sends along with a payment: the price for one person and the guest rules it showed. */
const termsOf = (a: any) => ({ priceCents: a.priceCents, security: a.security, minAge: a.minAge });

scenario('checkout: a guest is not charged a price, or held to guest rules, that changed after they looked', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 100 });
  const guest = await t.person('Gus', { verified: true });
  const shown = termsOf((await guest.get(`/activities/${id}`)).body.activity);
  assert.deepEqual(shown, { priceCents: 100, security: 'open', minAge: null });
  const chargesBefore = t.payments.charges.size;

  const refusedAfter = async (edit: Record<string, unknown>, expected: Record<string, unknown>, what: string) => {
    assert.equal((await host.patch(`/activities/${id}`, edit)).status, 200);
    const res = await guest.post(`/activities/${id}/join`, { ...PAY, expected });
    assert.equal(res.status, 409, what);
    assert.equal(res.body.error.code, 'terms_changed', what);
    assert.equal(res.body.error.message, TERMS_CHANGED);
  };
  await refusedAfter({ priceCents: 50000 }, shown, 'the price went up');
  await refusedAfter({ priceCents: 50000 }, { priceCents: 100 }, 'the price alone is enough to notice');
  await refusedAfter({ priceCents: 100, security: 'verified' }, shown, 'the activity became ID-only');
  // Someone without a verified ID is told about the change too, not just turned away at a door they never saw.
  const unverified = await (await t.person('Uma')).post(`/activities/${id}/join`, { ...PAY, expected: shown });
  assert.equal(unverified.body.error.code, 'terms_changed');
  await refusedAfter({ minAge: 21 }, { ...shown, security: 'verified' }, 'an age limit was added');
  assert.equal((await guest.get('/tickets')).body.tickets.length, 0);
  assert.equal(t.payments.charges.size, chargesBefore, 'no card was touched');

  assert.equal((await guest.post(`/activities/${id}/join`, { ...PAY, expected: { priceCents: -5 } })).status, 400);

  // With what the page shows now, the payment goes through.
  const now = termsOf((await guest.get(`/activities/${id}`)).body.activity);
  assert.deepEqual(now, { priceCents: 100, security: 'verified', minAge: 21 });
  assert.equal((await guest.post(`/activities/${id}/join`, { ...PAY, expected: now })).status, 201);
  assert.equal((await ticketOf(guest)).priceCents, 100);
});

scenario('checkout: a group is not locked in on terms that changed since the lobby showed them', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 100 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  const lobby = (await leader.get(`/groups/${code}`)).body.group;
  const shown = { ...termsOf(lobby.activity), priceCents: lobby.shareCents };
  const chargesBefore = t.payments.charges.size;

  // A group that is still gathering does not lock the price, so the host can change it.
  assert.equal((await host.patch(`/activities/${id}`, { priceCents: 50000 })).status, 200);
  for (const payMode of ['leader', 'split']) {
    const res = await leader.post(`/groups/${code}/lock`, { payMode, ...PAY, expected: shown });
    assert.equal(res.status, 409, payMode);
    assert.equal(res.body.error.code, 'terms_changed', payMode);
    assert.equal(res.body.error.message, TERMS_CHANGED);
  }
  assert.equal((await leader.get(`/groups/${code}`)).body.group.status, 'open', 'no spots were held');
  assert.equal(t.payments.charges.size, chargesBefore, 'no card was touched');

  // The leader looks again and agrees to the new price; a friend whose screen still shows the old share does not pay it.
  const locked = await leader.post(`/groups/${code}/lock`, { payMode: 'split', expected: { ...shown, priceCents: 50000 } });
  assert.equal(locked.body.group.status, 'holding');
  const stale = await friends[0].post(`/groups/${code}/pay`, { ...PAY, expected: shown });
  assert.equal(stale.body.error?.code, 'terms_changed');
  assert.equal(t.payments.charges.size, chargesBefore);

  const current = { ...shown, priceCents: locked.body.group.shareCents };
  assert.equal((await friends[0].post(`/groups/${code}/pay`, { ...PAY, expected: current })).body.group.status, 'holding');
  assert.equal((await leader.post(`/groups/${code}/pay`, { ...PAY, expected: current })).body.group.status, 'confirmed');
  assert.equal((await ticketOf(leader)).priceCents, 50000);
});

// --------------------------------------------------------- holding spots

scenario('groups: spots cannot be held again and again without anyone paying', async (t) => {
  const { host, id } = await hostActivity(t, { capacity: 6 });
  const { leader: lia, friends: [max, noa], code } = await formGroup(t, id, ['Lia', 'Max', 'Noa']);
  const guest = await t.person('Gus');
  const hold = (c: Client, group: string) => c.post(`/groups/${group}/lock`, { payMode: 'split' });

  // The first hold is given back by the leader, the second is left to run out. Nobody pays.
  assert.equal((await hold(lia, code)).body.group.status, 'holding');
  assert.equal(await spotsLeft(t, id), 3);
  await lia.post(`/groups/${code}/release`);
  assert.equal((await hold(lia, code)).body.group.status, 'holding');
  t.advance(11 * MINUTE);

  const third = await hold(lia, code);
  assert.equal(third.status, 409);
  assert.equal(third.body.error.code, 'hold_limit');
  assert.equal(await spotsLeft(t, id), 6, 'nothing is held');

  // It counts per person. Noa stepping out and starting over with someone new does not wipe it...
  await noa.post(`/groups/${code}/leave`);
  const pia = await t.person('Pia');
  const fresh: string = (await noa.post(`/activities/${id}/groups`)).body.code;
  await pia.post(`/groups/${fresh}/join`);
  assert.equal((await hold(noa, fresh)).body.error.code, 'hold_limit');
  // ...and neither does a new group of the same people with someone else leading.
  await lia.post(`/groups/${code}/leave`);
  const again: string = (await max.post(`/activities/${id}/groups`)).body.code;
  await lia.post(`/groups/${again}/join`);
  assert.equal((await hold(max, again)).body.error.code, 'hold_limit');

  // Everyone else can book, each of them can still join alone, and one of them can pay for the group.
  assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 201);
  await noa.post(`/groups/${fresh}/leave`);
  assert.equal((await noa.post(`/activities/${id}/join`, PAY)).status, 201);
  assert.equal((await max.post(`/groups/${again}/lock`, { payMode: 'leader', ...PAY })).body.group.status, 'confirmed');
  assert.equal(await spotsLeft(t, id), 2);

  // Pia was only ever in a group that got no hold, so nothing counts against her.
  const { leader: quin, code: clean } = await formGroup(t, id, ['Quin']);
  await pia.post(`/groups/${clean}/join`);
  assert.equal((await hold(quin, clean)).body.group.status, 'holding');

  // And the count is kept per activity: the same friends can hold spots somewhere else.
  const other = (await host.post('/activities', t.activity({ title: 'Another party' }))).body.id;
  const elsewhere: string = (await lia.post(`/activities/${other}/groups`)).body.code;
  await max.post(`/groups/${elsewhere}/join`);
  assert.equal((await hold(lia, elsewhere)).body.group.status, 'holding');
});

scenario('groups: a hold that ends with everyone paid, or a declined card for the leader, does not count against the group', async (t) => {
  const { id } = await hostActivity(t, { capacity: 6 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.equal((await leader.post(`/groups/${code}/lock`, { payMode: 'leader', paymentMethod: 'demo_card_declined' })).status, 402);
  }
  assert.equal((await leader.post(`/groups/${code}/lock`, { payMode: 'split' })).body.group.status, 'holding');
  await leader.post(`/groups/${code}/pay`, PAY);
  assert.equal((await friends[0].post(`/groups/${code}/pay`, PAY)).body.group.status, 'confirmed');
  assert.equal(t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM unpaid_holds')!.n, 0);
});

// -------------------------------------------------------------- age limits

scenario('age limits: the age is counted on the calendar day of the activity where it takes place', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const born = async (name: string, birthDate: string) => {
    const c = await t.person(name);
    assert.equal((await c.post('/me/verify-id', { legalName: `${name} Example`, birthDate })).status, 200);
    return c;
  };
  const evening = { security: 'verified', startsAt: '2026-06-11T01:00:00.000Z', endsAt: '2026-06-11T04:00:00.000Z' };
  const night = { security: 'verified', startsAt: '2026-06-10T22:30:00.000Z', endsAt: '2026-06-11T01:00:00.000Z' };
  const make = async (over: Record<string, unknown>) => {
    const res = await host.post('/activities', t.activity(over));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as number;
  };
  const tryToJoin = async (c: Client, id: number) => {
    const res = await c.post(`/activities/${id}/join`, PAY);
    return res.status === 201 ? 'in' : res.body.error.code;
  };

  // New York, Wednesday 10 June, 9 pm: for the clock in London it is already the 11th.
  const newYork = await make({ ...evening, minAge: 21, utcOffsetMinutes: -240 });
  assert.equal(await tryToJoin(await born('Dee', '2005-06-11'), newYork), 'too_young', 'still 20 that evening');
  assert.equal(await tryToJoin(await born('Eve', '2005-06-10'), newYork), 'in', 'turning 21 on the day counts');

  // Zürich, half past midnight on 11 June: for the clock in London it is still the 10th.
  const zurich = await make({ ...night, minAge: 18, utcOffsetMinutes: 120 });
  assert.equal(await tryToJoin(await born('Finn', '2008-06-11'), zurich), 'in', '18 since midnight');
  assert.equal(await tryToJoin(await born('Gil', '2008-06-12'), zurich), 'too_young');

  // The lobby of a group uses the same day.
  const code = (await (await born('Hal', '2000-01-01')).post(`/activities/${newYork}/groups`)).body.code;
  const ida = await born('Ida', '2005-06-11');
  const lobby = (await ida.post(`/groups/${code}/join`)).body.group;
  assert.deepEqual(lobby.members.map((m: any) => m.issues), [[], ['Under 21']]);

  // Without a time zone the day is the UTC one, as for activities listed before time zones were kept.
  const plain = await make({ ...evening, minAge: 21 });
  assert.equal(await tryToJoin(await born('Jo', '2005-06-11'), plain), 'in');

  assert.equal((await host.post('/activities', t.activity({ utcOffsetMinutes: 900 }))).status, 400);
  assert.equal((await host.post('/activities', t.activity({ utcOffsetMinutes: 90.5 }))).status, 400);
});

test('database: an activity listed before time zones were kept counts ages on the UTC day, as it always did', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ots-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    old.exec(BASE_SCHEMA);
    old.exec(`INSERT INTO users (email, password_hash, display_name, avatar_color, created_at) VALUES ('old@example.com', 'x', 'Old', '#000', '2026-01-01T00:00:00.000Z')`);
    old.exec(
      `INSERT INTO activities (host_id, title, category, vibe, lat, lng, public_lat, public_lng, address, starts_at, ends_at, capacity, price_cents, created_at)
       VALUES (1, 'Old party', 'party', 'lively', 0, 0, 0, 0, 'Somewhere', '2026-06-11T01:00:00.000Z', '2026-06-11T04:00:00.000Z', 5, 0, '2026-01-01T00:00:00.000Z')`,
    );
    old.close();

    const db = new Db(path);
    assert.equal(db.get<{ n: number }>('SELECT utc_offset_minutes AS n FROM activities')!.n, 0);
    assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM unpaid_holds')!.n, 0);
    db.close();
    new Db(path).close(); // opening it again changes nothing
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

scenario('age limits: the time zone follows the host until someone has a spot, then it stays', async (t) => {
  const { host, id } = await hostActivity(t, { utcOffsetMinutes: 120 });
  const offset = () => t.ctx.db.get<{ n: number }>('SELECT utc_offset_minutes AS n FROM activities WHERE id = ?', id)!.n;
  assert.equal(offset(), 120);
  assert.equal((await host.patch(`/activities/${id}`, { title: 'Renamed' })).status, 200);
  assert.equal(offset(), 120, 'an edit that does not mention it leaves it alone');
  assert.equal((await host.patch(`/activities/${id}`, { utcOffsetMinutes: -300 })).status, 200);
  assert.equal(offset(), -300);

  await (await t.person('Gus')).post(`/activities/${id}/join`, PAY);
  // The form sends the time zone of the host's browser with every edit; that must not get in the way of a new title.
  const edit = await host.patch(`/activities/${id}`, { title: 'Renamed again', utcOffsetMinutes: 60 });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.activity.title, 'Renamed again');
  assert.equal(offset(), -300, 'the day ages are counted on is part of what the guest agreed to');
});

// ------------------------------------------------------------------ wallet

scenario('wallet: the money of an activity that is being cancelled cannot be paid out while the refunds go out', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  for (const name of ['Ana', 'Ben', 'Cy']) await (await t.person(name)).post(`/activities/${id}/join`, PAY);
  assert.equal((await walletOf(host)).pendingCents, 5700);

  const refund = pauseNext(t, 'refund');
  const cancelling = host.post(`/activities/${id}/cancel`);
  await refund.reached;
  // The activity is off the map already, and none of the three refunds has been written down yet.
  const during = await walletOf(host);
  assert.deepEqual([during.availableCents, during.pendingCents], [0, 5700]);
  assert.equal((await host.post('/wallet/payout')).status, 409);
  refund.carryOn();
  assert.equal((await cancelling).status, 200);

  const after = await walletOf(host);
  assert.deepEqual([after.availableCents, after.pendingCents, after.paidOutCents, after.earnedCents], [0, 0, 0, 0]);
  assert.equal(refundedCents(t), 6000);
});

scenario('refunds: one that fails while the host cancels is owed, kept away from the host, and tried again', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  const ana = await t.person('Ana');
  const ben = await t.person('Ben');
  await ana.post(`/activities/${id}/join`, PAY);
  await ben.post(`/activities/${id}/join`, PAY);

  failRefunds(t, 1);
  await quietly(async () => {
    const cancelled = await host.post(`/activities/${id}/cancel`);
    assert.equal(cancelled.status, 502);
    assert.equal(cancelled.body.error.code, 'refund_failed');
  });
  assert.deepEqual([(await ticketOf(ana)).status, (await ticketOf(ben)).status], ['active', 'cancelled'], "Ana's refund is the one still owed");
  assert.equal(refundedCents(t), 2000);

  // Until Ana has her money back it is not the host's to take.
  const owing = await walletOf(host);
  assert.deepEqual([owing.availableCents, owing.pendingCents], [0, 1900]);
  assert.equal((await host.post('/wallet/payout')).status, 409);

  // The housekeeping round tries again, and this time the processor answers.
  await retryOwedRefunds(t.ctx);
  assert.equal((await ticketOf(ana)).status, 'cancelled');
  assert.equal(refundedCents(t), 4000);
  assert.equal((await walletOf(ana)).entries.find((e: any) => e.kind === 'refund').amountCents, 2000);
  const settled = await walletOf(host);
  assert.deepEqual([settled.availableCents, settled.pendingCents, settled.earnedCents], [0, 0, 0]);
  assert.equal(t.platform('commission') + t.platform('commission_reversal'), 0);

  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 4000, 'nothing is refunded twice');
});

scenario('refunds: the host can cancel again while refunds are still owed, and only then is told it is done', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  const ana = await t.person('Ana');
  await ana.post(`/activities/${id}/join`, PAY);

  failRefunds(t, 2);
  await quietly(async () => {
    assert.equal((await host.post(`/activities/${id}/cancel`)).status, 502);
    assert.equal((await host.post(`/activities/${id}/cancel`)).status, 502, 'still out of reach');
    await retryOwedRefunds(t.ctx);
  });
  // Tried three times by now; the third went through.
  assert.equal((await ticketOf(ana)).status, 'cancelled');
  assert.equal(refundedCents(t), 2000);

  const again = await host.post(`/activities/${id}/cancel`);
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'cancelled');
});

scenario('refunds: the host pressing cancel again sends out a refund that failed the first time', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  const ana = await t.person('Ana');
  await ana.post(`/activities/${id}/join`, PAY);
  const cancelledAt = () => t.ctx.db.get<{ at: string }>('SELECT cancelled_at AS at FROM activities WHERE id = ?', id)!.at;

  failRefunds(t, 1);
  await quietly(async () => {
    assert.equal((await host.post(`/activities/${id}/cancel`)).status, 502);
  });
  const first = cancelledAt();
  t.advance(5 * MINUTE);
  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  assert.equal((await ticketOf(ana)).status, 'cancelled');
  assert.equal(refundedCents(t), 2000);
  assert.equal(cancelledAt(), first, 'it was called off the first time');
});

scenario('refunds: a guest can ask for a refund that is still owed after the host cancelled', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  const ana = await t.person('Ana');
  await ana.post(`/activities/${id}/join`, PAY);
  const ticket = await ticketOf(ana);
  await host.post(`/activities/${id}/attendees/${ticket.id}/checkin`, { checkedIn: true });
  // An hour before the start, when a ticket can normally no longer be handed back.
  t.advance(5 * HOUR);

  failRefunds(t, 1);
  await quietly(async () => {
    assert.equal((await host.post(`/activities/${id}/cancel`)).status, 502);
  });
  assert.equal((await ticketOf(ana)).status, 'active');
  // Neither the cut-off nor the tick on the door list stands between Ana and the money she is owed.
  const asked = await ana.post(`/tickets/${ticket.id}/cancel`);
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  assert.equal((await ticketOf(ana)).status, 'cancelled');
  assert.equal(refundedCents(t), 2000);
});

scenario('demo: sample guests leave no money behind when the host cancels', async (t) => {
  const { host, id } = await hostActivity(t, { priceCents: 2000 });
  const commission = () => t.platform('commission') + t.platform('commission_reversal');
  assert.equal((await host.post(`/demo/activities/${id}/guests`)).body.added, 3);
  assert.equal((await walletOf(host)).pendingCents, 5700);
  assert.equal(commission(), 300);

  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  const wallet = await walletOf(host);
  assert.deepEqual([wallet.availableCents, wallet.pendingCents, wallet.earnedCents], [0, 0, 0]);
  assert.equal((await host.post('/wallet/payout')).status, 409);
  assert.equal(commission(), 0);
  // Nothing was paid for these tickets, so nothing is sent back either.
  assert.equal(refundedCents(t), 0);
  assert.equal(t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ledger WHERE kind = 'refund'`)!.n, 0);
});

scenario('demo: a sample ticket whose sale was never booked is cancelled without touching the books', async (t) => {
  const me = await t.person('Me', { verified: true });
  await me.post('/demo/populate', { lat: 52.52, lng: 13.4 });
  const ticket = t.ctx.db.get<TicketRow>(`SELECT * FROM tickets WHERE status = 'active' AND price_cents > 0 AND payment_id IS NULL LIMIT 1`)!;
  const ledgerRows = () => t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger')!.n;
  const before = ledgerRows();

  await refundTicket(t.ctx, ticket, getActivityView(t.ctx, ticket.activity_id));
  assert.equal(t.ctx.db.get<{ status: string }>('SELECT status FROM tickets WHERE id = ?', ticket.id)!.status, 'cancelled');
  assert.equal(ledgerRows(), before);
});

// ------------------------------------------------- payments that take long

/** What the housekeeping does with checkouts that have been waiting too long. */
const sweepCheckouts = (t: TestApp) =>
  t.ctx.db.run(`DELETE FROM tickets WHERE status = 'pending' AND created_at <= ?`, new Date(t.ctx.now().getTime() - PENDING_TTL_MS).toISOString());

const liveTickets = (t: TestApp, id: number) =>
  t.ctx.db
    .all<{ user_id: number; status: string }>(`SELECT user_id, status FROM tickets WHERE activity_id = ? AND status IN ('pending', 'active') ORDER BY id`, id)
    .map((row) => ({ ...row }));

/** The guest's card was charged and the whole amount sent back, and nothing about it is left on the books. */
async function assertChargedAndRefunded(t: TestApp, guest: Client, amountCents: number) {
  const charges = [...t.payments.charges.values()].filter((c) => c.amountCents === amountCents && c.refundedCents > 0);
  assert.deepEqual(charges.map((c) => [c.status, c.refundedCents]), [['captured', amountCents]]);
  assert.equal((await guest.get('/tickets')).body.tickets.length, 0);
  assert.deepEqual((await walletOf(guest)).entries, []);
}

async function assertSpotLost(res: { status: number; body: any }) {
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'spot_lost');
  assert.match(res.body.error.message, /You have not been charged/);
}

scenario('checkout: a guest who is paying while the host cancels gets the money straight back', async (t) => {
  const { host, id } = await hostActivity(t);
  const guest = await t.person('Gus');

  const charge = pauseNext(t, 'authorize');
  const joining = guest.post(`/activities/${id}/join`, PAY);
  await charge.reached;
  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  charge.carryOn();

  const res = await joining;
  await assertSpotLost(res);
  assert.match(res.body.error.message, /host cancelled this activity/, 'and the guest is told why');
  await assertChargedAndRefunded(t, guest, 1000);
  assert.deepEqual(liveTickets(t, id), []);
  const wallet = await walletOf(host);
  assert.deepEqual([wallet.availableCents, wallet.pendingCents], [0, 0]);
});

scenario('checkout: a guest whose ticket cannot be written down after the card was charged gets the money back', async (t) => {
  const { id } = await hostActivity(t);
  const guest = await t.person('Gus');

  // The card is charged, and then the database refuses to take the payment down.
  const run = t.ctx.db.run.bind(t.ctx.db);
  const refusing = mock.method(t.ctx.db, 'run', (sql: string, ...params: (string | number | null)[]) => {
    if (/INSERT INTO payments[^;]*'ticket', \?, 'captured'/.test(sql)) throw new Error('The disk is full.');
    return run(sql, ...params);
  });
  try {
    await quietly(async () => {
      assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 500);
    });
  } finally {
    refusing.mock.restore();
  }

  await assertChargedAndRefunded(t, guest, 1000);
  assert.deepEqual(liveTickets(t, id), [], 'and the spot is free again');
});

scenario('checkout: a payment that outlasts its held spot is refunded once the spot has been cleared away', async (t) => {
  const { id } = await hostActivity(t);
  const slow = await t.person('Sly');
  const next = await t.person('Ned');

  const first = pauseNext(t, 'authorize');
  const joining = slow.post(`/activities/${id}/join`, PAY);
  await first.reached;
  t.advance(3 * MINUTE);
  sweepCheckouts(t);
  // Someone else starts paying, and their checkout is given the number the cleared one had.
  const second = pauseNext(t, 'authorize');
  const alsoJoining = next.post(`/activities/${id}/join`, PAY);
  await second.reached;

  first.carryOn();
  await assertSpotLost(await joining);
  await assertChargedAndRefunded(t, slow, 1000);
  assert.deepEqual(liveTickets(t, id), [{ user_id: next.id, status: 'pending' }], "the other guest's checkout is left alone");

  second.carryOn();
  assert.equal((await alsoJoining).status, 201);
  assert.deepEqual(liveTickets(t, id), [{ user_id: next.id, status: 'active' }]);
  assert.equal((await ticketOf(next)).priceCents, 1000);
});

scenario('checkout: a slow payment does not overbook an activity whose last spot went to someone else', async (t) => {
  const { id } = await hostActivity(t, { capacity: 1 });
  const slow = await t.person('Sly');
  const quick = await t.person('Quin');

  const charge = pauseNext(t, 'authorize');
  const joining = slow.post(`/activities/${id}/join`, PAY);
  await charge.reached;
  assert.equal((await quick.post(`/activities/${id}/join`, PAY)).body.error.code, 'full', 'the spot is kept while the payment is young');
  t.advance(3 * MINUTE);
  assert.equal((await quick.post(`/activities/${id}/join`, PAY)).status, 201, 'after two minutes it is free again');
  charge.carryOn();

  await assertSpotLost(await joining);
  await assertChargedAndRefunded(t, slow, 1000);
  assert.deepEqual(liveTickets(t, id), [{ user_id: quick.id, status: 'active' }], 'one spot, one ticket');
});

scenario('checkout: two slow payments by the same guest for different activities are not mixed up', async (t) => {
  const { host, id: first } = await hostActivity(t, { priceCents: 1000 });
  const second: number = (await host.post('/activities', t.activity({ title: 'The other one', priceCents: 2500 }))).body.id;
  const guest = await t.person('Gus');

  const one = pauseNext(t, 'authorize');
  const joiningFirst = guest.post(`/activities/${first}/join`, PAY);
  await one.reached;
  t.advance(3 * MINUTE);
  sweepCheckouts(t);
  // The guest gives up waiting and books something else. That checkout is given the number the cleared one had.
  const two = pauseNext(t, 'authorize');
  const joiningSecond = guest.post(`/activities/${second}/join`, PAY);
  await two.reached;

  one.carryOn();
  await assertSpotLost(await joiningFirst);
  assert.deepEqual([...t.payments.charges.values()].filter((c) => c.amountCents === 1000).map((c) => c.refundedCents), [1000]);
  two.carryOn();
  assert.equal((await joiningSecond).status, 201);

  const tickets = (await guest.get('/tickets')).body.tickets;
  assert.deepEqual(tickets.map((x: any) => [x.activity.id, x.priceCents, x.status]), [[second, 2500, 'active']]);
  assert.deepEqual((await walletOf(guest)).entries.map((e: any) => [e.kind, e.amountCents, e.activityId]), [['ticket', -2500, second]]);
  assert.equal((await walletOf(host)).pendingCents, 2375, 'the host earned on the activity the ticket is for');
});

scenario('checkout: a slow solo payment does not get in the way of a group its guest has joined since', async (t) => {
  const { id } = await hostActivity(t, { capacity: 5 });
  const lia = await t.person('Lia');
  const max = await t.person('Max');

  const solo = pauseNext(t, 'authorize');
  const joining = max.post(`/activities/${id}/join`, PAY);
  await solo.reached;
  // After two minutes the spot is no longer kept for Max, so nothing stops him from partying up instead.
  t.advance(3 * MINUTE);
  const code: string = (await lia.post(`/activities/${id}/groups`)).body.code;
  assert.equal((await max.post(`/groups/${code}/join`)).status, 200);
  const total = pauseNext(t, 'authorize');
  const locking = lia.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await total.reached;

  // His own payment comes back first. There is room, but a spot that is no longer held is not his to take.
  solo.carryOn();
  await assertSpotLost(await joining);
  total.carryOn();
  const locked = await locking;
  assert.equal(locked.status, 200, JSON.stringify(locked.body));
  assert.equal(locked.body.group.status, 'confirmed');

  assert.deepEqual((await max.get('/tickets')).body.tickets.map((x: any) => x.groupCode), [code], 'one ticket, through the group');
  assert.deepEqual((await walletOf(max)).entries, [], 'and Lia paid for it');
  const charges = [...t.payments.charges.values()].map((c) => [c.amountCents, c.amountCents - c.refundedCents]);
  assert.deepEqual(charges, [[100, 100], [1000, 0], [2000, 2000]], 'listing fee kept, solo charge sent back, group total kept');
});

scenario('groups: the leader gets the money back when the tickets cannot be written after all', async (t) => {
  const { id } = await hostActivity(t, { capacity: 5 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);

  const charge = pauseNext(t, 'authorize');
  const locking = leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await charge.reached;
  // Something the lock could not foresee: a member is handed a ticket by other means while the card is charged.
  t.ctx.db.tx(() => issueTicket(t.ctx, getActivityView(t.ctx, id), friends[0].id, null, null));
  charge.carryOn();

  await quietly(async () => {
    assert.equal((await locking).status, 500);
  });
  const total = [...t.payments.charges.values()].find((c) => c.amountCents === 2000);
  assert.deepEqual([total?.status, total?.refundedCents], ['captured', 2000], 'no tickets, so no money');
  assert.equal((await leader.get('/tickets')).body.tickets.length, 0);
  const lobby = (await leader.get(`/groups/${code}`)).body.group;
  assert.equal(lobby.status, 'open');
  assert.deepEqual(lobby.blockers, ['Max: already has a ticket.'], 'and the lobby says what is in the way');
});

scenario('groups: a share is let go when the tickets cannot be written after all', async (t) => {
  const { id } = await hostActivity(t, { capacity: 5 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  await leader.post(`/groups/${code}/lock`, { payMode: 'split' });
  assert.equal((await leader.post(`/groups/${code}/pay`, PAY)).body.group.status, 'holding');

  const share = pauseNext(t, 'authorize');
  const paying = friends[0].post(`/groups/${code}/pay`, PAY);
  await share.reached;
  // Something the checkout could not foresee: the leader is handed a ticket by other means while Max's card is asked.
  t.ctx.db.tx(() => issueTicket(t.ctx, getActivityView(t.ctx, id), leader.id, null, null));
  share.carryOn();

  await quietly(async () => {
    assert.equal((await paying).status, 500);
  });
  const shares = () => [...t.payments.charges.values()].filter((c) => c.amountCents === 1000).map((c) => c.status);
  assert.deepEqual(shares(), ['authorized', 'voided'], "Max's share is let go at once; Lia's waits with the hold");
  assert.equal((await friends[0].get('/tickets')).body.tickets.length, 0);
  t.advance(11 * MINUTE);
  await leader.get(`/groups/${code}`);
  assert.deepEqual(shares(), ['voided', 'voided']);
});

scenario('checkout: a payment that finishes after the activity is over is refunded', async (t) => {
  const { id } = await hostActivity(t);
  const guest = await t.person('Gus');
  // Half a minute before the end. The payment takes a minute, so the spot is still held when it comes back.
  t.advance(9 * HOUR - MINUTE / 2);

  const charge = pauseNext(t, 'authorize');
  const joining = guest.post(`/activities/${id}/join`, PAY);
  await charge.reached;
  t.advance(MINUTE);
  charge.carryOn();

  const res = await joining;
  await assertSpotLost(res);
  assert.match(res.body.error.message, /ended while you were paying/);
  await assertChargedAndRefunded(t, guest, 1000);
  assert.deepEqual(liveTickets(t, id), []);
});

scenario('groups: a payment that finishes after the activity is over buys no tickets', async (t) => {
  const { host, id } = await hostActivity(t, { capacity: 6 });
  const together = await formGroup(t, id, ['Lia', 'Max']);
  const apart = await formGroup(t, id, ['Noa', 'Pia']);
  // Half a minute before the end, one group has its leader pay for both and the other pays share by share.
  t.advance(9 * HOUR - MINUTE / 2);
  await apart.leader.post(`/groups/${apart.code}/lock`, { payMode: 'split' });
  assert.equal((await apart.leader.post(`/groups/${apart.code}/pay`, PAY)).body.group.status, 'holding');

  const total = pauseNext(t, 'authorize');
  const locking = together.leader.post(`/groups/${together.code}/lock`, { payMode: 'leader', ...PAY });
  await total.reached;
  const share = pauseNext(t, 'authorize');
  const paying = apart.friends[0].post(`/groups/${apart.code}/pay`, PAY);
  await share.reached;
  // Both holds are still standing a minute later. The activity is not.
  t.advance(MINUTE);
  total.carryOn();
  share.carryOn();

  for (const res of [await locking, await paying]) {
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'hold_expired');
  }
  assert.deepEqual(liveTickets(t, id), []);
  // The share that was already waiting is let go with its hold.
  t.advance(11 * MINUTE);
  await apart.leader.get(`/groups/${apart.code}`);
  const kept = [...t.payments.charges.values()].map((c) => (c.status === 'captured' ? c.amountCents - c.refundedCents : 0));
  assert.deepEqual(kept, [100, 0, 0, 0], 'only the listing fee stays');
  assert.equal((await walletOf(host)).earnedCents, 0);
});

scenario('groups: a leader whose payment outlasts the hold is refunded, and the spots others took stay theirs', async (t) => {
  const { id } = await hostActivity(t, { capacity: 2 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  const ana = await t.person('Ana');
  const ben = await t.person('Ben');

  const charge = pauseNext(t, 'authorize');
  const locking = leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await charge.reached;
  assert.equal((await ana.post(`/activities/${id}/join`, PAY)).body.error.code, 'full', 'the spots are held while the card is charged');
  // The hold for one card payment is two minutes. After that the spots are anyone's.
  t.advance(3 * MINUTE);
  assert.equal((await ana.post(`/activities/${id}/join`, PAY)).status, 201);
  assert.equal((await ben.post(`/activities/${id}/join`, PAY)).status, 201);
  charge.carryOn();

  const res = await locking;
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'hold_expired');
  const total = [...t.payments.charges.values()].find((c) => c.amountCents === 2000);
  assert.deepEqual([total?.status, total?.refundedCents], ['captured', 2000], 'the leader has the money back');
  assert.deepEqual(liveTickets(t, id).map((x) => x.user_id), [ana.id, ben.id], 'two spots, two tickets');
  for (const member of [leader, ...friends]) assert.equal((await member.get('/tickets')).body.tickets.length, 0);
  assert.deepEqual((await walletOf(leader)).entries, []);
  assert.equal((await leader.get(`/groups/${code}`)).body.group.status, 'open', 'the group is back to gathering');
});

scenario("groups: a leader's payment only covers the people it was worked out for", async (t) => {
  const { id } = await hostActivity(t, { capacity: 6 });
  const { leader, code } = await formGroup(t, id, ['Lia', 'Max']);
  const noa = await t.person('Noa');
  const lock = () => leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });

  // While the card is being charged for two, the leader lets the spots go, a third friend joins, and the
  // leader locks in again, now to pay for three.
  const forTwo = pauseNext(t, 'authorize');
  const locking = lock();
  await forTwo.reached;
  assert.equal((await leader.post(`/groups/${code}/release`)).status, 200);
  assert.equal((await noa.post(`/groups/${code}/join`)).status, 200);
  const forThree = pauseNext(t, 'authorize');
  const lockingAgain = lock();
  await forThree.reached;

  // The payment for two comes back first and finds spots held for three. It must not buy three tickets.
  forTwo.carryOn();
  const first = await locking;
  assert.equal(first.status, 409, JSON.stringify(first.body));
  assert.equal(first.body.error.code, 'hold_expired');
  assert.deepEqual(liveTickets(t, id), []);
  // Nobody got in, so the spots were given back, and the payment for three is returned as well.
  forThree.carryOn();
  assert.equal((await lockingAgain).body.error?.code, 'hold_expired');
  const kept = () => [...t.payments.charges.values()].map((c) => [c.amountCents, c.amountCents - c.refundedCents]);
  assert.deepEqual(kept(), [[100, 100], [2000, 0], [3000, 0]]);
  assert.deepEqual((await walletOf(leader)).entries, []);

  // One payment at a time, the three get in for the price of three.
  assert.equal((await lock()).body.group.status, 'confirmed');
  assert.deepEqual(kept(), [[100, 100], [2000, 0], [3000, 0], [3000, 3000]]);
  assert.equal(liveTickets(t, id).length, 3);
});

scenario("groups: a leader's payment does not count for a later hold where everyone pays their own", async (t) => {
  const { host, id } = await hostActivity(t, { capacity: 6 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);

  const total = pauseNext(t, 'authorize');
  const locking = leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await total.reached;
  // The leader changes her mind while her card is being charged, and Max pays his own share straight away.
  assert.equal((await leader.post(`/groups/${code}/release`)).status, 200);
  assert.equal((await leader.post(`/groups/${code}/lock`, { payMode: 'split' })).body.group.status, 'holding');
  assert.equal((await friends[0].post(`/groups/${code}/pay`, PAY)).body.group.status, 'holding');
  total.carryOn();

  const res = await locking;
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'hold_expired');
  // Her payment went back, and Max's share was let go rather than left hanging on his card.
  const charges = [...t.payments.charges.values()].map((c) => [c.amountCents, c.status, c.refundedCents]);
  assert.deepEqual(charges, [[100, 'captured', 0], [1000, 'voided', 0], [2000, 'captured', 2000]]);
  assert.deepEqual(liveTickets(t, id), []);
  assert.equal((await leader.get(`/groups/${code}`)).body.group.status, 'open');
  assert.equal((await walletOf(host)).earnedCents, 0);
});

scenario('groups: a share does not count for a later hold where the leader pays for everyone', async (t) => {
  const { id } = await hostActivity(t, { capacity: 6 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  await leader.post(`/groups/${code}/lock`, { payMode: 'split' });

  const share = pauseNext(t, 'authorize');
  const paying = friends[0].post(`/groups/${code}/pay`, PAY);
  await share.reached;
  // While Max's card is asked for his share, the leader decides to pay for both after all.
  await leader.post(`/groups/${code}/release`);
  const total = pauseNext(t, 'authorize');
  const locking = leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await total.reached;
  share.carryOn();

  const stale = await paying;
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, 'hold_expired');
  total.carryOn();
  assert.equal((await locking).body.group.status, 'confirmed');
  // One payment for two tickets, and nothing left waiting on Max's card.
  const charges = [...t.payments.charges.values()].map((c) => [c.amountCents, c.status]);
  assert.deepEqual(charges, [[100, 'captured'], [1000, 'voided'], [2000, 'captured']]);
  assert.deepEqual((await walletOf(friends[0])).entries, []);
  assert.equal(liveTickets(t, id).length, 2);
});

scenario('groups: a share worked out at one price is not taken for a later hold at another', async (t) => {
  const { host, id } = await hostActivity(t, { capacity: 6, priceCents: 1000 });
  const { leader, friends, code } = await formGroup(t, id, ['Lia', 'Max']);
  await leader.post(`/groups/${code}/lock`, { payMode: 'split' });

  const share = pauseNext(t, 'authorize');
  const paying = friends[0].post(`/groups/${code}/pay`, PAY);
  await share.reached;
  // While Max's card is asked for 10, the hold is let go, the host triples the price, and the spots are held again.
  await leader.post(`/groups/${code}/release`);
  assert.equal((await host.patch(`/activities/${id}`, { priceCents: 3000 })).status, 200);
  assert.equal((await leader.post(`/groups/${code}/lock`, { payMode: 'split' })).body.group.status, 'holding');
  share.carryOn();

  const stale = await paying;
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, 'hold_expired');
  // Both pay what the lobby shows now, and the tickets, the cards and the books all say the same.
  assert.equal((await friends[0].post(`/groups/${code}/pay`, PAY)).body.group.status, 'holding');
  assert.equal((await leader.post(`/groups/${code}/pay`, PAY)).body.group.status, 'confirmed');
  const charges = [...t.payments.charges.values()].map((c) => [c.amountCents, c.status]);
  assert.deepEqual(charges, [[100, 'captured'], [1000, 'voided'], [3000, 'captured'], [3000, 'captured']]);
  assert.deepEqual((await friends[0].get('/tickets')).body.tickets.map((x: any) => x.priceCents), [3000]);
  assert.equal((await walletOf(host)).pendingCents, 5700);
});

scenario('groups: a payment that comes back while the host is cancelling buys no tickets', async (t) => {
  const { host, id } = await hostActivity(t, { capacity: 6 });
  const apart = await formGroup(t, id, ['Noa', 'Pia']);
  const together = await formGroup(t, id, ['Lia', 'Max']);
  await apart.leader.post(`/groups/${apart.code}/lock`, { payMode: 'split' });
  assert.equal((await apart.leader.post(`/groups/${apart.code}/pay`, PAY)).body.group.status, 'holding');

  const total = pauseNext(t, 'authorize');
  const locking = together.leader.post(`/groups/${together.code}/lock`, { payMode: 'leader', ...PAY });
  await total.reached;
  // The host cancels. The groups are closed one by one, and letting go of Noa's share takes the processor a moment.
  const release = pauseNext(t, 'void');
  const cancelling = host.post(`/activities/${id}/cancel`);
  await release.reached;
  // Right then Lia's payment comes back. Her group's spots are still held, but the activity is off.
  total.carryOn();
  const res = await locking;
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'hold_expired');
  release.carryOn();
  assert.equal((await cancelling).status, 200);

  assert.equal(t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tickets')!.n, 0, 'no ticket was ever written');
  const kept = [...t.payments.charges.values()].map((c) => (c.status === 'captured' ? c.amountCents - c.refundedCents : 0));
  assert.deepEqual(kept, [100, 0, 0], 'only the listing fee stays');
});

scenario('checkout: money for a lost spot that cannot be sent back at once is owed, and sent back by the housekeeping', async (t) => {
  const { host, id } = await hostActivity(t);
  const guests = [await t.person('Gus'), await t.person('Ida')];
  const owed = () => t.ctx.db.all<{ user_id: number; amount_cents: number }>(`SELECT user_id, amount_cents FROM payments WHERE status = 'refund_owed'`).map((row) => ({ ...row }));

  // Both are paying when the host cancels.
  const charges: ReturnType<typeof pauseNext>[] = [];
  const joining: ReturnType<Client['post']>[] = [];
  for (const guest of guests) {
    const charge = pauseNext(t, 'authorize');
    joining.push(guest.post(`/activities/${id}/join`, PAY));
    await charge.reached;
    charges.push(charge);
  }
  assert.equal((await host.post(`/activities/${id}/cancel`)).status, 200);
  // The processor takes the money and then stops answering.
  failRefunds(t, 2);
  for (const charge of charges) charge.carryOn();
  await quietly(async () => {
    for (const res of await Promise.all(joining)) {
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(res.body.error.code, 'spot_lost');
      assert.match(res.body.error.message, /on its way back/, 'nobody is told they were not charged while the money is still with us');
    }
  });
  assert.equal(refundedCents(t), 0);
  assert.deepEqual(owed(), guests.map((guest) => ({ user_id: guest.id, amount_cents: 1000 })), 'it is on record');

  // The housekeeping tries again. The processor is slow to answer the first one, and the next round starts before it has.
  const refund = pauseNext(t, 'refund');
  const round = retryOwedRefunds(t.ctx);
  await refund.reached;
  await quietly(async () => {
    await retryOwedRefunds(t.ctx);
    assert.equal(refundedCents(t), 1000, 'the second round sends the other one and leaves the first to the first round');
    refund.carryOn();
    await round;
  });
  assert.equal(refundedCents(t), 2000);
  assert.deepEqual(owed(), [], 'and the first round does not send the other one again');
  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 2000, 'nothing is sent back twice');
});

scenario('groups: the same goes for a leader whose payment outlasted the hold', async (t) => {
  const { id } = await hostActivity(t, { capacity: 2 });
  const { leader, code } = await formGroup(t, id, ['Lia', 'Max']);

  const charge = pauseNext(t, 'authorize');
  const locking = leader.post(`/groups/${code}/lock`, { payMode: 'leader', ...PAY });
  await charge.reached;
  t.advance(3 * MINUTE);
  failRefunds(t, 1);
  charge.carryOn();
  await quietly(async () => {
    const res = await locking;
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'hold_expired');
    assert.match(res.body.error.message, /on its way back/);
  });
  assert.equal(refundedCents(t), 0);

  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 2000);
  assert.equal(t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM payments WHERE status = 'refund_owed'`)!.n, 0);
  assert.equal(await spotsLeft(t, id), 2);
});

scenario('refunds: a refund that fails after its guest has booked again is owed, not forgotten', async (t) => {
  const { host, id } = await hostActivity(t);
  const guest = await t.person('Gus');
  assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 201);
  const first = await ticketOf(guest);

  // The guest hands the ticket back, changes their mind while the refund is on its way, and books again.
  const refund = pauseNext(t, 'refund', { thenFails: true });
  const cancelling = guest.post(`/tickets/${first.id}/cancel`);
  await refund.reached;
  assert.equal((await guest.post(`/activities/${id}/join`, PAY)).status, 201);
  refund.carryOn();
  // The first ticket can't be put back next to the new one, so it stays cancelled and its money is owed.
  await quietly(async () => {
    const res = await cancelling;
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });
  assert.equal(refundedCents(t), 0, 'the processor has not sent anything yet');
  const tickets = (await guest.get('/tickets')).body.tickets;
  assert.deepEqual(tickets.map((x: any) => x.status), ['active', 'cancelled']);
  assert.deepEqual((await walletOf(guest)).entries.map((e: any) => e.amountCents).sort(), [-1000, -1000, 1000]);
  assert.equal((await walletOf(host)).pendingCents, 950, 'the host earns on the one ticket that is left');

  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 1000);
  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 1000, 'and only once');
});

scenario('refunds: a ticket whose refund failed is not put back once its spot has gone to someone else', async (t) => {
  const { id } = await hostActivity(t, { capacity: 1 });
  const gus = await t.person('Gus');
  const quin = await t.person('Quin');
  assert.equal((await gus.post(`/activities/${id}/join`, PAY)).status, 201);
  const ticket = await ticketOf(gus);

  const refund = pauseNext(t, 'refund', { thenFails: true });
  const cancelling = gus.post(`/tickets/${ticket.id}/cancel`);
  await refund.reached;
  // The only spot is free while the refund is on its way, and Quin takes it.
  assert.equal((await quin.post(`/activities/${id}/join`, PAY)).status, 201);
  refund.carryOn();
  await quietly(async () => {
    const res = await cancelling;
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  assert.deepEqual(liveTickets(t, id), [{ user_id: quin.id, status: 'active' }], 'one spot, one ticket');
  assert.equal((await ticketOf(gus)).status, 'cancelled');
  assert.equal(refundedCents(t), 0, 'the processor has not sent anything yet');
  await retryOwedRefunds(t.ctx);
  assert.equal(refundedCents(t), 1000, "and the housekeeping sends Gus's money");
});
