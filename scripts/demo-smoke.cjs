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
 * needs a server that sends Access-Control-Allow-Origin, as GitHub Pages does;
 * scripts/serve-static.cjs does). A third address is optional too: the demo
 * packed into one file (npm run build:file).
 *
 * `npm run smoke` does all of this in one go: it builds the three, serves
 * them and runs this script against them (see scripts/smoke.cjs).
 *
 * Needs Playwright (npm install --no-save playwright). Screenshots of a
 * failure go to SMOKE_SHOTS, or the system's temp folder. To run only some of
 * the visits, name them in SMOKE_ONLY (see the list at the end of this file),
 * for example SMOKE_ONLY=offline,memory. Exits with 1 when anything fails or
 * the browser console shows an error.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { pinsOnMap } = require('./map-pins.cjs');
const { WHOLE_EARTH_SHARE, WHOLE_WORLD, flatAtRest, flatFromFor, flatNow, globeAtRest, globeNow, groundAgrees } = require('./globe-check.cjs');

const [baseUrl, memoryUrl, singleFileUrl] = process.argv.slice(2);
if (!baseUrl) {
  console.error('Usage: node scripts/demo-smoke.cjs <baseUrl> [memoryRouterBuildUrl] [singleFileUrl]');
  process.exit(1);
}

const SHOTS = process.env.SMOKE_SHOTS || path.join(os.tmpdir(), 'ots-demo-smoke');
const PASSWORD = 'correct horse battery';
const OUTSIDE_WORLD = /^(tile|nominatim)\.openstreetmap\.org$/;
const demoOrigins = new Set([baseUrl, memoryUrl, singleFileUrl].filter(Boolean).map((url) => new URL(url).origin));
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
    // The first lines say what failed; the browser's own account of what it was waiting for follows them.
    const told = String(err.message || err).split('\n').slice(0, 14).join('\n        ');
    console.log(`  FAIL  ${name}\n        ${told}\n        screenshot: ${shot}`);
  }
}

/** Report what goes wrong in a page: errors in its console, and requests to anywhere it has no business going. */
function watch(page, { tilesUnreachable = false } = {}) {
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // With the tile server out of reach the browser reports every tile; that is the point of that visit.
    if (tilesUnreachable && /Failed to load resource/.test(message.text())) return;
    problems.push(`console error: ${message.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
  page.on('request', (request) => {
    // The demo's own files, map tiles and the address search are all the network it may use. There is no API to call.
    const url = new URL(request.url());
    const ownFile = demoOrigins.has(url.origin) && !url.pathname.includes('/api/');
    const inPage = ['blob:', 'data:', 'about:'].includes(url.protocol);
    if (!ownFile && !inPage && !OUTSIDE_WORLD.test(url.hostname)) problems.push(`unexpected request: ${request.method()} ${request.url()}`);
  });
  return page;
}

/**
 * A browser window with the outside world stubbed: map tiles and address
 * search are the demo's only network calls. With `tilesUnreachable` the tile
 * server cannot be reached at all, so the demo falls back to its offline map.
 * With `firstTileFails` it fails once, for the first tile asked for, and
 * answers the others a moment later: the failure is in before any tile is.
 * `tileServer` is for a visit that changes its mind on the way: its `answers`
 * says what becomes of a request, given its number: "tile" for a tile, "error"
 * for a failure, "nothing" to leave it hanging as a line that has gone dead does.
 */
async function openWindow(browser, { tilesUnreachable = false, firstTileFails = false, tileServer = null } = {}) {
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
  let tilesAsked = 0;
  await context.route(/\/\/tile\.openstreetmap\.org\//, async (route) => {
    const nth = ++tilesAsked;
    const answer = tileServer ? tileServer.answers(nth) : 'tile';
    if (tilesUnreachable || (firstTileFails && nth === 1) || answer === 'error') return route.abort();
    if (answer === 'nothing') return;
    if (firstTileFails) await sleep(300);
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: BLANK_TILE });
  });
  await context.route(/\/\/nominatim\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const page = watch(await context.newPage(), { tilesUnreachable: tilesUnreachable || firstTileFails || Boolean(tileServer) });
  return { context, page };
}

// ---- Things a visitor does ------------------------------------------------

/** Go to a screen by its in-app path. Only for builds that keep the screen after the "#". */
const go = (page, appPath) => page.evaluate((to) => void (window.location.hash = to), appPath);

// Every mark of a map: the pin of an activity that stands by itself, or the round mark of some that stand close together.
const pins = (scope) => scope.locator('.leaflet-marker-icon');
/**
 * How many activities have their mark on the part of the world the map shows: a pin of their own, or a number
 * they share with their neighbours. The map also keeps the marks a little beyond its edge.
 */
const pinsInView = async (scope) => (await pinsOnMap(scope)).inView;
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

/** Whether somebody is logged in, once the app has made up its mind: the top bar then shows a profile picture or "Log in". */
async function loggedInHere(page) {
  const me = page.locator('.topbar__me');
  await me.or(page.locator('.topbar').getByRole('link', { name: 'Log in' })).first().waitFor({ timeout: 30_000 });
  return (await me.count()) > 0;
}

/** Do something in one tab and wait for another to catch up, which it does by reloading itself once the change is saved. */
const followedBy = async (follower, act) => (await Promise.all([act(), follower.waitForEvent('load')]))[0];

/** Wait until none of these tabs has reloaded for a while. A tab that finds itself behind another one reloads by itself. */
async function atRest(pages, quiet = 2000) {
  let last = Date.now();
  const mark = () => (last = Date.now());
  for (const page of pages) page.on('load', mark);
  while (Date.now() - last < quiet) await sleep(100);
  for (const page of pages) page.off('load', mark);
}

/**
 * Rewrite what the browser holds of the demo the way the version before this
 * one stored it: who is logged in and whether the visitor has been greeted
 * are not in the save, they sit beside it. Answers whether the save had a
 * login in it to move.
 */
function storeLoginBesideSave(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        // The names demo/save.ts and demo/earlier-storage.ts use.
        const scope = location.pathname.replace(/[^/]*$/, '');
        const opening = indexedDB.open(`ots-demo:${scope}`);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const tx = opening.result.transaction('saves', 'readwrite');
          const store = tx.objectStore('saves');
          const reading = store.get('latest');
          reading.onsuccess = () => {
            const { cookies, welcomed, ...rest } = reading.result ?? {};
            if (reading.result) store.put(rest, 'latest');
            if (cookies && Object.keys(cookies).length) localStorage.setItem(`ots:demo-cookies:${scope}`, JSON.stringify(cookies));
            else localStorage.removeItem(`ots:demo-cookies:${scope}`);
            if (welcomed) localStorage.setItem(`ots:demo-welcomed:${scope}`, '1');
            else localStorage.removeItem(`ots:demo-welcomed:${scope}`);
          };
          tx.oncomplete = () => {
            opening.result.close();
            resolve(Boolean(reading.result && reading.result.cookies));
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

/**
 * Rewrite the stored save the way something outside the demo's control would
 * have left it: `build` names another build as its maker, `empty` leaves it
 * with no database in it. Answers whether there was a save to change.
 */
function alterSave(page, { build, empty = false }) {
  return page.evaluate(
    ({ label, hollow }) =>
      new Promise((resolve, reject) => {
        // The names demo/save.ts stores the demo under.
        const opening = indexedDB.open(`ots-demo:${location.pathname.replace(/[^/]*$/, '')}`);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const tx = opening.result.transaction('saves', 'readwrite');
          const store = tx.objectStore('saves');
          const reading = store.get('latest');
          reading.onsuccess = () => {
            const save = reading.result;
            if (save) store.put({ ...save, build: label ?? save.build, database: hollow ? new Uint8Array(0) : save.database }, 'latest');
          };
          tx.oncomplete = () => {
            opening.result.close();
            resolve(Boolean(reading.result));
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { label: build, hollow: empty },
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The longest the page may go without answering before it counts as frozen. */
const FROZEN_MS = 2000;

/**
 * Do something in the page and keep asking it for a sign of life while that
 * plays out. The page may be busy inside the action itself or afterwards, so
 * both the action and every answer have to come quickly.
 */
async function staysResponsive(page, what, act, watchFor = 1500) {
  const started = Date.now();
  await act();
  check(Date.now() - started < FROZEN_MS, `the page was busy for ${Date.now() - started} ms while ${what}`);
  const until = Date.now() + watchFor;
  do {
    const answer = page.evaluate(() => true).catch(() => false);
    check(await Promise.race([answer, sleep(FROZEN_MS).then(() => false)]), `the page stopped answering for over ${FROZEN_MS} ms after ${what}`);
    await sleep(100);
  } while (Date.now() < until);
}

/**
 * Do something that changes the demo, and leave the page the moment the app
 * confirms it. Changes are saved a moment after they happen, so this one is
 * still waiting when the page closes and gets written down in a hurry.
 * `sign` is what the app shows to confirm it: a note, unless something else is named.
 */
async function leavingAtOnce(page, act, sign = '.toast') {
  await page.evaluate((shown) => {
    const isNote = (node) => node.nodeType === 1 && (node.matches(shown) || node.querySelector(shown));
    new MutationObserver((changes) => {
      if (changes.some((change) => [...change.addedNodes].some(isNote))) location.replace('about:blank');
    }).observe(document.body, { childList: true, subtree: true });
  }, sign);
  await Promise.all([page.waitForURL('about:blank'), act()]);
}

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
    const marked = (await pinsOnMap(page)).count;
    check(marked >= 5, `expected marks for at least five activities on the map, there are marks for ${marked}`);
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
    // The set-up may ask for the account's password before it shows the key.
    const secret = page.locator('code.secret');
    const password = page.getByRole('dialog').locator('input[type=password]');
    await secret.or(password).first().waitFor();
    if (!(await secret.isVisible())) {
      await password.fill(PASSWORD);
      await password.press('Enter');
      // Enter sends a form. Should the dialog not be one, its main button does the same.
      const shown = await secret.waitFor({ timeout: 5000 }).then(
        () => true,
        () => false,
      );
      if (!shown) await page.getByRole('dialog').locator('button.btn--primary').click();
    }
    const key = await secret.innerText();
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
    // A fresh demo greets its visitor like a first visit: logged in as Demo.
    await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 0, 'the skipped time should be back to zero');
    check(new URL(page.url()).hash === '', `a fresh demo should open at the map, not at ${page.url()}`);
    await logOut(page);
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

  await step('a save from another build is thrown away, and the visitor is greeted again', page, async () => {
    await page.evaluate(() => window.otsDemo.skipTime(5));
    await page.waitForTimeout(1200);
    // What a visitor finds after the demo has been published anew: their save carries the mark of the build before.
    check(await alterSave(page, { build: 'an-earlier-build' }), 'expected a saved demo in the browser by now');
    await page.reload();
    await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 0, 'the demo should have started afresh');
  });

  await step('so is a save with no database in it', page, async () => {
    await page.evaluate(() => window.otsDemo.skipTime(3));
    await page.waitForTimeout(1200);
    check(await alterSave(page, { empty: true }), 'expected a saved demo in the browser by now');
    await page.reload();
    // Taken for the saved demo, it would come up with nobody in it to be logged in as.
    await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
    check((await page.evaluate(() => window.otsDemo.skippedHours())) === 0, 'the demo should have started afresh');
  });

  await context.close();
}

/**
 * A tile server that answers, but not every time. One tile that fails is no
 * reason to give up on the real map: the offline map is for when the tile
 * server cannot be reached at all.
 */
async function tileHiccupVisit(browser) {
  console.log('With a tile server that fails once: the real map stays');
  const { context, page } = await openWindow(browser, { firstTileFails: true });

  await step('real map: one tile that fails does not bring the offline map', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    const map = page.locator('.map-canvas').first();
    // Every tile but the first has arrived when this many pictures are in the map.
    await map.locator('img.leaflet-tile-loaded').nth(5).waitFor();
    await sleep(500);
    check((await map.locator('canvas.leaflet-tile').count()) === 0, 'the offline map took over although the tile server answers');
    const credit = (await map.locator('.leaflet-control-attribution').innerText()).replace(/\s+/g, ' ').trim();
    check(/OpenStreetMap/.test(credit) && !/Offline map/.test(credit), `the credit line should be the tile server's, it reads "${credit}"`);
  });

  await context.close();
}

/** The credit line of the first map on the page, on one line. */
const creditOf = async (page) => (await page.locator('.map-canvas .leaflet-control-attribution').first().innerText()).replace(/\s+/g, ' ').trim();

