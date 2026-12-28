#!/usr/bin/env node
/*
 * Takes the screenshots shown in the README, from the static demo.
 *
 *   npm run build:demo
 *   (serve dist-demo/ with any static file server)
 *   node scripts/screenshots.cjs http://localhost:5192/ docs/screenshots
 *
 * Needs Playwright (npm install --no-save playwright). The pictures show the
 * real map where its tiles can be loaded. Where they cannot, the app draws the
 * offline map it carries with it, so the pictures work without a connection
 * too; the one named offline-map always shows that map.
 */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { WHOLE_WORLD, globeAtRest } = require('./globe-check.cjs');

const [baseUrl, outDir = 'docs/screenshots', scale = '1.5'] = process.argv.slice(2);
if (!baseUrl) {
  console.error('Usage: node scripts/screenshots.cjs <baseUrl> [outDir] [scale]');
  process.exit(1);
}

const go = (page, appPath) => page.evaluate((to) => void (window.location.hash = to), appPath);
/** Let the screen come to rest, and any passing message leave it. */
async function settle(page, ms = 700) {
  await page.waitForTimeout(ms);
  await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
}

/** Wait for the map's own pictures: every tile of it has arrived. */
async function mapReady(page) {
  await page
    .waitForFunction(() => {
      const tiles = [...document.querySelectorAll('.map-canvas .leaflet-tile')];
      return tiles.length > 0 && tiles.every((tile) => tile.classList.contains('leaflet-tile-loaded'));
    }, null, { timeout: 20_000 })
    .catch(() => {});
  await page.waitForTimeout(400);
}

async function open(browser, viewport, phone, withoutTiles = false) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: phone ? 2 : Number(scale), ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  context.setDefaultTimeout(20_000);
  // As on a machine without a connection: no map tile can be fetched, so the app's own map takes over.
  if (withoutTiles) await context.route(/^https?:\/\/[^/]*tile[^/]*\//, (route) => route.abort());
  // The opening animation plays once per session; skip it here.
  await context.addInitScript(() => sessionStorage.setItem('ots:intro-played', '1'));
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.locator('.leaflet-marker-icon').first().waitFor({ state: 'attached', timeout: 40_000 });
  await page.locator('.topbar__me').waitFor();
  return page;
}

