import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../app';
import { startTestApp } from './helpers';

const MARKER = 'ots-web-app-marker';

// A checkout can live under a dot-folder (~/.apps/ots, .claude/worktrees/...).
// The folder the web app is served from must not be judged as a hidden file.
test('web app: pages load when the build sits under a dot-folder', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ots-static-'));
  const staticDir = join(tmp, '.hidden', 'dist');
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, 'index.html'), `<!doctype html><title>OTS</title><div id="root">${MARKER}</div>`);

  const t = await startTestApp();
  const server = createApp(t.ctx, { staticDir }).listen(0);
  try {
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (const path of ['/', '/wallet']) {
      const res = await fetch(base + path);
      const text = await res.text();
      assert.equal(res.status, 200, `GET ${path}: ${text}`);
      assert.match(res.headers.get('content-type') ?? '', /^text\/html/, `GET ${path}`);
      assert.ok(text.includes(MARKER), `GET ${path} should hand out index.html`);
    }

    const missing = await fetch(base + '/api/nope');
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type') ?? '', /^application\/json/);
    const body = (await missing.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'not_found');
  } finally {
    server.close();
    server.closeAllConnections();
    t.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
