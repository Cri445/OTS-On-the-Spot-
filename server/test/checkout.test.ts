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