/** Drag the first map on the page by so many pixels, the way a visitor would. */
async function dragMap(page, dx, dy) {
  const box = await page.locator('.map-canvas').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

/**
 * A tile server that goes away in the middle of a visit and comes back later,
 * as on a train: the visitor has the real map, loses the network, moves the
 * map, and must get the offline map in place of grey squares. When the tiles
 * can be had again the real map returns. The same when the tile server does
 * not refuse but simply stops answering. And a browser that still has a tile
 * or two from an earlier visit is no reason to keep the offline map away.
 *
 * The other way round, a single tile that is never answered is no reason to
 * give the real map up. With every connection gone, the data of the offline
 * map included, the tiles already on screen stay until there is something to
 * put in their place. And a try for the real tiles that fails is dropped
 * without anything breaking in the page.
 */
async function tilesCutVisit(browser) {
  console.log('With a tile server that goes away and comes back: the offline map stands in');
  // A window of its own, opened first and then left alone while the rest of this visit plays out: one of its tiles is
  // never answered. What it shows is looked at further down, once that tile has been silent for longer than the app waits.
  const patient = await openWindow(browser, { tileServer: { answers: (nth) => (nth === 7 ? 'nothing' : 'tile') } });
  const patientOpened = (async () => {
    await patient.page.goto(baseUrl);
    await waitForMap(patient.page);
    return Date.now();
  })();
  // If it fails to open, the step that looks at it says so.
  patientOpened.catch(() => {});

  const tileServer = { gives: 'tile', answers: () => tileServer.gives };
  const { context, page } = await openWindow(browser, { tileServer });
  const map = page.locator('.map-canvas').first();
  /** Waits for the offline map to be on show, drawn, with nothing of the real map left and its own credit line. */
  const offlineMapStandsIn = async (timeout) => {
    await map.locator('.leaflet-control-attribution', { hasText: 'Offline map' }).waitFor({ timeout });
    let view = null;
    for (const until = Date.now() + 15_000; Date.now() < until && !(view && view.drawn); await sleep(100)) view = await mapView(page);
    check(view && view.drawn, `the offline map was never drawn: ${JSON.stringify(view)}`);
    check((await map.locator('img.leaflet-tile').count()) === 0, 'tiles of the real map are still on the page, under or over the offline map');
    const credit = await creditOf(page);
    check(/^Offline map: street detail for .* \| \u00a9 OpenStreetMap contributors, Protomaps$/.test(credit), `the credit line should be the offline map's alone, it reads "${credit}"`);
  };

  await step('real map: it is on show while the tile server answers', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    await map.locator('img.leaflet-tile-loaded').nth(5).waitFor();
    check((await map.locator('canvas.leaflet-tile').count()) === 0, 'the offline map is on show although the tile server answers');
  });

  await step('real map: when the tile server goes away and the map is moved, the offline map takes over', page, async () => {
    tileServer.gives = 'error';
    // Far enough for a column of new tiles, near enough to stay among the streets of the opening city.
    await dragMap(page, -300, 0);
    await offlineMapStandsIn(5000);
    const share = await shareOfColours(page, STREET_COLOURS);
    check(share >= STREET_SHARE / 2, `expected the streets of the offline map where the real map was, but only ${(share * 100).toFixed(1)}% of the view has their colour`);
  });

  await step('real map: it comes back when the tile server does and the map is moved again', page, async () => {
    tileServer.gives = 'tile';
    // The app waits a little before it tries the tile server again, and tries when the map is moved: keep nudging it.
    let back = false;
    for (let nudges = 0; nudges < 40 && !back; nudges++) {
      await dragMap(page, nudges % 2 ? 30 : -30, 0);
      await sleep(700);
      back = (await map.locator('canvas.leaflet-tile').count()) === 0 && (await map.locator('img.leaflet-tile-loaded').count()) >= 6;
    }
    check(back, 'the real map did not come back within half a minute of the tile server answering again');
    const credit = await creditOf(page);
    check(/OpenStreetMap/.test(credit) && !/Offline map/.test(credit), `the credit line should be the tile server's again, it reads "${credit}"`);
    check((await map.locator('img.leaflet-tile:not(.leaflet-tile-loaded)').count()) === 0, 'the real map came back with tiles missing');
  });

  await step('real map: a tile server that stops answering altogether is not waited for long', page, async () => {
    // No tile and no failure either: a browser left to itself waits for minutes.
    tileServer.gives = 'nothing';
    // Down this time, to a row of tiles this visit has not asked for yet: the browser hands out the ones it has without asking again.
    await dragMap(page, 0, -300);
    await offlineMapStandsIn(25_000);
  });

  await context.close();

  // The window from the top of this visit. It is judged on its own, whatever became of the steps above.
  visitBroken = false;
  await step('real map: one tile that is never answered does not bring the offline map', patient.page, async () => {
    const since = await patientOpened;
    const patientMap = patient.page.locator('.map-canvas').first();
    // Longer than the app waits for a tile server that says nothing (SILENT_FOR_MS in src/lib/base-layer.ts).
    await sleep(Math.max(0, since + 12_000 - Date.now()));
    check((await patientMap.locator('canvas.leaflet-tile').count()) === 0, 'the offline map took over although every tile but one had arrived');
    const credit = (await patientMap.locator('.leaflet-control-attribution').innerText()).replace(/\s+/g, ' ').trim();
    check(/OpenStreetMap/.test(credit) && !/Offline map/.test(credit), `the credit line should be the tile server's, it reads "${credit}"`);
    const arrived = await patientMap.locator('img.leaflet-tile-loaded').count();
    const missing = await patientMap.locator('img.leaflet-tile:not(.leaflet-tile-loaded)').count();
    check(arrived >= 6 && missing === 1, `this step needs the real map with exactly one tile that never arrives; ${arrived} arrived and ${missing} did not`);
  });
  await patient.context.close();

  // Every connection goes at once, as in a tunnel: the tile server, and the app's own host with the data of the offline map.
  const tunnel = { gives: 'tile', answers: () => tunnel.gives, dataCanBeHad: true };
  const cutOff = await openWindow(browser, { tileServer: tunnel });
  await cutOff.context.route(/\.bin(\?|$)/, (route) => (tunnel.dataCanBeHad ? route.continue() : route.abort()));
  await step('real map: with every connection gone, the tiles on screen stay until the offline map has something to show', cutOff.page, async () => {
    const cutOffMap = cutOff.page.locator('.map-canvas').first();
    await cutOff.page.goto(baseUrl);
    await waitForMap(cutOff.page);
    await cutOffMap.locator('img.leaflet-tile-loaded').nth(5).waitFor();
    tunnel.gives = 'error';
    tunnel.dataCanBeHad = false;
    await dragMap(cutOff.page, -300, 0);
    await cutOffMap.locator('.leaflet-control-attribution', { hasText: 'Offline map' }).waitFor({ timeout: 5000 });
    await sleep(1000);
    check((await cutOffMap.locator('canvas.leaflet-tile-loaded').count()) === 0, 'the offline map drew tiles although its data could not be reached: this step needs it to have nothing');
    const left = await cutOffMap.locator('img.leaflet-tile-loaded').count();
    check(left >= 6, `${left} tiles of the real map are left on screen, and the offline map has nothing to put in their place`);
    // The app's own host answers again; the tile server does not. The offline map draws itself, and the real tiles make way.
    tunnel.dataCanBeHad = true;
    let view = null;
    for (const until = Date.now() + 15_000; Date.now() < until && !(view && view.drawn); await sleep(100)) view = await mapView(cutOff.page);
    check(view && view.drawn, `the offline map was never drawn once its data could be had again: ${JSON.stringify(view)}`);
    check((await cutOffMap.locator('img.leaflet-tile').count()) === 0, 'tiles of the real map are still on the page, under the offline map');
  });
  await cutOff.context.close();

  // Only the very first tile is answered, as when the browser has kept one from an earlier visit and the network is gone.
  const keptServer = { answers: (nth) => (nth === 1 ? 'tile' : 'error') };
  const kept = await openWindow(browser, { tileServer: keptServer });
  const keptMap = kept.page.locator('.map-canvas').first();
  await step('real map: one tile the browser still has does not keep the offline map away', kept.page, async () => {
    await kept.page.goto(baseUrl);
    await waitForMap(kept.page);
    await kept.page.locator('.map-canvas .leaflet-control-attribution', { hasText: 'Offline map' }).first().waitFor();
    let view = null;
    for (const until = Date.now() + 15_000; Date.now() < until && !(view && view.drawn); await sleep(100)) view = await mapView(kept.page);
    check(view && view.drawn, `the offline map was never drawn: ${JSON.stringify(view)}`);
  });

  /** What a browser does when it finds the network again. The app then tries the real tiles at once. */
  const networkIsBack = () => kept.page.evaluate(() => void window.dispatchEvent(new Event('online')));

  await step('real map: a try that comes back with one tile missing is dropped, and nothing breaks in the page', kept.page, async () => {
    const before = problems.length;
    let asked = 0;
    keptServer.answers = () => (++asked === 3 ? 'error' : 'tile');
    await networkIsBack();
    for (const until = Date.now() + 5000; Date.now() < until && asked < 4; await sleep(50));
    check(asked >= 4, `the real tiles should have been tried when the network came back; ${asked} were asked for`);
    await sleep(1000);
    check((await keptMap.locator('canvas.leaflet-tile').count()) > 0 && /Offline map/.test(await creditOf(kept.page)), 'the offline map should still stand in after a try that came back with a tile missing');
    const broke = problems.slice(before).filter((problem) => problem.startsWith('page error'));
    check(broke.length === 0, `giving up the try threw into the page: ${broke.join('; ')}`);
  });

  await step('real map: it comes back by itself when the browser finds the network again', kept.page, async () => {
    keptServer.answers = () => 'tile';
    await networkIsBack();
    let back = false;
    for (const until = Date.now() + 5000; Date.now() < until && !back; await sleep(100)) {
      back = (await keptMap.locator('canvas.leaflet-tile').count()) === 0 && (await keptMap.locator('img.leaflet-tile-loaded').count()) >= 6;
    }
    check(back, 'the real map did not come back although the tile server answers and the browser said the network was back');
    const credit = await creditOf(kept.page);
    check(/OpenStreetMap/.test(credit) && !/Offline map/.test(credit), `the credit line should be the tile server's again, it reads "${credit}"`);
  });
  await kept.context.close();
}

/** The demo cities as the server lists them: the offline map has to have the streets of each. */
function demoCities() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'config.ts'), 'utf8');
  const listed = /const DEMO_CITIES[^=]*=\s*\[([\s\S]*?)\];/.exec(source);
  const cities = [...(listed ? listed[1] : '').matchAll(/\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)',\s*lat:\s*(-?[\d.]+),\s*lng:\s*(-?[\d.]+)\s*\}/g)];
  return cities.map(([, id, name, lat, lng]) => ({ id, name, lat: Number(lat), lng: Number(lng) }));
}

/** The colours the offline map draws its streets in: their surface and their two edges (OFFLINE_MAP_COLOURS in src/lib/offline-map.ts). */
const STREET_COLOURS = [0xffffff, 0xdce3ef, 0xc8d3e6];
/** The least share of the middle of the view that streets take up in the centre of a city, at the zoom a jump ends on. Open sea or bare land has none. */
const STREET_SHARE = 0.04;
/** The colours the offline map fills plain ground with: land, water, green and built-up land (OFFLINE_MAP_COLOURS). Everything else is a line or a name. */
const PLAIN_COLOURS = [0xeef2f9, 0xc4e1ff, 0xd6ecdf, 0xe6ebf5];
/**
 * The least share of the view around the centre of a city that is lines and names where every street is drawn, from as far
 * out as a phone shows a whole city. With all streets it is well over half; with the main roads alone, between a quarter and a half.
 */
const ALL_STREETS_SHARE = 0.5;
/** A phone held upright. */
const PHONE = { width: 390, height: 844 };
/** The colour of water on the offline map (OFFLINE_MAP_COLOURS.water). */
const WATER_COLOUR = 0xc4e1ff;
/** The colour of plain land on the offline map (OFFLINE_MAP_COLOURS.land). */
const LAND_COLOUR = 0xeef2f9;
/**
 * Places around each demo city whose kind nobody argues about, as [latitude, longitude], read off the real
 * map: open water, and dry land. A map that is shifted by a few streets, turned or mirrored shows land where
 * one of these says water, or the other way round.
 */
const KNOWN_PLACES = {
  // The mouth of the Hudson off Battery Park City and the East River off Stuyvesant Cove; the Empire State Building and Hoboken.
  'new-york': { water: [[40.706, -74.028], [40.73, -73.968]], land: [[40.748, -73.986], [40.745, -74.03]] },
  // The lake between Enge and Seefeld; Aussersihl and the slope of the Uetliberg.
  zurich: { water: [[47.36, 8.542]], land: [[47.378, 8.53], [47.36, 8.502]] },
  // The Spree between Oberbaumbrücke and Elsenbrücke; Alexanderplatz and Schöneberg.
  berlin: { water: [[52.4978, 13.456]], land: [[52.5219, 13.4132], [52.5005, 13.362]] },
  // The Thames between Hungerford Bridge and Waterloo Bridge; Clerkenwell and St James's.
  london: { water: [[51.5074, -0.1187]], land: [[51.52, -0.105], [51.508, -0.132]] },
};
/** The longest single stretch of work the offline map may keep the page busy with. Well below this it feels smooth; a frozen page is far above it. */
const BUSY_MS = 250;

