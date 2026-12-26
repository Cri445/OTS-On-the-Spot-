#!/usr/bin/env node
/*
 * Drives the static demo in a real browser, the way a visitor would: two
 * people sign up, one hosts an activity with a photo, the other pays to join,
 * the host checks the door list and gets paid — all with no server.
 *
 *   npm run build:demo
 *   (serve dist-demo/ with any static file server)
 *   node scripts/demo-smoke.cjs http://localhost:5192/some/path/
 *
 * A second address is optional: a build made with VITE_DEMO_ROUTER=memory. It
 * is opened once on its own and once inside a sandboxed frame (the frame check
 * needs a server that sends Access-Control-Allow-Origin, as GitHub Pages does).
 *
 * Needs Playwright (npm install --no-save playwright). Screenshots of a
 * failure go to SMOKE_SHOTS, or the system's temp folder. Exits with 1 when
 * anything fails or the browser console shows an error.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const [baseUrl, memoryUrl] = process.argv.slice(2);
if (!baseUrl) {
  console.error('Usage: node scripts/demo-smoke.cjs <baseUrl> [memoryRouterBuildUrl]');
  process.exit(1);
}

const SHOTS = process.env.SMOKE_SHOTS || path.join(os.tmpdir(), 'ots-demo-smoke');
const PASSWORD = 'correct horse battery';
const OUTSIDE_WORLD = /^(tile|nominatim)\.openstreetmap\.org$/;
const demoOrigins = new Set([baseUrl, memoryUrl].filter(Boolean).map((url) => new URL(url).origin));
const BLANK_TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#eef0e6"/></svg>';

let failed = false;
let visitBroken = false;
const problems = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Run one named part of a visit. A failure is reported with a screenshot, and
 * the rest of that visit is skipped: every step builds on the ones before it.
 */
