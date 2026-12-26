import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, startupWarnings, type Config } from '../config';
import { ensureDemoData } from '../demo';
import type { PaymentProvider } from '../payments';
import { stepAt, totpAt } from '../totp';
import { startTestApp, type TestApp } from './helpers';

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
const accounts = (t: TestApp): number => t.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n;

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
