import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, startupWarnings, type Config } from '../config';
import { ensureDemoData } from '../demo';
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
  const warned = (env: NodeJS.ProcessEnv, production: boolean) => startupWarnings(loadConfig(env), { production }).some((w) => w.includes('TRUST_PROXY'));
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