async function step(name, page, run) {
  if (visitBroken) return console.log(`  skip  ${name}`);
  const started = Date.now();
  try {
    await run();
    console.log(`  ok    ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    failed = visitBroken = true;
    const shot = path.join(SHOTS, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    console.log(`  FAIL  ${name}\n        ${String(err.message || err).split('\n')[0]}\n        screenshot: ${shot}`);
  }
}

/** A browser window with the outside world stubbed: map tiles and address search are the demo's only network calls. */
async function openWindow(browser) {
  visitBroken = false;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(15_000);
  // The opening animation plays once per session; skip it here.
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('ots:intro-played', '1');
    } catch {
      /* sandboxed frames have no storage */
    }
  });
  await context.route(/\/\/tile\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: BLANK_TILE }));
  await context.route(/\/\/nominatim\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const page = await context.newPage();
  page.on('console', (message) => message.type() === 'error' && problems.push(`console error: ${message.text()}`));
  page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
  page.on('request', (request) => {
    // The demo's own files, map tiles and the address search are all the network it may use. There is no API to call.
    const url = new URL(request.url());
    const ownFile = demoOrigins.has(url.origin) && !url.pathname.includes('/api/');
    const inPage = ['blob:', 'data:', 'about:'].includes(url.protocol);
    if (!ownFile && !inPage && !OUTSIDE_WORLD.test(url.hostname)) problems.push(`unexpected request: ${request.method()} ${request.url()}`);
  });
  return { context, page };
}

// ---- Things a visitor does ------------------------------------------------

/** Go to a screen by its in-app path. Only for builds that keep the screen after the "#". */
const go = (page, appPath) => page.evaluate((to) => void (window.location.hash = to), appPath);

const pins = (scope) => scope.locator('.leaflet-marker-icon');
const nav = (scope, name) => scope.locator('.topnav').getByRole('link', { name, exact: true });
const stat = (scope, label) => scope.locator('.stat', { hasText: label }).locator('.stat__value');

async function waitForMap(scope) {
  // A pin is a zero-sized anchor with its label hanging off it, so wait for it to exist rather than to "be visible".
  await pins(scope).first().waitFor({ state: 'attached', timeout: 30_000 });
}

async function signUp(page, name, email) {
  await go(page, '/signup');
  await page.getByLabel('What should people call you?').fill(name);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel(/or older/).check();
  await page.getByRole('button', { name: 'Create my account' }).click();
  await page.locator('.topbar__me').waitFor();
}

async function logIn(page, email) {
  await go(page, '/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
}

async function logOut(page) {
  await page.locator('.topbar__me').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.locator('.topbar').getByRole('link', { name: 'Log in' }).waitFor();
}

const pictureLoaded = (image) => image.evaluate((img) => img.complete && img.naturalWidth > 0);

/** The code an authenticator app would show for a key right now (RFC 6238). */
function authenticatorCode(key) {
  const bits = [...key.replace(/\s/g, '')].map((ch) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const at = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// ---- The visit --------------------------------------------------------------

async function fullVisit(browser) {
  console.log(`Static demo at ${baseUrl}`);
  const { context, page } = await openWindow(browser);
  const stamp = Date.now().toString(36);
  const host = { name: 'Hattie Host', email: `host-${stamp}@example.com` };
  const guest = { name: 'Gus Guest', email: `guest-${stamp}@example.com` };
  const title = `Smoke test rooftop ${stamp}`;
  let activityPath = '';
  let recoveryCode = '';

  await step('the map shows pins', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    check((await pins(page).count()) >= 5, 'expected at least five pins on the map');
    check(await page.evaluate(() => typeof window.otsDemo?.skipTime === 'function'), 'the demo controls are missing');
  });

  await step('a first-time visitor arrives as Demo, and the guide makes them the host', page, async () => {
    await page.locator('.topbar__me').waitFor();
    await page.getByRole('button', { name: 'Demo guide' }).click();
    const guide = page.getByRole('dialog', { name: 'Demo guide' });
    check((await guide.locator('.persona').count()) === 5, 'the guide should offer five people to become');
    check(await pictureLoaded(guide.locator('.persona img').first()), 'the personas should have profile pictures');
    await guide.getByRole('button', { name: /Open her door list/ }).click();
    await page.locator('.door li').first().waitFor();
    check((await page.locator('.door li.is-in').count()) >= 1, "some of the host's guests should already be checked in");
  });

  await step('party up alone: sample friends join and pay their shares', page, async () => {
    await page.getByRole('button', { name: 'Demo guide' }).click();
    await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Start a group/ }).click();
    await page.locator('.members li').nth(2).waitFor();
    await page.getByRole('button', { name: /Everyone pays their own/ }).click();
    await page.getByRole('button', { name: /Pay my share/ }).click();
    await page.getByRole('button', { name: /^Pay / }).last().click();
    await page.getByRole('button', { name: 'Have them pay their share' }).click();
    await page.getByRole('heading', { name: "You're all in" }).waitFor();
  });

  await step('the cover of a sample activity is a picture that loads', page, async () => {
    await go(page, '/');
    const cover = page.locator('.acard__thumb img').first();
    await cover.waitFor();
    await page.waitForFunction((img) => img.complete && img.naturalWidth > 0, await cover.elementHandle());
  });

  await step('sign up', page, async () => {
    await logOut(page);
    await signUp(page, host.name, host.email);
  });

  await step('host an activity with a photo and pay the listing fee', page, async () => {
    const photo = await page.screenshot();
    await page.locator('.topbar').getByRole('link', { name: /Host an activity/ }).click();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.locator('.photogrid input[type=file]').setInputFiles({ name: 'venue.png', mimeType: 'image/png', buffer: photo });
    await page.locator('.photogrid__item img').waitFor();
    check(await pictureLoaded(page.locator('.photogrid__item img')), 'the uploaded photo does not show in the form');
    await page.getByRole('radio', { name: /Lively/ }).click();
    await page.locator('.map-canvas--picker').click({ position: { x: 200, y: 120 } });
    await page.getByLabel('Address or meeting point').fill('1 Smoke Test Street');
    await page.locator('.moneyinput input').fill('12');
    await page.getByRole('button', { name: /^Continue/ }).click();
    await page.getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    activityPath = new URL(page.url()).hash.slice(1);
    check(/^\/a\/\d+$/.test(activityPath), `expected the activity's address after the "#", got "${page.url()}"`);
  });

  await step('the activity page shows the uploaded cover', page, async () => {
    const cover = page.locator('.hero__photo img');
    await cover.waitFor();
    await page.waitForFunction(() => document.querySelector('.hero__photo img')?.complete);
    check(await pictureLoaded(cover), 'the cover photo did not load');
    check((await cover.getAttribute('src')).startsWith('blob:'), 'the cover should be served from the in-browser database');
  });

  await step('a second person signs up, joins and pays', page, async () => {
    await logOut(page);
    await signUp(page, guest.name, guest.email);
    await go(page, activityPath);
    await page.getByRole('button', { name: /^Join · / }).click();
    await page.getByRole('button', { name: /^Pay / }).click();
    await page.locator('.ticketcode').waitFor();
  });

  await step('the tickets page shows a QR code', page, async () => {
    await page.getByRole('link', { name: /View my ticket/ }).click();
    const qr = page.locator('img.ticket__qr');
    await qr.waitFor();
    await page.waitForFunction(() => document.querySelector('img.ticket__qr')?.complete);
    check(await pictureLoaded(qr), 'the QR code did not render');
  });

  await step('party up: the invite link opens the group after a reload', page, async () => {
    await go(page, '/');
    await waitForMap(page);
    // Any open sample activity will do: one with no ID check and room for a group.
    await page.locator('.acard').filter({ hasNotText: /ID only/ }).filter({ hasNotText: title }).first().click();
    await page.getByRole('button', { name: /Party up with friends/ }).click();
    const invite = await page.getByLabel('Invite link').inputValue();
    check(invite.startsWith(`${baseUrl.split('#')[0]}#/g/`), `the invite link should be a full address under this demo, got "${invite}"`);
    // Changes are saved a moment after they happen; give that moment, then come back through the link.
    await page.waitForTimeout(1200);
    await page.goto('about:blank');
    await page.goto(invite);
    await page.getByLabel('Invite link').waitFor();
    check((await page.getByLabel('Invite link').inputValue()) === invite, 'the group did not survive the reload');
  });

  await step('the host sees the guest on the door list', page, async () => {
    await logOut(page);
    await logIn(page, host.email);
    await page.locator('.topbar__me').waitFor();
    await go(page, `${activityPath}/door`);
    await page.locator('.door li', { hasText: guest.name }).waitFor();
  });

  await step('the wallet shows pending earnings', page, async () => {
    await nav(page, 'Wallet').click();
    await stat(page, 'Pending').waitFor();
    // A $12.00 ticket minus OTS's 5%.
    check((await stat(page, 'Pending').innerText()) === '$11.40', `pending should be $11.40, got ${await stat(page, 'Pending').innerText()}`);
    check((await stat(page, 'Ready to pay out').innerText()) === '$0', 'nothing should be payable before the activity ends');
  });

  await step('skipping 30 hours makes the earnings payable', page, async () => {
    await page.evaluate(() => window.otsDemo.skipTime(30));
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 30, 'skippedHours() should report 30');
    await nav(page, 'Hosting').click();
    await nav(page, 'Wallet').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.stat')].some((s) => s.textContent.includes('Ready to pay out') && s.textContent.includes('$11.40')));
    check((await stat(page, 'Pending').innerText()) === '$0', 'nothing should be pending any more');
    await page.getByRole('button', { name: /Pay out \$11\.40/ }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.stat')].some((s) => s.textContent.includes('Paid out') && s.textContent.includes('$11.40')));
  });

  await step('two-step login: authenticator code to switch on, recovery code to log in', page, async () => {
    await page.locator('.topbar__me').click();
    await page.getByRole('button', { name: 'Turn on' }).click();
    const key = await page.locator('code.secret').innerText();
    // The code comes from Node's own crypto, so this also checks the browser's stand-in against the real thing.
    await page.getByLabel('The 6-digit code the app shows').fill(authenticatorCode(key));
    await page.getByRole('button', { name: 'Turn on' }).last().click();
    await page.locator('.recovery li').first().waitFor();
    recoveryCode = await page.locator('.recovery li').first().innerText();
    await page.getByRole('button', { name: "I've saved them" }).click();
    await logOut(page);
    await logIn(page, host.email);
    await page.getByRole('heading', { name: 'One more step' }).waitFor();
    await page.getByRole('button', { name: /use a recovery code/ }).click();
    await page.getByLabel('Recovery code').fill(recoveryCode);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.locator('.topbar__me').waitFor();
  });

  await step('after a reload: still logged in, data still there', page, async () => {
    await page.waitForTimeout(1200);
    await page.reload();
    await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 30, 'the skipped time was not kept');
    await go(page, activityPath);
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    await page.waitForFunction(() => document.querySelector('.hero__photo img')?.complete);
    check(await pictureLoaded(page.locator('.hero__photo img')), 'the cover photo did not come back after the reload');
    await nav(page, 'Wallet').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.stat')].some((s) => s.textContent.includes('Paid out') && s.textContent.includes('$11.40')));
  });

  await step('reset starts a fresh demo', page, async () => {
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => void window.otsDemo.reset())]);
    await page.locator('.topbar').getByRole('link', { name: 'Log in' }).waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 0, 'the skipped time should be back to zero');
    check(new URL(page.url()).hash === '', `a fresh demo should open at the map, not at ${page.url()}`);
    await logIn(page, host.email);
    await page.getByRole('alert').filter({ hasText: 'Wrong e-mail or password.' }).waitFor();
    await go(page, activityPath);
    await page.getByText(title).waitFor({ state: 'detached' });
  });

  await step('the demo account opens the admin figures', page, async () => {
    await go(page, '/login');
    await page.getByRole('button', { name: 'Log in as Demo' }).click();
    await nav(page, 'Admin').click();
    await page.locator('.stat').first().waitFor();
  });

  await context.close();
}

