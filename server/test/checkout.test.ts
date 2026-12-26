import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { DemoPaymentProvider } from '../payments';
import { hostActivity, startTestApp, type Client, type TestApp } from './helpers';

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

/** Keep the server's error log out of the test output, and let the test see what was written to it. */
async function quietly<T>(fn: (errors: () => number) => Promise<T>): Promise<T> {
  const spy = mock.method(console, 'error', () => {});
  try {
    return await fn(() => spy.mock.callCount());
  } finally {
    spy.mock.restore();
  }
}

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
