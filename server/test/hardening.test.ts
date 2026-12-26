import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Config } from '../config';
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