/** The build that keeps the current screen in memory: moving around must leave the address alone. */
async function memoryVisit(browser, frameUrl) {
  const framed = Boolean(frameUrl);
  console.log(framed ? `Same build inside a sandboxed frame` : `Memory-router build at ${memoryUrl}`);
  const { context, page } = await openWindow(browser);
  let app = page;

  await step(`${framed ? 'sandboxed frame' : 'memory router'}: the map shows pins`, page, async () => {
    if (framed) {
      // No allow-same-origin: storage, cookies and service workers are all refused in there.
      await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts" src="${frameUrl}" style="border:0;width:100vw;height:100vh"></iframe>`);
      app = page.frameLocator('iframe');
    } else {
      await page.goto(memoryUrl);
    }
    await waitForMap(app);
  });

  await step(`${framed ? 'sandboxed frame' : 'memory router'}: log in, party up, open the admin figures`, page, async () => {
    const address = page.url();
    // A first-time visitor is logged in as Demo on arrival.
    await app.locator('.topbar__me').waitFor();
    await app.locator('.acard').first().click();
    await app.getByRole('button', { name: /Party up with friends/ }).click();
    const invite = await app.getByLabel('Invite link').inputValue();
    check(/^\/g\/[A-Z0-9]+$/.test(invite), `with no address to share, the invite should be the in-app path, got "${invite}"`);
    await nav(app, 'Admin').click();
    await app.locator('.stat').first().waitFor();
    check(page.url() === address, `the address changed from ${address} to ${page.url()}`);
  });

  await context.close();
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    await fullVisit(browser);
    if (memoryUrl) {
      await memoryVisit(browser);
      const cors = await fetch(memoryUrl).then((res) => res.headers.get('access-control-allow-origin'), () => null);
      if (cors === '*') await memoryVisit(browser, memoryUrl);
      else console.log('  skip  sandboxed frame (this server does not send Access-Control-Allow-Origin)');
    }
  } finally {
    await browser.close();
  }
  for (const problem of problems) console.log(`  FAIL  ${problem}`);
  if (failed || problems.length) {
    console.log('\nThe static demo has problems.');
    process.exit(1);
  }
  console.log('\nThe static demo works.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
