import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { insertActivity, LIST_SQL } from '../activities';
import { loadConfig, startupWarnings, type Config } from '../config';
import { Db } from '../db';
import { ensureDemoData } from '../demo';
import type { PaymentProvider } from '../payments';
import { stepAt, totpAt } from '../totp';
import { HOUR, startTestApp, type Client, type TestApp } from './helpers';

/** A browser that has stepped into one of the demo personas. */
async function as(t: TestApp, persona: string): Promise<Client> {
  const c = t.anonymous();
  const res = await c.post('/demo/login-as', { persona });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  c.id = res.body.user.id;
  return c;
}

const count = (t: TestApp, sql: string, ...params: (string | number)[]): number => t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`, ...params)!.n;

/** Run a test against a fresh server and database. */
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

// ---------------------------------------------------------------- sessions

scenario('sessions: a cookie that cannot be decoded counts as no cookie', async (t) => {
  await t.person('Ana');
  for (const cookie of ['ots_session=%', 'ots_session=%E0%A4%A', 'theme=dark; ots_session=%zz']) {
    const visitor = t.anonymous();
    const config = await visitor.req('GET', '/config', undefined, { cookie });
    assert.equal(config.status, 200, cookie);
    assert.deepEqual((await visitor.req('GET', '/me', undefined, { cookie })).body, { user: null }, cookie);
    // The way out has to work too: logging in, and logging out.
    assert.equal((await visitor.req('POST', '/auth/login', { email: 'ana@example.com', password: 'wrong password' }, { cookie })).status, 401, cookie);
    assert.equal((await visitor.req('POST', '/auth/logout', {}, { cookie })).status, 200, cookie);
    assert.equal((await visitor.req('POST', '/auth/login', { email: 'ana@example.com', password: 'correct horse' }, { cookie })).status, 200, cookie);
  }
});

// ----------------------------------------------------------- configuration

test('configuration: TRUST_PROXY is on for 1 or true, off when empty, 0 or false, and anything else is refused', () => {
  for (const off of [undefined, '', '0', 'false', ' FALSE ']) assert.equal(loadConfig({ TRUST_PROXY: off }).trustProxy, false, `"${off}"`);
  for (const on of ['1', 'true', 'True']) assert.equal(loadConfig({ TRUST_PROXY: on }).trustProxy, true, on);
  for (const odd of ['yes', 'on', '2', 'loopback']) assert.throws(() => loadConfig({ TRUST_PROXY: odd }), /TRUST_PROXY must be 1 or left empty/, odd);
});

scenario('configuration: with TRUST_PROXY=false a made-up X-Forwarded-For does not get around the rate limit', async (t) => {
  const visitor = t.anonymous();
  const answers: number[] = [];
  for (let i = 0; i < 45; i++) answers.push((await visitor.req('POST', '/auth/logout', {}, { 'x-forwarded-for': `203.0.113.${i}` })).status);
  assert.deepEqual([answers.filter((s) => s === 200).length, answers.filter((s) => s === 429).length], [40, 5]);
}, { rateLimit: true, trustProxy: loadConfig({ TRUST_PROXY: 'false' }).trustProxy });

test('configuration: a production start without TRUST_PROXY says what that costs', () => {
  const warned = (env: NodeJS.ProcessEnv, production: boolean) =>
    startupWarnings(loadConfig(env), { production, simulated: { payments: false, identity: false } }).some((w) => w.includes('TRUST_PROXY'));
  assert.equal(warned({}, true), true);
  assert.equal(warned({ TRUST_PROXY: '1' }, true), false);
  assert.equal(warned({}, false), false, 'development is left in peace');
});

// ----------------------------------------------------------- admin addresses

const signUp = (t: TestApp, email: string, adminSetupCode?: string) =>
  t.anonymous().post('/auth/register', { email, password: 'correct horse', displayName: 'Someone', ageConfirmed: true, adminSetupCode });
const accounts = (t: TestApp): number => count(t, 'users');

scenario('admin addresses: signing up with one takes the set-up code', async (t) => {
  for (const attempt of [undefined, '', 'guess', 'first-run ', 'FIRST-RUN']) {
    for (const email of ['boss@example.com', 'Boss@Example.com']) {
      const res = await signUp(t, email, attempt);
      assert.deepEqual([res.status, res.body.error.code, res.body.error.message], [403, 'reserved', 'This address is reserved.'], `${email} with "${attempt}"`);
    }
  }
  assert.equal(accounts(t), 0, 'nothing was created');

  const boss = await signUp(t, 'boss@example.com', 'first-run');
  assert.equal(boss.status, 201);
  assert.equal(boss.body.user.isAdmin, true);

  // Everyone else signs up as before, with or without a code.
  const other = await signUp(t, 'ana@example.com');
  assert.deepEqual([other.status, other.body.user.isAdmin], [201, false]);
  assert.equal((await signUp(t, 'ben@example.com', 'first-run')).body.user.isAdmin, false);
}, { demoMode: false, adminEmails: ['boss@example.com'], adminSetupCode: 'first-run' });

scenario('admin addresses: without a set-up code they cannot be signed up with at all', async (t) => {
  for (const attempt of [undefined, '', 'anything']) assert.equal((await signUp(t, 'boss@example.com', attempt)).status, 403, `"${attempt}"`);
  assert.equal(accounts(t), 0);
}, { demoMode: false, adminEmails: ['boss@example.com'] });

scenario('admin addresses: in demo mode the Demo login is still the admin, and nobody can sign up in its place', async (t) => {
  assert.equal((await signUp(t, 'demo@ots.app')).status, 403);
  await ensureDemoData(t.ctx);
  const demo = t.anonymous();
  assert.equal((await demo.post('/demo/login-as', { persona: 'you' })).body.user.isAdmin, true);
  assert.equal((await demo.get('/admin/stats')).status, 200);
});

// ---------------------------------------------------------- two-step login

const pendingSecret = (t: TestApp, userId: number): string | null => t.ctx.db.get<{ totp_pending: string | null }>('SELECT totp_pending FROM users WHERE id = ?', userId)!.totp_pending;

scenario('two-step login: turning it on takes the password, not just being logged in', async (t) => {
  const ana = await t.person('Ana');

  const without = await ana.post('/me/2fa/setup');
  assert.deepEqual([without.status, without.body.error.message], [400, 'Enter your password.']);
  const wrong = await ana.post('/me/2fa/setup', { password: 'not my password' });
  assert.deepEqual([wrong.status, wrong.body.error.code], [401, 'bad_credentials'], 'never "auth_required": the session itself is fine');
  assert.equal((await ana.get('/me')).body.user.email, 'ana@example.com', 'still logged in');
  assert.equal(pendingSecret(t, ana.id), null, 'nothing was prepared');
  assert.equal((await ana.post('/me/2fa/enable', { code: '123456' })).body.error.code, 'no_setup');

  const right = await ana.post('/me/2fa/setup', { password: 'correct horse' });
  assert.equal(right.status, 200);
  assert.equal(pendingSecret(t, ana.id), right.body.secret);
});

scenario('two-step login: turning it on logs the account out everywhere else', async (t) => {
  const laptop = await t.person('Ana');
  const phone = t.anonymous();
  const elsewhere = t.anonymous();
  for (const c of [phone, elsewhere]) assert.equal((await c.post('/auth/login', { email: 'ana@example.com', password: 'correct horse' })).status, 200);
  const bystander = await t.person('Ben');

  const setup = (await phone.post('/me/2fa/setup', { password: 'correct horse' })).body;
  assert.equal((await laptop.get('/me')).body.user.email, 'ana@example.com', 'nothing ends before it is really on');
  assert.equal((await phone.post('/me/2fa/enable', { code: totpAt(setup.secret, stepAt(t.ctx.now().getTime())) })).status, 200);

  assert.equal((await phone.get('/me')).body.user.twoFactorEnabled, true, 'the browser that turned it on stays logged in');
  assert.equal((await laptop.get('/me')).body.user, null);
  assert.equal((await elsewhere.get('/me')).body.user, null);
  assert.equal((await bystander.get('/me')).body.user.displayName, 'Ben', "other people's sessions are left alone");
});

scenario('two-step login: its routes have a tight rate limit of their own', async (t) => {
  const ana = await t.person('Ana');
  const answers: number[] = [];
  for (let i = 0; i < 43; i++) answers.push((await ana.post('/me/2fa/enable', { code: '000000' })).status);
  assert.deepEqual([answers.filter((s) => s === 409).length, answers.filter((s) => s === 429).length], [40, 3]);
  const limited = await ana.post('/me/2fa/disable', { password: 'guess' });
  assert.deepEqual([limited.status, limited.body.error.code], [429, 'rate_limited'], 'guessing the password there is limited too');
  assert.equal((await ana.post('/me/2fa/setup', { password: 'correct horse' })).status, 429);

  assert.equal((await ana.get('/me/2fa')).status, 200, 'looking at its state is not');
  assert.equal((await ana.post('/auth/logout')).status, 200, 'and logging in and out has its own budget');
}, { rateLimit: true });

// ------------------------------------------------------- simulated services

scenario('simulated services: the app is told so whether or not demo mode is on', async (t) => {
  const config = (await t.anonymous().get('/config')).body;
  assert.equal(config.demoMode, false);
  assert.deepEqual(config.simulated, { payments: true, identity: true }, 'switching demo mode off does not make them real');

  // Only a provider that is not the built-in stand-in takes the notice away.
  const cardworks: PaymentProvider = { name: 'cardworks', methods: () => [], authorize: async () => ({ ok: false, message: 'Not in this test.' }), capture: async () => {}, void: async () => {}, refund: async () => {} };
  t.ctx.payments = cardworks;
  assert.deepEqual((await t.anonymous().get('/config')).body.simulated, { payments: false, identity: true });
}, { demoMode: false });

scenario('simulated services: in demo mode the answer is the same', async (t) => {
  const config = (await t.anonymous().get('/config')).body;
  assert.deepEqual([config.demoMode, config.simulated], [true, { payments: true, identity: true }]);
});

test('simulated services: a start without demo mode warns loudly about each stand-in', () => {
  const live = loadConfig({ DEMO_MODE: 'false', TRUST_PROXY: '1' });
  const both = startupWarnings(live, { production: true, simulated: { payments: true, identity: true } });
  assert.equal(both.length, 2);
  assert.match(both[0], /payments are still SIMULATED/);
  assert.match(both[1], /ID checks are still SIMULATED/);
  assert.deepEqual(startupWarnings(live, { production: true, simulated: { payments: false, identity: false } }), [], 'nothing to say once both are real');
  assert.equal(startupWarnings(live, { production: true, simulated: { payments: false, identity: true } }).length, 1);
  // Demo mode announces itself already.
  assert.deepEqual(startupWarnings(loadConfig({ TRUST_PROXY: '1' }), { production: true, simulated: { payments: true, identity: true } }), []);
});

// ------------------------------------------------------------- the listing

const ticketScans = (db: Db): string[] =>
  db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${LIST_SQL}`).map((row) => row.detail).filter((line) => /^SCAN (t|tickets)\b/.test(line));