/** Open the demo guide and press one of its buttons. */
async function guide(page, button) {
  await page.getByRole('button', { name: 'Demo guide' }).click();
  await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: button }).click();
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const shot = (page, name, options = {}) => page.screenshot({ path: path.join(outDir, `${name}.png`), ...options });
  const browser = await chromium.launch();

  const page = await open(browser, { width: 1280, height: 800 });
  await settle(page, 1800);
  await mapReady(page);
  await shot(page, 'map');

  // Another of the four cities: every sample activity at a real place.
  await page.getByLabel('Jump to a demo city').selectOption('zurich');
  await settle(page, 2500);
  await mapReady(page);
  await shot(page, 'city');

  // Zoomed out past a continent the map is a globe, with a mark on every place that has something on.
  await page.getByLabel('Jump to a demo city').selectOption(WHOLE_WORLD);
  await globeAtRest(page);
  await settle(page, 1500);
  await shot(page, 'globe');

  // Somewhere far away: the price in the money of the place, the hour on its clock. Every demo has another world
  // of samples, so one is picked from what this one has: yen, won or rupees before the rest.
  const far = await page.evaluate(async () => {
    const { activities: all } = await window.otsDemo.ask('/activities');
    const wanted = ['JPY', 'KRW', 'INR', 'BRL', 'MXN', 'THB', 'ZAR', 'TRY', 'AUD'];
    const abroad = all.filter((a) => a.utcOffsetMinutes !== null && a.priceCents > 0 && !['USD', 'CHF', 'EUR', 'GBP'].includes(a.currency));
    abroad.sort((a, b) => ((wanted.indexOf(a.currency) + 99) % 99) - ((wanted.indexOf(b.currency) + 99) % 99));
    return abroad[0] ?? null;
  });
  if (far) {
    await go(page, `/a/${far.id}`);
    await page.locator('.joinbox').waitFor();
    await settle(page, 1200);
    await shot(page, 'far-away');
    await go(page, '/');
  }
  await page.getByLabel('Jump to a demo city').selectOption('new-york');
  await settle(page, 2500);

  await page.getByRole('button', { name: 'Demo guide' }).click();
  await page.getByRole('dialog', { name: 'Demo guide' }).waitFor();
  await settle(page);
  await shot(page, 'guide');
  await page.keyboard.press('Escape');

  // A featured, ID-only, 18+ activity with pictures.
  await page.getByLabel('Search activities').fill('rooftop');
  await page.locator('.acard').first().click();
  await page.locator('.hero__photo img').waitFor();
  await settle(page, 1200);
  await shot(page, 'activity');

  // Party up: sample friends join, the bill is split, the spots are held.
  await go(page, '/');
  await guide(page, /Start a group/);
  await page.locator('.members li').nth(2).waitFor();
  await page.getByRole('button', { name: /Everyone pays their own/ }).click();
  await page.locator('.holdclock').waitFor();
  await settle(page);
  await shot(page, 'group');
  await page.getByRole('button', { name: /Pay my share/ }).click();
  await page.getByRole('button', { name: /^Pay / }).last().click();
  await page.getByRole('button', { name: 'Have them pay their share' }).click();
  await page.getByRole('heading', { name: "You're all in" }).waitFor();

  await go(page, '/tickets');
  await page.locator('.ticket__qr[src]').first().waitFor();
  await settle(page);
  await shot(page, 'ticket');

  // The 16-year-old at an 18+ door.
  await guide(page, /Try an 18\+ activity/);
  await page.getByText(/This one is for ages/).waitFor();
  await settle(page, 1000);
  await shot(page, 'age-limit');

  // The host's side: door list, wallet.
  await guide(page, /Open her door list/);
  await page.locator('.door li').first().waitFor();
  await settle(page);
  await shot(page, 'door-list');
  await go(page, '/wallet');
  await page.locator('.entries li').first().waitFor();
  await settle(page);
  await shot(page, 'wallet');

  await go(page, '/host');
  await page.getByLabel('Title').fill('Garden party — bring a friend');
  await page.getByRole('radio', { name: /Party/ }).click();
  await page.getByRole('radio', { name: /Lively/ }).click();
  await settle(page);
  await shot(page, 'host');

  await guide(page, /What OTS earned/);
  await page.locator('.stat').first().waitFor();
  await settle(page);
  await shot(page, 'admin');

  // Without a connection: the map the app carries with it.
  const offline = await open(browser, { width: 1280, height: 800 }, false, true);
  await offline.locator('.map-canvas .leaflet-control-attribution', { hasText: 'Offline map' }).first().waitFor();
  await offline.getByLabel('Jump to a demo city').selectOption('berlin');
  await settle(offline, 2500);
  await mapReady(offline);
  await shot(offline, 'offline-map');
  await offline.context().close();

  // On a phone.
  const phone = await open(browser, { width: 390, height: 844 }, true);
  await settle(phone, 1800);
  await mapReady(phone);
  await shot(phone, 'phone-map');
  await phone.getByLabel('Jump to a demo city').selectOption(WHOLE_WORLD);
  await globeAtRest(phone);
  await settle(phone, 1500);
  await shot(phone, 'phone-globe');
  await phone.getByLabel('Jump to a demo city').selectOption('new-york');
  await settle(phone, 2500);
  await phone.locator('.viewtoggle').click();
  await phone.getByRole('link', { name: /Rooftop/ }).first().click();
  await phone.locator('.hero__photo img').waitFor();
  await settle(phone, 1000);
  await shot(phone, 'phone-activity');
  await go(phone, '/tickets');
  await settle(phone, 900);
  await phone.getByRole('button', { name: 'Demo guide' }).click();
  await settle(phone);
  await shot(phone, 'phone-guide');

  await browser.close();
  console.log(`Screenshots written to ${outDir}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