/**
 * Where the map in the page is looking: Leaflet writes the centre and the zoom
 * of the view onto a hidden element once a move has ended (to six digits, which
 * is some tens of metres). Also says whether every tile of the map has been drawn.
 */
function mapView(scope) {
  return scope.evaluate(() => {
    const map = document.querySelector('.map-canvas');
    const proxy = map?.querySelector('.leaflet-proxy');
    const found = /translate3d\(([-+\d.e]+)px, ([-+\d.e]+)px, 0(?:px)?\) scale\(([-+\d.e]+)\)/.exec(proxy?.style.transform ?? '');
    if (!found) return null;
    const zoom = Math.log2(Number(found[3])) + 1;
    const world = 256 * 2 ** zoom;
    const tiles = [...map.querySelectorAll('canvas.leaflet-tile')];
    return {
      zoom,
      lng: (Number(found[1]) / world) * 360 - 180,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * Number(found[2])) / world))) * 180) / Math.PI,
      drawn: tiles.length > 0 && tiles.every((tile) => tile.classList.contains('leaflet-tile-loaded')),
    };
  });
}

/**
 * How much of a square of 320 pixels is in one of the given colours, from 0 to 1: the square in the middle of the
 * map, or the one around a place on Earth given as [latitude, longitude], wherever on the map that place is.
 */
function shareOfColours(scope, colours, place = null) {
  return scope.evaluate(({ wanted, place }) => {
    const map = document.querySelector('.map-canvas');
    const view = map.getBoundingClientRect();
    let x = view.left + view.width / 2;
    let y = view.top + view.height / 2;
    if (place) {
      // A place is as far from the middle of the map as it is from the middle of the view on the map of the whole world.
      const found = /translate3d\(([-+\d.e]+)px, ([-+\d.e]+)px, 0(?:px)?\) scale\(([-+\d.e]+)\)/.exec(map.querySelector('.leaflet-proxy')?.style.transform ?? '');
      if (!found) return 0;
      const world = 512 * Number(found[3]);
      x += ((place[1] + 180) / 360) * world - Number(found[1]);
      y += ((1 - Math.asinh(Math.tan((place[0] * Math.PI) / 180)) / Math.PI) / 2) * world - Number(found[2]);
    }
    const middle = { left: x - 160, top: y - 160, right: x + 160, bottom: y + 160 };
    let all = 0;
    let matching = 0;
    for (const tile of map.querySelectorAll('canvas.leaflet-tile')) {
      const box = tile.getBoundingClientRect();
      // Tiles of the zoom before linger for a moment, stretched; only the ones at their own size count.
      if (Math.abs(box.width - 256) > 1) continue;
      const left = Math.max(box.left, middle.left);
      const top = Math.max(box.top, middle.top);
      const right = Math.min(box.right, middle.right);
      const bottom = Math.min(box.bottom, middle.bottom);
      if (right - left < 1 || bottom - top < 1) continue;
      const scale = tile.width / box.width;
      const pixels = tile.getContext('2d').getImageData(Math.round((left - box.left) * scale), Math.round((top - box.top) * scale), Math.round((right - left) * scale), Math.round((bottom - top) * scale)).data;
      for (let i = 0; i < pixels.length; i += 4) {
        all++;
        if (wanted.includes((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])) matching++;
      }
    }
    return all ? matching / all : 0;
  }, { wanted: colours, place });
}

/**
 * For each of some places on Earth, as [latitude, longitude]: how much of a small square around it (15 pixels
 * across) the map draws in one colour, from 0 to 1. Null for a place whose tile has not been drawn yet.
 */
function shareOfColourAround(scope, colour, places) {
  return scope.evaluate(
    ({ wanted, spots }) => {
      const map = document.querySelector('.map-canvas');
      const found = /translate3d\(([-+\d.e]+)px, ([-+\d.e]+)px, 0(?:px)?\) scale\(([-+\d.e]+)\)/.exec(map.querySelector('.leaflet-proxy')?.style.transform ?? '');
      if (!found) return spots.map(() => null);
      const world = 512 * Number(found[3]);
      const view = map.getBoundingClientRect();
      // Tiles of the zoom before linger for a moment, stretched; only finished ones at their own size count.
      const tiles = [...map.querySelectorAll('canvas.leaflet-tile-loaded')].map((tile) => ({ tile, box: tile.getBoundingClientRect() })).filter(({ box }) => Math.abs(box.width - 256) <= 1);
      return spots.map(([lat, lng]) => {
        // A place is as far from the middle of the map as it is from the middle of the view on the map of the whole world.
        const x = view.left + view.width / 2 + ((lng + 180) / 360) * world - Number(found[1]);
        const y = view.top + view.height / 2 + ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world - Number(found[2]);
        let all = 0;
        let matching = 0;
        for (const { tile, box } of tiles) {
          const left = Math.max(box.left, x - 7.5);
          const top = Math.max(box.top, y - 7.5);
          const right = Math.min(box.right, x + 7.5);
          const bottom = Math.min(box.bottom, y + 7.5);
          if (right - left < 1 || bottom - top < 1) continue;
          const scale = tile.width / box.width;
          const pixels = tile.getContext('2d').getImageData(Math.round((left - box.left) * scale), Math.round((top - box.top) * scale), Math.round((right - left) * scale), Math.round((bottom - top) * scale)).data;
          for (let i = 0; i < pixels.length; i += 4) {
            all++;
            if (((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]) === wanted) matching++;
          }
        }
        return all ? matching / all : null;
      });
    },
    { wanted: colour, spots: places },
  );
}

/**
 * No map tiles at all, as when the page is opened offline: the demo draws its
 * own map, from real map data it carries with it. That map has to say where
 * its data comes from, show the streets of every demo city, and never freeze
 * the page, however far the view jumps or zooms.
 */
