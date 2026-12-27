#!/usr/bin/env node
/*
 * Runs the browser checks against the demo as it was last built. It serves
 *
 *   dist-demo/           the demo as a folder            (npm run build:demo)
 *   dist-embed/          the same, keeping the screen in memory  (npm run build:embed)
 *   dist-file/OTS.html   the demo as one file            (npm run build:file)
 *
 * on this machine, runs scripts/demo-smoke.cjs and scripts/ui-check.cjs
 * against them, and stops the servers again. `npm run smoke` builds all three
 * first; `npm run smoke:built` is this script alone. The publishing workflow
 * runs the same, so what passes here is what gets published.
 *
 *   node scripts/smoke.cjs [first port]
 *
 * Three ports in a row are used, starting at the one given; leave it out and
 * the system picks free ones. Needs Playwright (npm install --no-save
 * playwright, then npx playwright install chromium). Exits with 1 when any
 * check fails.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { serve } = require('./serve-static.cjs');

const root = path.join(__dirname, '..');
const firstPort = process.argv[2] === undefined ? 0 : Number(process.argv[2]);
if (!Number.isInteger(firstPort) || firstPort < 0) {
  console.error('Usage: node scripts/smoke.cjs [first port]');
  process.exit(1);
}

// What has to be there, and what makes it.
const BUILT_BY = { 'dist-demo/index.html': 'build:demo', 'dist-embed/index.html': 'build:embed', 'dist-file/OTS.html': 'build:file' };
const missing = Object.keys(BUILT_BY).filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length) {
  for (const file of missing) console.error(`${file} is not there yet: npm run ${BUILT_BY[file]}`);
  console.error('Or build everything and run the checks in one go: npm run smoke');
  process.exit(1);
}

/** Run one of the check scripts and say whether it passed. Its output goes straight to the terminal. */
function passes(script, ...addresses) {
  console.log(`\n== ${script} ==`);
  // A check that is not there has not passed: leaving it out quietly would let a broken demo through.
  if (!fs.existsSync(path.join(__dirname, script))) {
    console.error(`scripts/${script} is missing.`);
    return false;
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, script), ...addresses], { stdio: 'inherit' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

(async () => {
  const servers = [];
  const serving = async (folder, nth) => {
    const server = await serve(path.join(root, folder), firstPort ? firstPort + nth : 0);
    servers.push(server);
    return server.url;
  };
  const failed = [];
  try {
    const demo = await serving('dist-demo', 0);
    const embed = await serving('dist-embed', 1);
    const oneFile = `${await serving('dist-file', 2)}OTS.html`;
    // Both run even if the first one fails, so one run shows everything that is wrong.
    const checks = { 'demo-smoke.cjs': [demo, embed, oneFile], 'ui-check.cjs': [demo] };
    for (const [script, addresses] of Object.entries(checks)) {
      if (!(await passes(script, ...addresses))) failed.push(script);
    }
  } catch (err) {
    console.error(String(err.message || err));
    failed.push('starting up');
  } finally {
    await Promise.all(servers.map((server) => server.close()));
  }
  if (failed.length) {
    console.log(`\nFailed: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.log('\nAll browser checks passed.');
})();
