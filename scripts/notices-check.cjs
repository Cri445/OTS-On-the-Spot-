#!/usr/bin/env node
/*
 * Checks, in a real browser, that the app says what is simulated: at the
 * checkout, at the ID check, on the wallet and on the revenue page. The notes
 * have to follow what the server reports in /api/config (simulated: payments,
 * identity), not demo mode. With demo mode switched off they must still be
 * there, and must not call it demo mode.
 *
 * It needs a running server, not the static demo, and is meant for one that
 * was started with DEMO_MODE=false on a database to throw away:
 *
 *   npm run build
 *   DEMO_MODE=false ADMIN_EMAILS=boss@example.com ADMIN_SETUP_CODE=first-run \
 *     DATABASE_PATH=/tmp/ots-notices/ots.db PORT=3001 npm start
 *   node scripts/notices-check.cjs http://localhost:3001
 *
 * The admin address and its set-up code can be given as a second and third
 * argument when they differ from the ones above. Against a server in demo
 * mode it checks the same four notes, which then open with "Demo mode."
 *
 * Needs Playwright (npm install --no-save playwright). Screenshots of a
 * failure go to SMOKE_SHOTS, or the system's temp folder. Exits with 1 when
 * anything fails.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const [baseUrl, adminEmail = 'boss@example.com', adminCode = 'first-run'] = process.argv.slice(2);
if (!baseUrl) {
  console.error('Usage: node scripts/notices-check.cjs <address of a running server> [admin e-mail] [admin set-up code]');
  process.exit(1);
}

const SHOTS = process.env.SMOKE_SHOTS || path.join(os.tmpdir(), 'ots-notices-check');
const PASSWORD = 'correct horse battery';
const BLANK_TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#eef0e6"/></svg>';
const at = (appPath) => new URL(appPath, baseUrl).href;

let failed = false;
let broken = false;
const problems = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** Run one named part of the visit. After a failure the rest is skipped: every step builds on the ones before it. */
async function step(name, page, run) {
  if (broken) return console.log(`  skip  ${name}`);
  const started = Date.now();
  try {
    await run();
    console.log(`  ok    ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    failed = broken = true;
    const shot = path.join(SHOTS, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    console.log(`  FAIL  ${name}\n        ${String(err.message || err).split('\n')[0]}\n        screenshot: ${shot}`);
  }
}

/** Call the API from inside the page, so the browser keeps the login cookie. */
const api = (page, method, apiPath, body) =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(`/api${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
      return { status: res.status, body: await res.json() };
    },
    [method, apiPath, body],
  );

async function signUp(page, name, email, extra = {}) {
  await api(page, 'POST', '/auth/logout');
  const res = await api(page, 'POST', '/auth/register', { email, password: PASSWORD, displayName: name, ageConfirmed: true, ...extra });
  check(res.status === 201, `signing up ${email} answered ${res.status}: ${JSON.stringify(res.body)}`);
}

/**
 * The note a screen should carry for one simulated part: its opening words, or
 * null when that part is real and no note is due.
 */
function expectedLabel(config, part, outsideDemoMode) {
  if (!config.simulated[part]) return null;
  return config.demoMode ? 'Demo mode.' : outsideDemoMode;
}

/** Compare the note inside `scope` with what the server's set-up calls for. */
async function checkNote(scope, where, label, saying) {
  const notes = scope.locator('.demo-note');
  const found = await notes.count();
  if (label === null) {
    check(found === 0, `${where} carries a "simulated" note although that part is real: "${found ? await notes.first().innerText() : ''}"`);
    return;
  }
  check(found > 0, `${where} carries no note, although the server reports that part as simulated`);
  const text = await notes.first().innerText();
  check(text.startsWith(label), `the note on ${where} should open with "${label}", got "${text}"`);
  check(saying.test(text), `the note on ${where} should say what is simulated, got "${text}"`);
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(15_000);
  // The opening animation plays once per session; skip it here.
  await context.addInitScript(() => sessionStorage.setItem('ots:intro-played', '1'));
  await context.route(/\/\/tile\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: BLANK_TILE }));
  const page = await context.newPage();
  page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));

  const stamp = Date.now();
  let config;
  let activityId;

  console.log(`Server at ${baseUrl}`);
  try {
    await step('the server says which parts are simulated', page, async () => {
      await page.goto(baseUrl);
      config = (await api(page, 'GET', '/config')).body;
      check(config.simulated && typeof config.simulated.payments === 'boolean' && typeof config.simulated.identity === 'boolean', `/api/config has no "simulated": ${JSON.stringify(config.simulated)}`);
      console.log(`        demo mode ${config.demoMode ? 'on' : 'off'}, payments ${config.simulated.payments ? 'simulated' : 'real'}, ID checks ${config.simulated.identity ? 'simulated' : 'real'}`);
    });

    await step('a host lists a paid activity', page, async () => {
      await signUp(page, 'Hana', `host${stamp}@example.com`);
      const start = Date.now() + 6 * 3_600_000;
      const made = await api(page, 'POST', '/activities', {
        title: 'Notice check party', description: 'For the notices check.', category: 'party', vibe: 'lively', tags: [], lat: config.mapCenter.lat, lng: config.mapCenter.lng,
        address: '1 Test Street', hideExact: false, startsAt: new Date(start).toISOString(), endsAt: new Date(start + 3_600_000).toISOString(),
        capacity: 10, priceCents: 1000, security: 'open', featured: false, paymentMethod: config.paymentMethods[0]?.id ?? '',
      });
      check(made.status === 201, `listing an activity answered ${made.status}: ${JSON.stringify(made.body)}`);
      activityId = made.body.id;
    });

    await step('the wallet says whether payouts move money', page, async () => {
      await page.goto(at('/wallet'));
      await page.getByRole('heading', { name: 'Wallet' }).waitFor();
      await page.getByText('Pay out to your bank').waitFor();
      await checkNote(page.locator('.page'), 'the wallet', expectedLabel(config, 'payments', 'Simulated payouts.'), /no money is transferred/);
    });

    await step('the checkout says whether money moves', page, async () => {
      await signUp(page, 'Gus', `guest${stamp}@example.com`);
      await page.goto(at(`/a/${activityId}`));
      await page.getByRole('button', { name: /^Join/ }).click();
      const sheet = page.getByRole('dialog');
      await sheet.getByText('Pay with').waitFor();
      await checkNote(sheet, 'the checkout', expectedLabel(config, 'payments', 'Simulated payment.'), /No real money moves/);
      await page.keyboard.press('Escape');
    });

    await step('the ID check says whether a document is really checked', page, async () => {
      await page.goto(at('/profile'));
      await page.getByRole('button', { name: 'Verify my ID' }).click();
      const modal = page.getByRole('dialog');
      await modal.getByLabel('Full legal name').fill('Gus Example');
      await modal.getByLabel('Date of birth').fill('1990-03-04');
      await modal.getByRole('button', { name: 'Continue' }).click();
      await modal.getByText('Scan the photo page').waitFor();
      await checkNote(modal, 'the ID check', expectedLabel(config, 'identity', 'Simulated check.'), /nothing is uploaded or stored/);
      const shortcut = await modal.getByRole('button', { name: 'Use a sample ID' }).count();
      check(shortcut === (config.demoMode ? 1 : 0), `the "Use a sample ID" shortcut belongs to demo mode only, found ${shortcut}`);
      await page.keyboard.press('Escape');
    });

    await step('the revenue page says whether its figures are real money', page, async () => {
      await api(page, 'POST', '/auth/logout');
      if (config.demoMode) {
        const res = await api(page, 'POST', '/demo/login-as', { persona: 'you' });
        check(res.status === 200, `becoming the Demo account answered ${res.status}`);
      } else {
        let res = await api(page, 'POST', '/auth/register', { email: adminEmail, password: PASSWORD, displayName: 'Boss', ageConfirmed: true, adminSetupCode: adminCode });
        // An earlier run on this database has made the account already.
        if (res.status !== 201) res = await api(page, 'POST', '/auth/login', { email: adminEmail, password: PASSWORD });
        check(res.body.user?.isAdmin === true, `could not get in as the admin ${adminEmail} (${res.status}): start the server with ADMIN_EMAILS=${adminEmail} ADMIN_SETUP_CODE=${adminCode}`);
      }
      await page.goto(at('/admin'));
      await page.getByRole('heading', { name: 'Platform revenue' }).waitFor();
      await page.locator('.stat').first().waitFor();
      await checkNote(page.locator('.page'), 'the revenue page', expectedLabel(config, 'payments', 'Simulated payments.'), config.demoMode ? /simulated payments/ : /No real money has moved/);
    });
  } finally {
    await browser.close();
  }

  for (const problem of problems) console.log(`  FAIL  ${problem}`);
  if (failed || problems.length) {
    console.log('\nThe notices have problems.');
    process.exit(1);
  }
  console.log('\nThe notices say what is simulated.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