async function offlineMapVisit(browser) {
  console.log('Without a tile server: the offline map');
  const { context, page } = await openWindow(browser, { tilesUnreachable: true });
  // Every stretch of work that kept the page busy for longer than a blink is written down, to be looked at after each step.
  await context.addInitScript(() => {
    window.busyStretches = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.busyStretches.push(Math.round(entry.duration));
    }).observe({ entryTypes: ['longtask'] });
  });
  const longestBusy = () =>
    page.evaluate(() => {
      const longest = Math.max(0, ...window.busyStretches);
      window.busyStretches = [];
      return longest;
    });
  const cities = demoCities();
  const jump = page.getByLabel('Jump to a demo city');
  const credit = page.locator('.map-canvas .leaflet-control-attribution').first();

  await step('offline map: it takes over when tiles cannot load, and says where its data comes from', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    await credit.filter({ hasText: 'Offline map' }).waitFor();
    check(cities.length >= 2, 'expected several demo cities in server/config.ts');
    const names = cities.map((city) => city.name);
    const wanted = `Offline map: street detail for ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} | \u00a9 OpenStreetMap contributors, Protomaps`;
    const shown = (await credit.innerText()).replace(/\s+/g, ' ').trim();
    check(shown === wanted, `the credit line should read "${wanted}", it reads "${shown}"`);
    const link = credit.getByRole('link', { name: 'OpenStreetMap contributors' });
    check((await link.getAttribute('href')) === 'https://www.openstreetmap.org/copyright', 'the credit for OpenStreetMap should link to its copyright page');
    // The map this one replaced was made up, and said so. Nothing of that may be left: not on the page, not in its scripts.
    const everything = await page.evaluate(async () => {
      const scripts = await Promise.all([...document.scripts].filter((script) => script.src).map((script) => fetch(script.src).then((res) => res.text())));
      return [document.documentElement.outerHTML, document.body.innerText, ...scripts].join('\n');
    });
    check(!/sketch map|not real streets/i.test(everything), 'the page still speaks of a sketch map');
    // Starting the demo is heavy work of its own; from here on it is the map that is being watched.
    await longestBusy();
  });

  await step('offline map: jumping between the demo cities keeps the page answering', page, async () => {
    // The last entry of the picker is the whole world: that is the globe, which has steps of its own below.
    const offered = (await jump.locator('option:not([disabled])').evaluateAll((options) => options.map((option) => option.value))).filter((value) => value !== WHOLE_WORLD);
    check(offered.length >= 2, 'expected several demo cities to jump between');
    // Round the world and back home, so every leg is flown, the long ones included.
    for (const city of [...offered, offered[0]]) {
      await staysResponsive(page, `jumping to ${city}`, () => jump.selectOption(city), 2500);
      const busy = await longestBusy();
      check(busy <= BUSY_MS, `the page was busy for ${busy} ms in one go while jumping to ${city}`);
    }
  });

  /**
   * Jumps to a demo city and waits for the map to come to rest there. A jump shows the city whole, with all of its
   * sample activities: from the zoom at which streets are read best (14), or one step further out where the
   * window is too small for that. So the view ends near the centre, not on it.
   */
  const jumpTo = async (city, zooms = [13, 14]) => {
    await jump.selectOption(city.id);
    let view = null;
    let before = null;
    let rested = false;
    const there = (v) => v && v.drawn && zooms.some((zoom) => Math.abs(v.zoom - zoom) < 0.01) && Math.abs(v.lat - city.lat) < 0.03 && Math.abs(v.lng - city.lng) < 0.05;
    for (const until = Date.now() + 15_000; Date.now() < until && !rested; await sleep(150)) {
      view = await mapView(page);
      // At rest: complete, and where it was a moment ago.
      rested = Boolean(there(view) && before && view.lat === before.lat && view.lng === before.lng && view.zoom === before.zoom);
      before = view;
    }
    check(rested, `the map never came to rest on ${city.name}: ${JSON.stringify(view)}`);
    return view;
  };
  /** Presses the zoom buttons until the map is at a zoom, and waits for it to be drawn there. */
  const zoomTo = async (zoom, city) => {
    let view = await mapView(page);
    const done = () => view && view.drawn && Math.abs(view.zoom - zoom) < 0.01;
    for (const until = Date.now() + 15_000; Date.now() < until && !done(); await sleep(150)) {
      if (view && Math.abs(view.zoom - Math.round(view.zoom)) < 0.01 && Math.round(view.zoom) !== zoom) {
        await page.locator(view.zoom < zoom ? '.leaflet-control-zoom-in' : '.leaflet-control-zoom-out').click();
        await sleep(400);
      }
      view = await mapView(page);
    }
    check(done(), `the map of ${city.name} never came to rest at zoom ${zoom}: ${JSON.stringify(view)}`);
  };

  await step('offline map: a jump to a demo city shows the city, from close enough to read its streets', page, async () => {
    for (const city of cities) {
      const view = await jumpTo(city);
      // Every sample place is within 3.5 km of the centre, so the middle of them all is closer to it than that.
      const km = Math.hypot((view.lat - city.lat) * 111.32, (view.lng - city.lng) * 111.32 * Math.cos((city.lat * Math.PI) / 180));
      check(km <= 2.5, `the jump to ${city.name} ended ${km.toFixed(1)} km from its centre`);
      const share = await shareOfColours(page, STREET_COLOURS, [city.lat, city.lng]);
      check(share >= STREET_SHARE / 2, `expected streets on the map the jump to ${city.name} ends on, but only ${(share * 100).toFixed(1)}% around its centre has their colour`);
    }
    await longestBusy();
  });

  await step('offline map: on a phone a jump shows every pin of the city, from one step further out and still with its streets', page, async () => {
    // A phone is narrower than most of the cities are wide at zoom 13, so there the jump ends on 12. The offline map has to draw streets from there on.
    await page.setViewportSize(PHONE);
    try {
      for (const city of cities) {
        const view = await jumpTo(city, [12, 13, 14]);
        // The pins come a moment after the map has landed: wait for those of this city.
        let seen = await pinsOnMap(page);
        for (const until = Date.now() + 10_000; Date.now() < until && (seen.count < 20 || seen.hidden.length > 0); await sleep(150)) seen = await pinsOnMap(page);
        // On a phone some of them stand too close together for a mark each and share a number: counted is what the marks stand for.
        check(seen.count >= 20 && new Set(seen.ids).size === seen.count, `after the jump to ${city.name} the marks on the map of a phone stand for ${seen.count} activities, ${new Set(seen.ids).size} different ones`);
        check(seen.stacked.length === 0, `after the jump to ${city.name} on a phone (zoom ${view.zoom}) marks lie on each other: ${seen.stacked.join('; ')}`);
        check(seen.hidden.length === 0, `after the jump to ${city.name} on a phone (zoom ${view.zoom}): ${seen.hidden.join('; ')}`);
        const lines = 1 - (await shareOfColours(page, PLAIN_COLOURS, [city.lat, city.lng]));
        check(lines >= ALL_STREETS_SHARE, `expected every street of ${city.name} on the map a phone lands on (zoom ${view.zoom}), but only ${(lines * 100).toFixed(0)}% around its centre is lines and names`);
        const busy = await longestBusy();
        check(busy <= BUSY_MS, `the page was busy for ${busy} ms in one go while a phone jumped to ${city.name}`);
      }
    } finally {
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  await step('offline map: every demo city has its real streets at the centre', page, async () => {
    for (const city of cities) {
      await jumpTo(city);
      await zoomTo(14, city);
      const share = await shareOfColours(page, STREET_COLOURS, [city.lat, city.lng]);
      check(share >= STREET_SHARE, `expected streets in the centre of ${city.name}, but only ${(share * 100).toFixed(1)}% of it has their colour`);
    }
    await longestBusy();
  });

  await step('offline map: around every demo city the water is where it really is', page, async () => {
    for (const city of cities) {
      const known = KNOWN_PLACES[city.id];
      check(known, `this check knows no places to look at around ${city.name}: add some to KNOWN_PLACES`);
      // From one step further out than streets are read best, so that the river or the lake is in the picture; the streets are still drawn there.
      let view = await jumpTo(city);
      await zoomTo(13, city);
      const settledAt = (zoom) => view && view.drawn && Math.abs(view.zoom - zoom) < 0.01;
      // The view is there at once, its tiles a moment later: wait until every place to look at has been drawn.
      let water = [];
      let land = [];
      const allDrawn = () => settledAt(13) && water.length > 0 && [...water, ...land].every((share) => share !== null);
      for (const until = Date.now() + 15_000; Date.now() < until && !allDrawn(); await sleep(100)) {
        view = await mapView(page);
        water = await shareOfColourAround(page, WATER_COLOUR, known.water);
        land = await shareOfColourAround(page, WATER_COLOUR, known.land);
      }
      check(settledAt(13), `the map of ${city.name} never came to rest one zoom further out: ${JSON.stringify(view)}`);
      known.water.forEach((place, n) => check(water[n] !== null && water[n] >= 0.6, `expected water at ${place.join(', ')} near ${city.name}, the map has ${water[n] === null ? 'nothing drawn' : `${(water[n] * 100).toFixed(0)}% water`} there`));
      known.land.forEach((place, n) => check(land[n] !== null && land[n] <= 0.1, `expected dry land at ${place.join(', ')} near ${city.name}, the map has ${land[n] === null ? 'nothing drawn' : `${(land[n] * 100).toFixed(0)}% water`} there`));
    }
    await longestBusy();
  });

  const globeUp = () => page.locator('.explore__map .globe:not(.is-leaving)').count();

  await step('offline map: zooming all the way out keeps the page answering, through the hand-over to the globe and on to the whole Earth', page, async () => {
    // The zoom-out button of the flat map as far as the flat map goes, then the one of the globe that takes over from it.
    const zoomOut = () => page.locator('.explore__map .globe:not(.is-leaving) .globe__zoomout, .explore__map .map-canvas:not(.is-under-globe) .leaflet-control-zoom-out').first();
    const ranOut = () => zoomOut().evaluate((button) => button.classList.contains('leaflet-disabled') || button.getAttribute('aria-disabled') === 'true');
    const box = (await flatNow(page)).box;
    const floor = flatFromFor(box.width, box.height);
    let clicks = 0;
    let onFlat = 0;
    while (!(await ranOut())) {
      check(++clicks <= 25, 'the zoom-out buttons never ran out');
      if (!(await globeUp())) {
        onFlat = clicks;
        const flat = await flatNow(page);
        check(flat.zoom > floor - 0.01, `the flat map is at zoom ${flat.zoom}: below zoom ${floor} the globe should have taken over`);
        if (Math.abs(flat.zoom - floor) < 0.01) {
          // The furthest the flat map goes. From this far away there is no street to be seen anywhere: the same count that found them in the cities finds none.
          let view = null;
          for (const until = Date.now() + 15_000; Date.now() < until && !(view && view.drawn); await sleep(100)) view = await mapView(page);
          const share = await shareOfColours(page, STREET_COLOURS);
          check(share < STREET_SHARE / 4, `expected no streets on the map of a continent, but ${(share * 100).toFixed(1)}% of it has their colour`);
        }
      }
      await staysResponsive(page, `zooming out ${clicks} times`, () => zoomOut().click(), 700);
      const busy = await longestBusy();
      check(busy <= BUSY_MS, `the page was busy for ${busy} ms in one go while zooming out ${clicks} times`);
    }
    check(clicks >= 8, `expected to zoom out at least 8 times from the opening view, managed ${clicks}`);
    check(onFlat >= 6 && clicks - onFlat >= 2, `expected the flat map to take most of the way out and the globe the rest, it was ${onFlat} and ${clicks - onFlat} presses`);
    // As far out as it goes: the whole Earth, drawn from the map of the world that came with the app.
    const view = await globeAtRest(page);
    const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
    check(Math.abs(view.radius - whole) < 1.5, `as far out as it goes the globe has a radius of ${view.radius} px, the whole Earth on this map is ${whole.toFixed(1)}`);
    const ground = await groundAgrees(page, view);
    check(ground.wrong.length === 0 && ground.land >= 1 && ground.water >= 1, `the globe should show the Earth (${ground.land} places on land and ${ground.water} at sea were looked at): ${ground.wrong.join('; ')}`);
    check(view.marks.some((mark) => mark.shows), 'no activity is marked on the side of the globe that faces');
    check(/Natural Earth/.test(await page.locator('.globe__credit').innerText()), 'the globe does not say where its map of the world comes from');
  });

  await step('offline map: "Take me there" brings the pins back', page, async () => {
    // The globe is turned to the far south of the Pacific, where nothing is on, and zoomed in there until the flat
    // map takes over and then until no pin is left in view: the list offers the way to the nearest place then.
    await page.locator('.explore__map .globe').focus();
    const south = (view) => view.lat < -52 && view.lat > -66;
    const west = (view) => view.lng < -105 && view.lng > -150;
    let view = await globeAtRest(page);
    for (let presses = 0; presses < 40 && !(south(view) && west(view)); presses++) {
      await page.keyboard.press(!south(view) ? (view.lat > -59 ? 'ArrowDown' : 'ArrowUp') : view.lng > -127 ? 'ArrowLeft' : 'ArrowRight');
      await sleep(80);
      view = await globeAtRest(page);
    }
    check(south(view) && west(view), `the arrow keys never brought the globe over the South Pacific: it looks at ${view.lat}, ${view.lng}`);
    for (let presses = 0; await globeUp(); presses++) {
      check(presses < 10, 'the plus key never brought the flat map back');
      await staysResponsive(page, 'zooming the globe in', () => page.keyboard.press('='), 500);
    }
    const flat = await flatAtRest(page);
    check(Math.abs(flat.lat - view.lat) < 2 && Math.abs(flat.lng - view.lng) < 2, `the flat map took over at ${flat.lat.toFixed(1)}, ${flat.lng.toFixed(1)}, the globe was looking at ${view.lat}, ${view.lng}`);
    // From where the flat map takes over, half an ocean is in view and with it the nearest coasts. Closer in there is only water.
    const takeMeThere = page.getByRole('button', { name: 'Take me there' });
    const zoomIn = page.locator('.explore__map .leaflet-control-zoom-in');
    for (let presses = 0; !(await takeMeThere.isVisible()); presses++) {
      check(presses < 6, 'zooming in on the far south of the Pacific never emptied the map');
      await staysResponsive(page, 'zooming the flat map in', () => zoomIn.click(), 500);
      await flatAtRest(page);
      await sleep(700);
    }
    check((await pinsInView(page)) === 0, 'there are pins in the far south of the Pacific');
    const line = (await page.locator('.explore__list .empty p').first().textContent()).trim();
    check(/^\d+ activities elsewhere, the nearest [\d,]+ km from here\.$/.test(line), `the list should say how far the nearest activities are, it says "${line}"`);
    await staysResponsive(page, 'pressing "Take me there"', () => takeMeThere.click(), 2500);
    await page.locator('.acard').first().waitFor();
    // "There" is the nearest place with something on, seen from close up, with its pins on the map again.
    const there = await flatAtRest(page);
    const back = await pinsInView(page);
    check(there.zoom >= 10 && back >= 1, `"Take me there" should end close to the nearest activities, it ended on zoom ${there.zoom} with marks for ${back} activities in view`);
    const busy = await longestBusy();
    check(busy <= BUSY_MS, `the page was busy for ${busy} ms in one go on the way back to the activities`);
  });

  await step('offline map: zooming all the way in keeps the page answering, from the whole Earth through the hand-over down to the streets', page, async () => {
    const zoomIn = () => page.locator('.explore__map .globe:not(.is-leaving) .globe__zoomin, .explore__map .map-canvas:not(.is-under-globe) .leaflet-control-zoom-in').first();
    await page.locator('.citypick select').selectOption(WHOLE_WORLD);
    await globeAtRest(page);
    await longestBusy();
    let clicks = 0;
    let onGlobe = 0;
    while (!(await zoomIn().evaluate((button) => button.classList.contains('leaflet-disabled')))) {
      check(++clicks <= 30, 'the zoom-in buttons never ran out');
      if (await globeUp()) onGlobe = clicks;
      await staysResponsive(page, `zooming in ${clicks} times`, () => zoomIn().click(), 500);
      const busy = await longestBusy();
      check(busy <= BUSY_MS, `the page was busy for ${busy} ms in one go while zooming in ${clicks} times`);
    }
    check(onGlobe >= 2, `expected the globe to take the first presses on the way in, it took ${onGlobe}`);
    check((await globeNow(page)) === null, 'the globe is still up after zooming all the way in');
    const view = await mapView(page);
    check(view && view.zoom >= 18, `expected to get as close as zoom 18, got to ${view && view.zoom}`);
  });

  if (singleFileUrl) {
    await step('offline map: the one-file demo has the map inside it, also in a sandboxed frame', page, async () => {
      const asked = [];
      page.on('request', (request) => asked.push(request.url()));
      // No allow-same-origin, as on the hosts that show the file in a frame: nothing can be fetched or stored in there.
      await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts" src="${singleFileUrl}" style="border:0;width:100vw;height:100vh"></iframe>`);
      const app = page.frameLocator('iframe');
      await waitForMap(app);
      await app.locator('.map-canvas .leaflet-control-attribution', { hasText: 'Offline map' }).first().waitFor();
      const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
      // The opening view is the first demo city: the streets of its centre have to turn up without one request for map data.
      let share = 0;
      for (const until = Date.now() + 15_000; Date.now() < until && share < STREET_SHARE; await sleep(100)) {
        const view = await mapView(frame);
        share = view && view.drawn ? await shareOfColours(frame, STREET_COLOURS, [cities[0].lat, cities[0].lng]) : 0;
      }
      check(share >= STREET_SHARE, `expected streets on the opening view of the one-file demo, but only ${(share * 100).toFixed(1)}% of it has their colour`);
      const fetched = asked.filter((url) => url !== singleFileUrl && !/^(data|blob|about):/.test(url) && !OUTSIDE_WORLD.test(new URL(url).hostname));
      check(fetched.length === 0, `the one-file demo should need nothing but itself, it asked for ${fetched.join(', ')}`);
    });

    await step('the one-file demo knows which country a pin is in: Zürich is priced in francs, with nothing to ask', page, async () => {
      // The outlines of the countries travel inside the file. In the frame of the step above nothing else can be reached.
      const app = page.frameLocator('iframe');
      await app.locator('.citypick select').selectOption('zurich');
      const inFrancs = (prices) => prices.length >= 5 && prices.every((price) => /^CHF\s\d+(\.\d\d)?$/.test(price));
      let prices = [];
      for (const until = Date.now() + 20_000; Date.now() < until && !inFrancs(prices); await sleep(200)) {
        prices = (await app.locator('.explore__map .pin__price').allTextContents()).map((price) => price.trim()).filter((price) => price !== 'Free');
      }
      check(inFrancs(prices), `the pins of Zürich should be priced in francs, the map has ${prices.join(', ') || 'none'}`);
    });

    await step('globe: the one-file demo has the Earth inside it, also in a sandboxed frame, and asks for nothing to draw it', page, async () => {
      // The frame of the step before: nothing can be fetched or stored in there, and the tiles of the real map are out of reach.
      const asked = [];
      page.on('request', (request) => asked.push(request.url()));
      const app = page.frameLocator('iframe');
      await app.locator('.citypick select').selectOption(WHOLE_WORLD);
      const view = await globeAtRest(app);
      const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
      check(Math.abs(view.radius - whole) < 1.5, `"The whole world" shows a globe with a radius of ${view.radius} px, the whole Earth in this frame is ${whole.toFixed(1)}`);
      const ground = await groundAgrees(app, view);
      check(ground.wrong.length === 0 && ground.land >= 1 && ground.water >= 1, `the globe in the frame should show the Earth (${ground.land} places on land and ${ground.water} at sea were looked at): ${ground.wrong.join('; ')}`);
      check(view.marks.some((mark) => mark.shows), 'no activity is marked on the side of the globe that faces');
      await app.locator('.listhead h1', { hasText: /^\d+ activit(y|ies) around the world$/ }).waitFor();
      // The keyboard turns it in there too, and zooming in brings the flat map back.
      await app.locator('.explore__map .globe').focus();
      await page.keyboard.press('ArrowRight');
      await sleep(100);
      const turned = await globeAtRest(app);
      check(turned.lng !== view.lng, 'the right arrow did not turn the globe in the frame');
      for (let presses = 0; await app.locator('.explore__map .globe:not(.is-leaving)').count(); presses++) {
        check(presses < 10, 'the plus key never brought the flat map back in the frame');
        await page.keyboard.press('=');
        await sleep(450);
      }
      const flat = await flatAtRest(app);
      check(Math.abs(flat.zoom - turned.flatFrom) < 0.01, `in the frame the flat map took over at zoom ${flat.zoom}, it should at ${turned.flatFrom}`);
      const fetched = asked.filter((url) => url !== singleFileUrl && !/^(data|blob|about):/.test(url) && !OUTSIDE_WORLD.test(new URL(url).hostname));
      check(fetched.length === 0, `the globe of the one-file demo should need nothing but the file, it asked for ${fetched.join(', ')}`);
    });
  }

  await context.close();
}

/**
 * The data of the offline map has trouble on the way. The file with the
 * streets of the opening city fails the first time it is asked for, and takes
 * its time the second: the map has to show what it has in the meantime, ask
 * again by itself, and draw the streets when they arrive, with nobody touching
 * it. Then a file arrives cut in half, which used to freeze the page for good.
 * And a file that is merely slow arrives at the worst moment: just after the
 * tiles have stopped waiting for it.
 */
async function mapDataHiccupVisit(browser) {
  console.log('With map data that fails on the way: the offline map recovers');
  const [city] = demoCities();
  /** A window without a tile server, in which the first answer for one data file is ours to decide. How often the file was asked for is counted. */
  const openWith = async (file, firstAnswer) => {
    const opened = await openWindow(browser, { tilesUnreachable: true });
    const state = { asked: 0, held: null };
    await opened.context.route(new RegExp(`/${file}-[^/]*\\.bin(\\?|$)`), async (route) => {
      if (++state.asked === 1) return firstAnswer(route);
      // The second answer is kept back until the visit lets it go, so that there is time to look at the map without the file.
      await new Promise((release) => (state.held = release));
      return route.continue();
    });
    return { ...opened, state };
  };
  const letGoWhenAsked = async (state, what) => {
    for (const until = Date.now() + 15_000; Date.now() < until && !state.held; await sleep(100));
    check(state.held, `${what} was asked for ${state.asked} time(s): it should have been asked for again without anybody touching the map`);
    state.held();
  };

  {
    const { context, page, state } = await openWith(city.id, (route) => route.abort());
    await step('offline map: while the streets of a city fail to load, the map shows what it has', page, async () => {
      await page.goto(baseUrl);
      await waitForMap(page);
      let view = null;
      for (const until = Date.now() + 15_000; Date.now() < until && !(view && view.drawn); await sleep(100)) view = await mapView(page);
      check(view && view.drawn, `the map was never drawn without the streets of ${city.name}: ${JSON.stringify(view)}`);
      const streets = await shareOfColours(page, STREET_COLOURS, [city.lat, city.lng]);
      check(streets < STREET_SHARE / 4, `expected no streets while their file has not arrived, but ${(streets * 100).toFixed(1)}% of the centre has their colour`);
      // What it has is the map of the whole world, which up close is plain land and water.
      const coarse = await shareOfColours(page, [LAND_COLOUR, WATER_COLOUR], [city.lat, city.lng]);
      check(coarse > 0.9, `expected the coarse map of the world in the meantime, but only ${(coarse * 100).toFixed(0)}% of the centre is land or water`);
    });
    await step('offline map: the file is asked for again, and the streets are drawn when it arrives, with nobody touching the map', page, async () => {
      await letGoWhenAsked(state, `the file of ${city.name}`);
      let share = 0;
      for (const until = Date.now() + 15_000; Date.now() < until && share < STREET_SHARE; await sleep(100)) share = await shareOfColours(page, STREET_COLOURS, [city.lat, city.lng]);
      check(share >= STREET_SHARE, `expected the streets of ${city.name} once their file had arrived, but only ${(share * 100).toFixed(1)}% of the centre has their colour`);
    });
    await context.close();
  }

  {
    const cutInHalf = async (route) => {
      const whole = await (await route.fetch()).body();
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: whole.subarray(0, whole.length >> 1) });
    };
    const { context, page, state } = await openWith('world', cutInHalf);
    await step('offline map: a data file that arrives cut in half does not freeze the page', page, async () => {
      await page.goto(baseUrl);
      await waitForMap(page);
      await page.locator('.map-canvas .leaflet-control-attribution', { hasText: 'Offline map' }).first().waitFor();
      for (const until = Date.now() + 15_000; Date.now() < until && !state.asked; await sleep(50));
      check(state.asked, 'the map of the world was never asked for');
      await staysResponsive(page, 'reading a map file that was cut in half', () => sleep(200), 3000);
    });
    await step('offline map: the file is asked for again, and the world is drawn from the whole one', page, async () => {
      await letGoWhenAsked(state, 'the file of the world');
      // From far enough out that only the map of the world has anything to show.
      const zoomOut = page.locator('.leaflet-control-zoom-out');
      for (let clicks = 0; clicks < 9; clicks++) {
        await zoomOut.click();
        await sleep(350);
      }
      let land = 0;
      for (const until = Date.now() + 15_000; Date.now() < until && land < 0.1; await sleep(100)) land = await shareOfColours(page, [LAND_COLOUR]);
      check(land >= 0.1, `expected the land around ${city.name} on the map of the world, but only ${(land * 100).toFixed(1)}% of the view has its colour`);
    });
    await context.close();
  }

  {
    // The streets arrive a moment after the tiles have stopped waiting for them, while the first tile is still being
    // worked on. Left to itself that moment is some tens of milliseconds wide. Here the turns in which the offline
    // map draws are spaced out, so that the file always arrives between two turns of one tile: the map asks for its
    // next turn by posting itself the number 0 (pumpSoon in src/lib/offline-map.ts), and that message is held back.
    const { context, page } = await openWindow(browser, { tilesUnreachable: true });
    await context.addInitScript(() => {
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (message, ...rest) {
        if (message === 0) setTimeout(() => post.call(this, message, ...rest), 100);
        else post.call(this, message, ...rest);
      };
    });
    await context.route(new RegExp(`/${city.id}-[^/]*\\.bin(\\?|$)`), async (route) => {
      // A little longer than tiles wait for a file (PATIENCE_MS in src/lib/offline-map.ts).
      await sleep(2200);
      return route.continue().catch(() => {});
    });
    await step('offline map: a file that arrives while a tile is being worked on still gets onto that tile', page, async () => {
      await page.goto(baseUrl);
      await waitForMap(page);
      let middle = { tiles: 0, bare: -1 };
      for (const until = Date.now() + 20_000; Date.now() < until && (middle.bare !== 0 || !middle.tiles); await sleep(200)) middle = await middleTilesWithoutStreets(page);
      check(middle.tiles > 0 && middle.bare === 0, `${middle.bare} of the ${middle.tiles} tiles in the middle of ${city.name} were left without streets after their file had arrived`);
    });
    await context.close();
  }
}