scenario('listing: counting the tickets of an activity never reads the whole tickets table', async (t) => {
  assert.deepEqual(ticketScans(t.ctx.db), []);
});

test('listing: a database from the release before gets the tickets index when it is opened', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ots-'));
  const path = join(dir, 'previous.db');
  try {
    new Db(path).close();
    // As the previous release left it: schema version 2, no index on the tickets of an activity.
    const previous = new DatabaseSync(path);
    previous.exec('DROP INDEX tickets_activity; PRAGMA user_version = 2;');
    previous.close();

    const db = new Db(path);
    assert.ok(db.all<{ name: string }>(`PRAGMA index_list('tickets')`).some((index) => index.name === 'tickets_activity'));
    assert.deepEqual(ticketScans(db), []);
    db.close();
    new Db(path).close(); // opening it again changes nothing
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

scenario('listing: every filter is applied before the answer is cut off at 500', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const at = (hours: number) => new Date(t.ctx.now().getTime() + hours * HOUR).toISOString();
  const add = (n: number, startsIn: number, over: Record<string, unknown>) =>
    t.ctx.db.tx(() => {
      for (let i = 0; i < n; i++) {
        const input = { ...t.activity({ startsAt: at(startsIn), endsAt: at(startsIn + 2), ...over }), minAge: null, photos: [] };
        insertActivity(t.ctx, host.id, input as unknown as Parameters<typeof insertActivity>[2], false);
      }
    });
  // 500 parties come first in the list. Everything else on the map starts later, so none of it fits under the cut-off.
  add(500, 2, { title: 'Party', category: 'party', vibe: 'lively', tags: ['indoor'], capacity: 2 });
  add(101, 30, { title: 'Match', category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive'], capacity: 12 });
  add(1, 60, { title: 'Fado night in Lisbon', category: 'music', vibe: 'calm', tags: ['indoor', 'live-music'], capacity: 2, lat: 38.71, lng: -9.14 });

  const list = async (query: string): Promise<any[]> => (await t.anonymous().get(`/activities?${query}`)).body.activities;
  const everything = await list('');
  assert.equal(everything.length, 500);
  assert.ok(everything.every((a) => a.title === 'Party'), 'the unfiltered answer is the first 500');

  assert.equal((await list('category=sports')).length, 101);
  assert.equal((await list('vibe=active')).length, 101);
  assert.equal((await list('tags=outdoor,competitive')).length, 101);
  assert.equal((await list('minSpots=5')).length, 101);
  assert.deepEqual((await list('vibe=calm,active&category=music&tags=live-music&minSpots=2')).map((a) => a.title), ['Fado night in Lisbon']);
  // What the map asks for: only the stretch it shows, as south,west,north,east.
  assert.deepEqual((await list('bbox=38.6,-9.3,38.8,-9.0')).map((a) => a.title), ['Fado night in Lisbon']);
  assert.equal((await list('bbox=38.6,-9.3,38.8,-9.0&category=sports')).length, 0);
}, { demoMode: false });

// ------------------------------------------------------------- sample data

scenario('populate: the map takes only so many sample activities', async (t) => {
  await ensureDemoData(t.ctx, { allCities: true });
  const me = await as(t, 'you');
  const upcomingSamples = () => count(t, `activities a JOIN users u ON u.id = a.host_id WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > ?`, t.ctx.now().toISOString());

  let refusal: { status: number; body: any } | undefined;
  for (let i = 0; i < 40 && !refusal; i++) {
    // A fresh place every time, well away from the last one.
    const res = await me.post('/demo/populate', { lat: -40 + i, lng: 100 + i, tzOffsetMinutes: 0 });
    if (res.status !== 201) refusal = res;
  }
  assert.ok(refusal, 'forty more places were all accepted');
  assert.deepEqual([refusal.status, refusal.body.error.code], [409, 'demo_full']);
  assert.ok(upcomingSamples() <= 400, `${upcomingSamples()} sample activities`);
  assert.ok(upcomingSamples() > 300, 'a good dozen places fit before that');

  // Once enough of them are over there is room again.
  t.advance(5 * 24 * HOUR);
  assert.equal((await me.post('/demo/populate', { lat: 10, lng: 10, tzOffsetMinutes: 0 })).status, 201);
});
