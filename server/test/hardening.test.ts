import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, startupWarnings, type Config } from '../config';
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