/**
 * Of the tiles of the offline map that reach into the middle of the map (a square of 320 pixels), how many are
 * drawn, and how many of those show no streets at all. In the middle of a demo city every tile has some.
 */
function middleTilesWithoutStreets(scope) {
  return scope.evaluate((wanted) => {
    const map = document.querySelector('.map-canvas');
    const view = map.getBoundingClientRect();
    const x = view.left + view.width / 2;
    const y = view.top + view.height / 2;
    const found = { tiles: 0, bare: 0 };
    for (const tile of map.querySelectorAll('canvas.leaflet-tile-loaded')) {
      const box = tile.getBoundingClientRect();
      if (Math.abs(box.width - 256) > 1 || box.right < x - 160 || box.left > x + 160 || box.bottom < y - 160 || box.top > y + 160) continue;
      const pixels = tile.getContext('2d').getImageData(0, 0, tile.width, tile.height).data;
      let streets = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (wanted.includes((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])) streets++;
      }
      found.tiles++;
      // Fewer than one pixel in two hundred: a stray white dot is not a street.
      if (streets * 200 < pixels.length / 4) found.bare++;
    }
    return found;
  }, STREET_COLOURS);
}

/**
 * Runs in a page before its own scripts: from then on IndexedDB takes `delay`
 * ms longer to open, as on a busy disk. `window.storageAnswered` says when it
 * finally has.
 */
function slowStorage(delay) {
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (...args) {
    const real = open.apply(this, args);
    const late = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    real.onupgradeneeded = (event) => {
      late.result = real.result;
      late.onupgradeneeded?.(event);
    };
    real.onsuccess = (event) =>
      setTimeout(() => {
        late.result = real.result;
        late.onsuccess?.(event);
        window.storageAnswered = true;
      }, delay);
    real.onerror = (event) => {
      late.error = real.error;
      late.onerror?.(event);
    };
    return late;
  };
}

/**
 * Who the demo guide says the visitor is. With `become` ("first" or "last"),
 * the visitor first becomes that one of the people they are not yet.
 */
async function personaInGuide(page, become) {
  await page.getByRole('button', { name: 'Demo guide' }).click();
  const guide = page.getByRole('dialog', { name: 'Demo guide' });
  if (become) {
    await guide.locator('.persona[aria-pressed=false]')[become]().click();
    await page.getByText(/^You're now /).waitFor();
  }
  // The name, without the "You" tag beside it.
  const name = (await guide.locator('.persona[aria-pressed=true] strong').innerText()).split('\n')[0];
  await guide.getByRole('button', { name: 'Close' }).click();
  return name;
}

/**
 * Two tabs of the demo share one saved database (the lobby's own invite link
 * is a natural way to end up with two). What is done in one must show in the
 * other, and neither may write its older copy over the other's work.
 */
async function twoTabsVisit(browser) {
  console.log('Two tabs side by side');
  const { context, page: first } = await openWindow(browser);
  const second = watch(await context.newPage());
  const bio = (page) => page.locator('form textarea.input');
  let persona = '';

  await step('two tabs: friends added in one tab show up in the other', first, async () => {
    await first.goto(baseUrl);
    await waitForMap(first);
    await first.locator('.topbar__me').waitFor();
    await first.locator('.acard').filter({ hasNotText: /ID only/ }).first().click();
    await first.getByRole('button', { name: /Party up with friends/ }).click();
    const invite = await first.getByLabel('Invite link').inputValue();
    await first.waitForTimeout(1200);
    await second.goto(invite);
    await second.getByRole('button', { name: 'Add sample friends' }).click();
    await second.locator('.members li').nth(2).waitFor();
    // Nobody reloads the first tab: it has to catch up by itself.
    await first.locator('.members li').nth(2).waitFor();
  });

  await step('two tabs: a change in the first tab keeps what the second one did', first, async () => {
    await go(first, '/profile');
    await bio(first).fill('Written in the first tab');
    await followedBy(second, () => first.getByRole('button', { name: 'Save', exact: true }).click());
    // The visitor reloading it as well must not bring anything older back.
    await second.reload();
    await second.locator('.members li').nth(2).waitFor();
    await go(second, '/profile');
    await second.waitForFunction(() => document.querySelector('form textarea.input')?.value === 'Written in the first tab');
  });

  await step('two tabs: becoming someone else in one tab leaves both logged in', second, async () => {
    persona = await followedBy(first, () => personaInGuide(second, 'first'));
    for (const page of [first, second]) {
      await page.reload();
      await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
      const name = await personaInGuide(page);
      check(name === persona, `after the switch to ${persona} this tab says the visitor is ${name}`);
    }
  });

  await step('two tabs: left alone, neither makes the other reload', first, async () => {
    let reloads = 0;
    const count = () => reloads++;
    for (const page of [first, second]) page.on('load', count);
    // Long enough for the saves that follow a start, and for the lobby in the second tab to ask for news a few times.
    await sleep(6000);
    for (const page of [first, second]) page.off('load', count);
    check(reloads === 0, `the tabs reloaded ${reloads} times with nobody touching them`);
  });

  const alone = watch(await context.newPage());
  await step('two tabs: a tab the browser gives no storage keeps to itself', alone, async () => {
    await alone.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException('No storage in this tab', 'SecurityError');
      };
    });
    await alone.goto(baseUrl);
    await waitForMap(alone);
    await alone.locator('.topbar__me').waitFor();
    const reloaded = new Set();
    for (const page of [first, second, alone]) page.on('load', () => reloaded.add(page));
    // Something happens in the tab without storage, then in one that has it.
    await personaInGuide(alone, 'last');
    await sleep(1200);
    check(!reloaded.has(first) && !reloaded.has(second), 'a tab without storage made the others reload');
    await go(first, '/profile');
    await bio(first).fill('Written while a third tab was open');
    await followedBy(second, () => first.getByRole('button', { name: 'Save', exact: true }).click());
    await sleep(1200);
    check(!reloaded.has(alone), 'the tab without storage was reloaded, which costs it the demo it holds');
    // Its login was its own business too.
    await first.reload();
    await first.locator('.topbar__me').waitFor({ timeout: 30_000 });
    const name = await personaInGuide(first);
    check(name === persona, `the visitor was ${persona} here and is now ${name}`);
  });

  // A tab can miss what another one saved: an older browser has no way for tabs to talk. It then finds out when it saves.
  const untold = watch(await context.newPage());
  const save = (page) => page.getByRole('button', { name: 'Save', exact: true });
  const bioReads = (page, text) => page.waitForFunction((wanted) => document.querySelector('form textarea.input')?.value === wanted, text);
  await step('two tabs: a tab that was not told catches up instead of saving its older copy', untold, async () => {
    await untold.addInitScript(() => delete window.BroadcastChannel);
    await untold.goto(baseUrl);
    await waitForMap(untold);
    await untold.locator('.topbar__me').waitFor();
    await go(first, '/profile');
    await bio(first).fill('Written while one tab was not listening');
    await followedBy(second, () => save(first).click());
    await go(untold, '/profile');
    await bio(untold).fill('Written on an older copy');
    await followedBy(untold, () => save(untold).click());
    await bioReads(untold, 'Written while one tab was not listening');
  });

  await step('two tabs: nor does it change who is logged in by becoming someone on that copy', untold, async () => {
    const kept = await followedBy(second, () => personaInGuide(first, 'last'));
    // The tab that was not told still shows the visitor as who they were, and the visitor picks somebody else there.
    await untold.getByRole('button', { name: 'Demo guide' }).click();
    await followedBy(untold, () => untold.getByRole('dialog', { name: 'Demo guide' }).locator('.persona[aria-pressed=false]').first().click());
    for (const page of [untold, first]) {
      if (page === first) await first.reload();
      check(await loggedInHere(page), `the visitor was ${kept} in the demo that was kept, and is logged out now`);
      const name = await personaInGuide(page);
      check(name === kept, `the visitor was ${kept} in the demo that was kept, and is ${name} now`);
    }
  });

  await step('two tabs: nor does it save that copy in a hurry as its page closes', untold, async () => {
    await bio(first).fill('Written while one tab was still not listening');
    await followedBy(second, () => save(first).click());
    await bio(untold).fill('Written on an older copy, a moment before leaving');
    await leavingAtOnce(untold, () => save(untold).click());
    await first.reload();
    await first.locator('.topbar__me').waitFor({ timeout: 30_000 });
    await bioReads(first, 'Written while one tab was still not listening');
  });

  await step('two tabs: what is being typed into a form is still there after the reload another tab brings on', first, async () => {
    await go(first, '/host');
    const title = first.getByLabel('Title', { exact: true });
    const price = first.locator('.moneyinput input');
    await title.fill('Typed while another tab was busy');
    await price.fill('9');
    await go(second, '/profile');
    await bio(second).fill('Saved while a form was being filled in next door');
    await followedBy(first, () => save(second).click());
    await first.getByText('Picking up where you left off').waitFor({ timeout: 30_000 });
    check((await title.inputValue()) === 'Typed while another tab was busy', `the title typed before the reload is gone, the field holds "${await title.inputValue()}"`);
    check((await price.inputValue()) === '9', `the price typed before the reload is gone, the field holds "${await price.inputValue()}"`);
    // The same on the profile, where the other tab has just saved something else.
    await go(first, '/profile');
    await bio(first).fill('Typed and not saved yet');
    await bio(second).fill('Saved next door once more');
    await followedBy(first, () => save(second).click());
    await bioReads(first, 'Typed and not saved yet');
  });

  await context.close();
}

/**
 * Who is logged in belongs to the saved demo, so every tab has to agree on it,
 * and logging out has to stick in all of them. Each window here is a browser
 * that has never seen the demo: its first tab is the one that begins the demo,
 * which is the tab that used to log the visitor in again.
 */
async function loginAcrossTabsVisit(browser) {
  console.log('Logging in and out across tabs');
  const profile = `${baseUrl}#/profile`;

  let { context, page: first } = await openWindow(browser);
  await step('login across tabs: logging out sticks after another tab made this one reload', first, async () => {
    await first.goto(baseUrl);
    await waitForMap(first);
    check(await loggedInHere(first), 'a first-time visitor should arrive logged in');
    await first.waitForTimeout(1200);
    const second = watch(await context.newPage());
    await second.goto(profile);
    await second.locator('form textarea.input').fill('Written in a second tab');
    await followedBy(first, () => second.getByRole('button', { name: 'Save', exact: true }).click());
    check(await loggedInHere(first), 'the first tab should still be logged in after following the second');
    await second.close();
    await logOut(first);
    await first.waitForTimeout(1200);
    await first.reload();
    check(!(await loggedInHere(first)), 'the visitor logged out, and a reload logged them in again');
  });

  await step('login across tabs: a login made a moment before leaving is there on the next visit', first, async () => {
    await first.getByRole('button', { name: 'Demo guide' }).click();
    const persona = first.getByRole('dialog', { name: 'Demo guide' }).locator('.persona').last();
    const wanted = (await persona.locator('strong').innerText()).split('\n')[0];
    await leavingAtOnce(first, () => persona.click());
    await first.goto(baseUrl);
    await waitForMap(first);
    check(await loggedInHere(first), `the visitor became ${wanted} and left; back again, nobody is logged in`);
    const name = await personaInGuide(first);
    check(name === wanted, `the visitor became ${wanted} and left; back again, they are ${name}`);
  });

  await step('login across tabs: a save from before the login was kept in it brings the visitor back as who they were', first, async () => {
    const wanted = await personaInGuide(first);
    await first.waitForTimeout(1200);
    check(await storeLoginBesideSave(first), 'expected a saved demo with a login in it by now');
    await first.reload();
    check(await loggedInHere(first), `the visitor was ${wanted} in the earlier version, and is logged out in this one`);
    const name = await personaInGuide(first);
    check(name === wanted, `the visitor was ${wanted} in the earlier version, and is ${name} in this one`);
    // Someone who had logged out there is not greeted a second time here.
    await logOut(first);
    await first.waitForTimeout(1200);
    await storeLoginBesideSave(first);
    await first.reload();
    check(!(await loggedInHere(first)), 'the visitor had logged out in the earlier version, and is logged in again in this one');
  });
  await context.close();

  ({ context, page: first } = await openWindow(browser));
  let second = watch(await context.newPage());
  await step('login across tabs: logging out in one tab logs the other one out, and no reload logs anyone in again', first, async () => {
    await first.goto(baseUrl);
    await waitForMap(first);
    check(await loggedInHere(first), 'a first-time visitor should arrive logged in');
    await first.waitForTimeout(1200);
    await second.goto(baseUrl);
    await waitForMap(second);
    check(await loggedInHere(second), 'a second tab should come up logged in like the first');
    await followedBy(first, () => logOut(second));
    check(!(await loggedInHere(first)), 'the visitor logged out in one tab, and the other one reloaded logged in');
    await second.waitForTimeout(1200);
    for (const page of [first, second]) {
      await page.reload();
      check(!(await loggedInHere(page)), 'the visitor logged out, and a reload logged them in again');
    }
  });

  await step('login across tabs: starting the demo over in one tab moves the other to the new demo, and greets the visitor once', first, async () => {
    // Nobody is logged in and the greeting of this demo is spent, so a tab that comes up logged in is showing a new demo.
    await second.getByRole('button', { name: 'Demo guide' }).click();
    const startOver = second.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Start the demo over/ });
    await followedBy(first, () => Promise.all([second.waitForEvent('load'), startOver.click()]));
    for (const page of [second, first]) check(await loggedInHere(page), 'a demo that was started over should greet its visitor, in every tab');
    await atRest([first, second]);
    await followedBy(second, () => logOut(first));
    await first.waitForTimeout(1200);
    for (const page of [first, second]) {
      await page.reload();
      check(!(await loggedInHere(page)), 'the visitor logged out of the new demo, and a reload logged them in again');
    }
  });
  await context.close();

  ({ context, page: first } = await openWindow(browser));
  second = watch(await context.newPage());
  await step('login across tabs: two tabs opened at the same moment agree on who is logged in, and logging out sticks', first, async () => {
    await Promise.all([first.goto(baseUrl), second.goto(baseUrl)]);
    for (const page of [first, second]) await waitForMap(page);
    // Both began a demo of their own. One was kept; the other tab reloads onto it.
    await atRest([first, second]);
    for (const page of [first, second]) check(await loggedInHere(page), 'both tabs of a first visit should come up logged in');
    await followedBy(second, () => logOut(first));
    check(!(await loggedInHere(second)), 'the visitor logged out in one tab, and the other one reloaded logged in');
    await first.waitForTimeout(1200);
    for (const page of [first, second]) {
      await page.reload();
      check(!(await loggedInHere(page)), 'the visitor logged out, and a reload logged them in again');
    }
  });
  await context.close();

  ({ context, page: first } = await openWindow(browser));
  second = watch(await context.newPage());
  await step('login across tabs: logging out and leaving that tab at once logs the other one out too', first, async () => {
    await first.goto(baseUrl);
    await waitForMap(first);
    check(await loggedInHere(first), 'a first-time visitor should arrive logged in');
    await first.waitForTimeout(1200);
    await second.goto(profile);
    const leave = second.getByRole('button', { name: 'Log out' });
    await leave.waitFor();
    // Logging out shows no note. The app draws the screen anew for a visitor who is nobody, and the tab leaves at that.
    // It is gone before its save is stored and answered for, so it has to tell the other tab on its way out.
    await followedBy(first, () => leavingAtOnce(second, () => leave.click(), 'main'));
    check(!(await loggedInHere(first)), 'the visitor logged out in a tab and left it at once, and the other tab reloaded logged in');
    await first.reload();
    check(!(await loggedInHere(first)), 'the visitor logged out, and a reload logged them in again');
  });
  await context.close();
}

/**
 * The demo waits two seconds for the browser's storage. A visit on which that
 * is not enough starts on a demo of its own, and must leave the saved one, and
 * its login, as they were.
 */
async function slowStorageVisit(browser) {
  console.log('When the browser is slow to hand over the saved demo');
  const { context, page } = await openWindow(browser);
  let visitor = '';

  await step('slow storage: an ordinary visit leaves a saved demo behind', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    await page.locator('.topbar__me').waitFor();
    visitor = await personaInGuide(page);
    await page.evaluate(() => window.otsDemo.skipTime(5));
    await page.waitForTimeout(1200);
    await page.close();
  });

  const slow = watch(await context.newPage());
  await step('slow storage: a visit that cannot wait for it gets a demo of its own', slow, async () => {
    // Longer than the demo is willing to wait for storage before it starts without it.
    await slow.addInitScript(slowStorage, 3500);
    await slow.goto(baseUrl);
    await waitForMap(slow);
    await slow.locator('.topbar__me').waitFor();
    check((await slow.evaluate(() => window.otsDemo.skippedHours())) === 0, 'this visit should have started afresh');
    // Then storage answers after all. What the visitor does from here on is exactly what must not land on the saved demo.
    await slow.waitForFunction(() => window.storageAnswered);
    let loads = 0;
    slow.on('load', () => loads++);
    await personaInGuide(slow, 'first');
    await slow.evaluate(() => window.otsDemo.skipTime(7));
    await slow.waitForTimeout(1200);
    check(loads === 0, 'the page reloaded itself, which costs this visit the demo it holds');
    // The same goes for a change made a moment before leaving, which is written down in a hurry.
    await slow.getByRole('button', { name: 'Demo guide' }).click();
    await leavingAtOnce(slow, () => slow.getByRole('dialog', { name: 'Demo guide' }).locator('.persona[aria-pressed=false]').last().click());
    await slow.close();
  });

  const back = watch(await context.newPage());
  await step('slow storage: the next visit finds the saved demo and its login untouched', back, async () => {
    await back.goto(baseUrl);
    await waitForMap(back);
    const hours = await back.evaluate(() => window.otsDemo.skippedHours());
    check(hours === 5, `the saved demo had skipped 5 hours; this one says ${hours}`);
    await back.locator('.topbar__me').waitFor();
    const name = await personaInGuide(back);
    check(name === visitor, `the visitor was ${visitor} in the saved demo and is now ${name}`);
  });

  await context.close();
}

/**
 * A browser that cannot run the app's script must not be left with an empty
 * page. `url` is the demo as a folder or as one file.
 */
async function cannotStartVisit(browser, url, what) {
  console.log(`When the script cannot run (${what})`);
  visitBroken = false;

  const scriptsOff = await browser.newContext({ javaScriptEnabled: false });
  const plain = await scriptsOff.newPage();
  await step(`${what}: with scripts switched off the page asks for JavaScript`, plain, async () => {
    await plain.goto(url);
    await plain.getByText(/needs JavaScript/).waitFor();
    check(!(await plain.getByText('Loading the demo').isVisible()), 'a page that will never load should not say it is loading');
  });
  await scriptsOff.close();

  // The script arrives damaged, which is what a browser too old for its syntax makes of it. Errors are expected here, so nothing is watching for them.
  const damaged = await browser.newContext();
  const page = await damaged.newPage();
  await damaged.route(
    (address) => address.href === url || address.pathname.endsWith('.js'),
    async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const inOneFile = route.request().url() === url;
      await route.fulfill({ response, body: inOneFile ? body.replace('<script type="module">', '<script type="module">}{') : `}{${body}` });
    },
  );
  await step(`${what}: a script the browser cannot read is reported on the page`, page, async () => {
    await page.goto(url);
    await page.getByText("The demo couldn't start in this browser.").waitFor();
  });
  await damaged.close();
}

/** The demo packed into one file has to start like the folder does. */
async function singleFileVisit(browser) {
  console.log(`One-file demo at ${singleFileUrl}`);
  const { context, page } = await openWindow(browser);

  await step('one file: the map shows pins and the visitor arrives as Demo', page, async () => {
    await page.goto(singleFileUrl);
    await waitForMap(page);
    await page.locator('.topbar__me').waitFor();
    check(await pictureLoaded(page.locator('.acard__thumb img').first()), 'the sample pictures should be inside the file');
  });

  await context.close();
}

/** The build that keeps the current screen in memory: moving around must leave the address alone. */
async function memoryVisit(browser, frameUrl) {
  const framed = Boolean(frameUrl);
  console.log(framed ? `Same build inside a sandboxed frame` : `Memory-router build at ${memoryUrl}`);
  const { context, page } = await openWindow(browser);
  const where = framed ? 'sandboxed frame' : 'memory router';
  let app = page;

  await step(`${where}: the map shows pins`, page, async () => {
    if (framed) {
      // No allow-same-origin: storage, cookies and service workers are all refused in there.
      await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts" src="${frameUrl}" style="border:0;width:100vw;height:100vh"></iframe>`);
      app = page.frameLocator('iframe');
    } else {
      await page.goto(memoryUrl);
    }
    await waitForMap(app);
  });

  await step(`${where}: log in, party up, open the admin figures`, page, async () => {
    const address = page.url();
    // A first-time visitor is logged in as Demo on arrival.
    await app.locator('.topbar__me').waitFor();
    await app.locator('.acard').first().click();
    await app.getByRole('button', { name: /Party up with friends/ }).click();
    // With no address to share there is no link to show; the lobby says so and offers sample friends instead.
    await app.getByText('there is no link to send to friends').waitFor();
    check((await app.getByLabel('Invite link').count()) === 0, 'the lobby offers an invite link, which nobody could open from here');
    await nav(app, 'Admin').click();
    await app.locator('.stat').first().waitFor();
    check(page.url() === address, `the address changed from ${address} to ${page.url()}`);
  });

  // Such a frame refuses to submit a form, and tells the page nothing about it. The app's forms have to work all the same.
  await step(`${where}: the profile form saves, the login form checks its fields, and Enter logs in`, page, async () => {
    await app.locator('.topbar__me').click();
    await app.getByLabel(/^Bio/).fill('Written where forms are not submitted');
    await app.getByRole('button', { name: 'Save', exact: true }).click();
    await app.locator('.toast', { hasText: 'Profile saved.' }).waitFor();
    await logOut(app);
    await app.locator('.topbar').getByRole('link', { name: 'Log in' }).click();
    // With the e-mail left out nothing is sent: the browser points at the field instead, as it does for any form.
    const email = app.getByLabel('E-mail');
    await app.getByLabel(/^Password/).fill('demo1234');
    await app.getByRole('button', { name: 'Log in', exact: true }).click();
    check(await email.evaluate((field) => field === document.activeElement && field.validity.valueMissing), 'pressing "Log in" without an e-mail should point at the empty field');
    check((await app.getByRole('alert').count()) === 0, 'the login form was sent without an e-mail');
    await email.fill('demo@ots.app');
    await app.getByLabel(/^Password/).press('Enter');
    await app.locator('.topbar__me').waitFor();
  });

  await step(`${where}: host an activity, from the form through the payment to its page`, page, async () => {
    const address = page.url();
    const title = `Hosted without a submission ${Date.now().toString(36)}`;
    await app.locator('.topbar').getByRole('link', { name: /Host an activity/ }).click();
    await app.getByLabel('Title', { exact: true }).fill(title);
    await app.getByRole('radio', { name: 'Party', exact: true }).click();
    await app.getByRole('radio', { name: /Lively/ }).click();
    await app.locator('.map-canvas--picker').click({ position: { x: 200, y: 120 } });
    await app.getByLabel('Address or meeting point').fill('1 Smoke Test Street');
    await app.locator('.moneyinput input').fill('12');
    await app.getByRole('button', { name: /^Continue/ }).click();
    await app.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: /Pay .* & publish/ }).click();
    await app.getByRole('heading', { level: 1, name: title }).waitFor();
    check(page.url() === address, `the address changed from ${address} to ${page.url()}`);
  });

  if (framed) {
    // Hosts that reload the frame under the visitor hand the page a little state from before (see demo/main.tsx).
    const reloaded = await context.newPage();
    await step('sandboxed frame: after a reload by the host, a screen the new demo lacks gives way to the map', reloaded, async () => {
      await reloaded.addInitScript(() => {
        window.claude = { hot: { data: { path: '/g/NOPE22' }, snapshot: (take) => (window.carriedOver = take) } };
      });
      await reloaded.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts" src="${frameUrl}" style="border:0;width:100vw;height:100vh"></iframe>`);
      const again = reloaded.frameLocator('iframe');
      await again.locator('.leaflet-marker-icon, .empty').first().waitFor({ state: 'attached', timeout: 30_000 });
      if ((await pins(again).count()) === 0) {
        throw new Error(`expected the map, got "${(await again.locator('.empty').first().innerText()).replace(/\s+/g, ' ')}"`);
      }
      const carriedOver = () => again.locator('body').evaluate(() => window.carriedOver().path);
      await nav(again, 'Wallet').click();
      await stat(again, 'Pending').waitFor();
      let path = await carriedOver();
      check(path === '/wallet', `the wallet is in every demo and should be carried, got "${path}"`);
      await nav(again, 'Explore').click();
      await again.locator('.acard').first().click();
      await again.getByRole('button', { name: /Party up with friends/ }).click();
      await again.getByRole('heading', { name: 'Invite your friends' }).waitFor();
      path = await carriedOver();
      check(path === '/', `a group only exists in this visit and should not be carried, got "${path}"`);
    });
  }

  await context.close();
}

/**
 * As a folder on a web host the demo keeps a copy of itself in the browser
 * (demo/sw.js), so that it opens without a connection. On this machine it only
 * does so when the address asks for it. Visit once, cut every connection, and
 * the demo has to open again, in the window that was open and in a new one.
 */
async function keptCopyVisit(browser) {
  // The map tiles are out of reach from the start, as they are once the connection is cut.
  const { context, page } = await openWindow(browser, { tilesUnreachable: true });
  const keptFiles = () =>
    page.evaluate(async () => {
      const kept = [];
      for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) kept.push(request.url);
      return kept;
    });

  await step('kept copy: the plain address on this machine keeps none', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    const workers = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    check(workers === 0, `the demo registered ${workers} service worker(s) without being asked to`);
  });

  await step('kept copy: asked for, every file the build names is kept', page, async () => {
    await page.goto(`${baseUrl}?offline-copy`);
    await waitForMap(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    const worker = await (await fetch(new URL('sw.js', baseUrl))).text();
    const named = JSON.parse(/^const FILES = (\[.*\]);$/m.exec(worker)[1]).map((file) => new URL(file, baseUrl).href);
    check(named.length > 10, `sw.js names only ${named.length} files`);
    // Every file the page itself loads has to be among them, or the kept copy would not start.
    const loaded = await page.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name));
    const own = loaded.filter((url) => url.startsWith(new URL(baseUrl).origin) && !url.endsWith('sw.js'));
    const unnamed = own.filter((url) => !named.includes(url.split('?')[0]));
    check(unnamed.length === 0, `the page loads files sw.js does not name: ${unnamed.join(', ')}`);
    await page.waitForFunction(
      async (wanted) => {
        const kept = new Set();
        for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) kept.add(request.url);
        return wanted.every((url) => kept.has(url));
      },
      named,
      { timeout: 30_000 },
    );
  });

  await step('kept copy: with every connection cut, the demo opens again with its activities', page, async () => {
    await context.setOffline(true);
    await page.reload();
    await waitForMap(page);
    check((await pins(page).count()) > 0, 'no pins on the map after reloading without a connection');
    await page.locator('.leaflet-control-attribution', { hasText: 'Offline map' }).waitFor();
  });

  await step('kept copy: with every connection cut, zooming far out still brings the globe, with the Earth drawn on it and the activities marked', page, async () => {
    await page.locator('.explore__map .map-canvas').focus();
    for (let presses = 0; !(await page.locator('.explore__map .globe:not(.is-leaving)').count()); presses++) {
      check(presses < 25, 'the minus key never brought the globe');
      await page.keyboard.press('-');
      await sleep(350);
    }
    // On to the whole Earth.
    for (let presses = 0; presses < 6; presses++) {
      await page.keyboard.press('-');
      await sleep(150);
    }
    const view = await globeAtRest(page);
    const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
    check(Math.abs(view.radius - whole) < 1.5, `as far out as it goes the globe has a radius of ${view.radius} px, the whole Earth on this map is ${whole.toFixed(1)}`);
    const ground = await groundAgrees(page, view);
    check(ground.wrong.length === 0 && ground.land >= 1 && ground.water >= 1, `without a connection the globe should still show the Earth (${ground.land} places on land and ${ground.water} at sea were looked at): ${ground.wrong.join('; ')}`);
    const marked = view.marks.reduce((sum, mark) => sum + mark.ids.length, 0);
    const listed = Number(/^(\d+) activit(?:y|ies) around the world$/.exec(await page.locator('.listhead h1').innerText())?.[1]);
    check(listed > 0 && marked === listed && view.marks.some((mark) => mark.shows), `the list of the world has ${listed} activities, the globe marks ${marked}`);
    // And back down to the flat map, which is the offline one.
    for (let presses = 0; await page.locator('.explore__map .globe:not(.is-leaving)').count(); presses++) {
      check(presses < 10, 'the plus key never brought the flat map back');
      await page.keyboard.press('=');
      await sleep(450);
    }
    await flatAtRest(page);
    await page.locator('.map-canvas .leaflet-control-attribution', { hasText: 'Offline map' }).first().waitFor();
  });

  await step('kept copy: a window opened while cut off starts too, on the screen its address names', page, async () => {
    const second = watch(await context.newPage(), { tilesUnreachable: true });
    await second.goto(`${baseUrl}?offline-copy#/tickets`);
    await second.getByRole('heading', { name: 'My tickets' }).waitFor();
    await second.close();
  });

  await step('kept copy: nothing was kept that the build did not name, and nothing from another site', page, async () => {
    const kept = await keptFiles();
    const origin = new URL(baseUrl).origin;
    const foreign = kept.filter((url) => !url.startsWith(origin));
    check(foreign.length === 0, `kept from another site: ${foreign.join(', ')}`);
  });

  await context.close();
}

/** How many sample activities each demo city has (SAMPLES in server/demo.ts). */
const SAMPLES_PER_DEMO_CITY = 21;
/** The continents people live on, as the table of cities names them. */
const CONTINENTS = { AF: 'Africa', AS: 'Asia', EU: 'Europe', NA: 'North America', SA: 'South America', OC: 'Oceania' };

/**
 * The cities sample activities are made up in, read from the table the server uses. Longest names first, so
 * that an activity in San Salvador is not taken for one in Salvador.
 */
function worldCities() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'demo-world-cities.ts'), 'utf8');
  // A row ends with the time zone of the city since the samples keep the clock of their place.
  const rows = [...source.matchAll(/\{ name: '((?:[^'\\]|\\.)+)', country: '([A-Z]{2})', continent: '([A-Z]{2})', lat: -?[\d.]+, lng: -?[\d.]+, zone: '[A-Za-z_+\-/]+' \}/g)];
  // Every city of the table, or none: a row this cannot read would quietly be a city nobody looks for.
  const told = Number(/^ \* (\d+) cities:/m.exec(source)?.[1]);
  check(rows.length === told && told > 0, `the table of the world's cities says it has ${told} cities, ${rows.length} of its rows can be read`);
  return rows.map(([, name, country, continent]) => ({ name: name.replace(/\\(.)/g, '$1'), country, continent })).sort((a, b) => b.name.length - a.name.length);
}

/** The city of the world an activity says it is in, going by its title: "Chess in a park in Lagos, all levels". */
function cityInTitle(title, cities) {
  const letter = /\p{L}/u;
  return cities.find(({ name }) => {
    const at = title.indexOf(name);
    // A word of its own: Cali, not California.
    return at >= 0 && !letter.test(title[at - 1] ?? ' ') && !letter.test(title[at + name.length] ?? ' ');
  });
}

/**
 * Sample activities all over the world: a new demo has them on every continent, next to the four demo cities,
 * and a demo that is started over gets a different set.
 */
async function worldVisit(browser) {
  console.log('\nSample activities all over the world');
  const { context, page } = await openWindow(browser);
  const cities = worldCities();
  const demo = demoCities();
  const heading = page.locator('.listhead h1');
  const jump = page.locator('.citypick select');

  /**
   * Show the whole world and read everything that is on in it. Seen from that far the map is a globe: its marks
   * say which activities they stand for and the list says how many there are. What each is called, and what it
   * costs in which money, is asked of the app.
   */
  const pinsOfTheWorld = async () => {
    await jump.selectOption(WHOLE_WORLD);
    // Wait until the globe has marked the world and the list has counted it, and the count stays.
    let marked = [];
    let globe = null;
    for (let same = 0, tries = 0; same < 3; tries++) {
      check(tries < 40, `the globe never settled on the whole world: ${marked.length} activities marked, "${await heading.textContent()}"`);
      await sleep(500);
      globe = await globeNow(page);
      const now = globe ? globe.marks.flatMap((mark) => mark.ids) : [];
      const listed = Number(/^(\d+) activit(?:y|ies) around the world$/.exec(await heading.textContent())?.[1]);
      same = globe && now.length > 0 && now.length === marked.length && listed === now.length ? same + 1 : 0;
      marked = now;
    }
    check(new Set(marked).size === marked.length, 'an activity is marked twice on the globe');
    const { activities } = await page.evaluate(() => window.otsDemo.ask('/activities'));
    const known = new Map(activities.map((a) => [a.id, a]));
    check(activities.length === marked.length && marked.every((id) => known.has(id)), `the globe marks ${marked.length} activities and the app has ${activities.length}`);
    const all = marked.map((id) => known.get(id));
    const world = all.map((a) => ({ title: a.title, currency: a.currency, priceCents: a.priceCents, city: cityInTitle(a.title, cities) })).filter((pin) => pin.city);
    return { world, others: all.map((a) => a.title).filter((title) => !cityInTitle(title, cities)), marks: globe.marks };
  };

  /** What a world has to be, wherever it came from. */
  const checkWorld = ({ world, others }, what) => {
    check(world.length >= 150 && world.length <= 200, `${what} should have 150 to 200 sample activities in the cities of the world, it has ${world.length}`);
    const perCity = new Map();
    for (const pin of world) perCity.set(pin.city.name, (perCity.get(pin.city.name) ?? 0) + 1);
    const crowded = [...perCity].filter(([, count]) => count > 3);
    check(crowded.length === 0, `a city should have one to three activities, but: ${crowded.map(([name, count]) => `${name} ${count}`).join(', ')}`);
    for (const [id, name] of Object.entries(CONTINENTS)) {
      const here = [...perCity.keys()].filter((city) => cities.find((c) => c.name === city).continent === id);
      check(here.length >= 5, `${what} should have activities all over ${name}, it has them in ${here.length} cities: ${here.join(', ')}`);
    }
    // The four demo cities keep the full set each: every sample once in every city.
    check(others.length === demo.length * SAMPLES_PER_DEMO_CITY, `next to the world, the ${demo.length} demo cities should have ${demo.length * SAMPLES_PER_DEMO_CITY} activities, there are ${others.length}`);
    const perTitle = new Map();
    for (const title of others) perTitle.set(title, (perTitle.get(title) ?? 0) + 1);
    const uneven = [...perTitle].filter(([, count]) => count !== demo.length);
    check(perTitle.size === SAMPLES_PER_DEMO_CITY && uneven.length === 0, `every sample should be in each demo city once, but: ${uneven.map(([title, count]) => `"${title}" ${count} times`).join(', ') || `${perTitle.size} different ones`}`);
  };

  let first = null;
  await step('world: a new demo has sample activities in cities on every continent', page, async () => {
    await page.goto(baseUrl);
    await waitForMap(page);
    await page.locator('.topbar__me').waitFor();
    const opened = await pinsOnMap(page);
    check(opened.count === SAMPLES_PER_DEMO_CITY && new Set(opened.ids).size === opened.count, `the map should open on its own city with ${SAMPLES_PER_DEMO_CITY} activities, its marks stand for ${opened.count}`);
    first = await pinsOfTheWorld();
    checkWorld(first, 'a new demo');
    // Seen from this far, neighbours stand together under one mark with their number on it.
    const together = first.marks.filter((mark) => mark.ids.length > 1);
    check(together.length >= 4 && first.marks.length < first.world.length + first.others.length, `from this far out neighbours should share a mark, ${together.length} of the ${first.marks.length} marks stand for more than one activity`);
    check(together.every((mark) => mark.number === String(mark.ids.length)), 'a mark for several activities should carry their number');
    // Every one is priced in the money of its country: many currencies, none of them a stranger to its city, and round amounts.
    const paid = first.world.filter((pin) => pin.priceCents > 0);
    const currencies = new Set(paid.map((pin) => pin.currency));
    check(currencies.size >= 25, `the world should be priced in the money of each country, it has ${currencies.size} currencies: ${[...currencies].join(' ')}`);
    const inYen = first.world.filter((pin) => pin.city.country === 'JP');
    const inDollars = first.world.filter((pin) => pin.city.country === 'US');
    check(inYen.every((pin) => pin.currency === 'JPY') && inDollars.every((pin) => pin.currency === 'USD'), 'an activity in Japan should be in yen and one in the United States in dollars');
    // The list of the world writes them so: among its first cards are prices that are not in dollars.
    const written = (await page.locator('.explore__list .acard .price').allTextContents()).map((price) => price.trim()).filter((price) => price && price !== 'Free');
    check(written.some((price) => !/^\$\d/.test(price)), `the list of the world should show prices in local money, its first cards say ${written.join(', ') || 'nothing'}`);
  });

  await step('world: each demo city still shows its own activities and nothing else', page, async () => {
    for (const city of demo) {
      await jump.selectOption(city.id);
      await page.waitForFunction((count) => document.querySelector('.listhead h1')?.textContent.startsWith(`${count} activities`), SAMPLES_PER_DEMO_CITY);
      await sleep(600);
      // On its way to the city the map passes zooms from which neighbours share a number: what counts is what stands there once it has landed.
      await flatAtRest(page);
      await page.waitForFunction((count) => document.querySelector('.listhead h1')?.textContent.startsWith(`${count} activities`), SAMPLES_PER_DEMO_CITY);
      // What the marks stand for: a pin says so itself, and what shares a number is named by its card in the list.
      const seen = await pinsOnMap(page);
      const shared = seen.groups.flatMap((group) => group.ids);
      const titles = [...seen.pins.map((pin) => pin.title), ...(await Promise.all(shared.map((id) => page.locator(`#card-${id} h3`).textContent()))).map((title) => title.trim())];
      const strangers = titles.filter((title) => cityInTitle(title, cities));
      check(titles.length === SAMPLES_PER_DEMO_CITY && strangers.length === 0, `${city.name} should have its ${SAMPLES_PER_DEMO_CITY} activities around it, it has ${titles.length}${strangers.length ? `, among them "${strangers[0]}"` : ''}`);
    }
  });

  await step('world: "Take me there" leads to an activity far away, which gives its meeting point to guests only', page, async () => {
    // One that is free and open to anyone, so that joining takes a single press.
    const chosen = first.world.find((pin) => /^(Chess in a park|Book swap|Dog walk meet-up|Litter pick and lemonade) in /.test(pin.title));
    check(chosen, 'expected a free activity for everyone somewhere in the world');
    await page.getByLabel('Search activities').fill(chosen.title);
    // The map is still over a demo city, and what was searched for is on another continent or at least in another town.
    const empty = page.locator('.explore__list .empty', { hasText: 'Nothing in this part of the map' });
    await empty.waitFor();
    const line = (await empty.locator('p').first().textContent()).trim();
    check(/^1 activity elsewhere, [\d,.]+ k?m from here\.$/.test(line), `the list should say how far the one match is, it says "${line}"`);
    await empty.getByRole('button', { name: 'Take me there' }).click();
    const card = page.locator('.explore__list .acard', { hasText: chosen.title });
    await card.waitFor();
    check((await pins(page).count()) === 1, 'the map should show the one activity that was searched for');
    check(await page.locator('.leaflet-marker-icon .pin.is-approx').count(), 'the pin should be drawn as a rough area');
    await card.click();
    await page.getByRole('heading', { level: 1, name: chosen.title }).waitFor();
    const where = page.locator('.facts div', { hasText: 'Where' }).locator('dd');
    const before = (await where.innerText()).replace(/\s+/g, ' ');
    check(/Exact address after you join/.test(before) && /rough area/.test(before), `a stranger should not be told the meeting point, the page says "${before}"`);
    check(/free/i.test(await page.locator('.joinbox').innerText()), 'this one should be free');
    await page.getByRole('button', { name: 'Join for free' }).click();
    await page.getByRole('dialog', { name: 'Join for free' }).getByRole('button', { name: 'Confirm my spot' }).click();
    await page.locator('.joinbox--in').waitFor();
    const after = (await where.innerText()).replace(/\s+/g, ' ').trim();
    check(after === `Sample meeting point near the centre of ${chosen.city.name}`, `a guest should be given the meeting point, and one that claims no more than it knows: "${after}"`);
    // Back at the map, with the search put away for whoever comes next.
    await nav(page, 'Explore').click();
    await page.getByLabel('Search activities').fill('');
    await waitForMap(page);
  });

  await step('world: starting the demo over brings a different world', page, async () => {
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => void window.otsDemo.reset())]);
    await page.locator('.topbar__me').waitFor({ timeout: 30_000 });
    await waitForMap(page);
    const second = await pinsOfTheWorld();
    checkWorld(second, 'a demo that was started over');
    const before = new Set(first.world.map((pin) => pin.title));
    const again = second.world.filter((pin) => before.has(pin.title)).length;
    check(again < second.world.length / 4, `a demo that is started over should get a world of its own, but ${again} of its ${second.world.length} activities were in the last one too`);
    const citiesBefore = new Set(first.world.map((pin) => pin.city.name));
    const citiesNow = new Set(second.world.map((pin) => pin.city.name));
    const newCities = [...citiesNow].filter((name) => !citiesBefore.has(name)).length;
    check(newCities >= 10, `a different world is in other cities too, but only ${newCities} of its ${citiesNow.size} cities are new`);
  });

  await context.close();
}

/** Every visit, by the name SMOKE_ONLY knows it under. Each starts with a browser window of its own. */
const VISITS = {
  full: fullVisit,
  world: worldVisit,
  offline: offlineMapVisit,
  'map-data-hiccup': mapDataHiccupVisit,
  'tile-hiccup': tileHiccupVisit,
  'tiles-cut': tilesCutVisit,
  'two-tabs': twoTabsVisit,
  'login-across-tabs': loginAcrossTabsVisit,
  'slow-storage': slowStorageVisit,
  'kept-copy': keptCopyVisit,
  'cannot-start': async (browser) => {
    await cannotStartVisit(browser, baseUrl, 'folder');
    if (singleFileUrl) await cannotStartVisit(browser, singleFileUrl, 'one file');
  },
  memory: async (browser) => {
    if (!memoryUrl) return;
    await memoryVisit(browser);
    const cors = await fetch(memoryUrl).then((res) => res.headers.get('access-control-allow-origin'), () => null);
    if (cors === '*') await memoryVisit(browser, memoryUrl);
    else console.log('  skip  sandboxed frame (this server does not send Access-Control-Allow-Origin)');
  },
  'one-file': async (browser) => {
    if (singleFileUrl) await singleFileVisit(browser);
  },
};

(async () => {
  const only = (process.env.SMOKE_ONLY || '').split(',').filter(Boolean);
  const unknown = only.filter((name) => !(name in VISITS));
  if (unknown.length) throw new Error(`SMOKE_ONLY names no such visit: ${unknown.join(', ')}. There are: ${Object.keys(VISITS).join(', ')}`);
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const [name, visit] of Object.entries(VISITS)) {
      if (!only.length || only.includes(name)) await visit(browser);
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
