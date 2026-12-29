#!/usr/bin/env node
/*
 * Looks at the app in a real browser the way a visitor with a laptop, with a
 * phone, or with only a keyboard would: nothing may be wider than the screen,
 * dialogs stay on top and keep the keyboard, forms take what is typed, and a
 * screen never shows what belonged to the one before it.
 *
 *   npm run build:demo
 *   (serve dist-demo/ with any static file server)
 *   node scripts/ui-check.cjs http://localhost:5331/
 *
 * Every check runs twice: at a desktop size (1280x800) and at a phone size
 * (390x844).
 *
 * A second address is optional: the same app behind the real server in demo
 * mode (npm run build, then npm start). The static demo answers the app's
 * calls inside the page, where nothing can be watched or held back; with a
 * real server the script also checks what the app sends over the network.
 *
 * Needs Playwright (npm install --no-save playwright). Screenshots of a
 * failure go to UI_CHECK_SHOTS, or the system's temp folder. Exits with 1 when
 * anything fails, a script of the page throws, or the static demo writes an
 * error to the browser console.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { pinsOnMap } = require('./map-pins.cjs');
const { FACES_FROM, GLOBE_STEP, WHOLE_EARTH_SHARE, WHOLE_WORLD, flatAtRest, flatFromFor, flatNow, globeAtRest, globeNow, globeZoomFor, groundAgrees, kmBetween, middleOf, placeOnFlat, placeSeenAt, radiusAtZoom, seenAt, seenOnFlat, skyNow } = require('./globe-check.cjs');

/**
 * OTS's own table of what is asked in each money where a dollar is asked elsewhere, as the app has it (shared/money.ts):
 * for telling which side of a price limit an activity priced in other money falls on.
 */
const { highestWithin } = (() => {
  const source = require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, '..', 'shared', 'money.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  const module = { exports: {} };
  new Function('module', 'exports', source)(module, module.exports);
  return module.exports;
})();

const [baseUrl, serverUrl] = process.argv.slice(2);
if (!baseUrl) {
  console.error('Usage: node scripts/ui-check.cjs <staticDemoUrl> [realServerUrl]');
  process.exit(1);
}

const SHOTS = process.env.UI_CHECK_SHOTS || path.join(os.tmpdir(), 'ots-ui-check');
const PASSWORD = 'correct horse battery';
const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];
const BLANK_TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#eef0e6"/></svg>';
// What the address service is made to answer for any pin, so the checks can tell its wording from a host's own.
const LOOKED_UP = { display_name: '7 Geocoder Lane, Stubtown', address: { house_number: '7', road: 'Geocoder Lane' } };
// What the address search is made to find for these two words, and for nothing else: a place in Switzerland and one in
// Japan, each with the country the real service would name. The host form is sent there to see which money it shows.
const FOUND = {
  'check zurich': [{ display_name: 'Lake promenade, Zürich, Switzerland', lat: '47.3662', lon: '8.5417', address: { country_code: 'ch' } }],
  'check tokyo': [{ display_name: 'Station square, Chiyoda, Tokyo, Japan', lat: '35.6812', lon: '139.7671', address: { country_code: 'jp' } }],
  // And one in Iran, where a price runs to nine digits.
  'check tehran': [{ display_name: 'Park gate, Tehran, Iran', lat: '35.6997', lon: '51.3380', address: { country_code: 'ir' } }],
  // And one in a country whose name takes "the" in a sentence.
  'check new york': [{ display_name: 'Union Square, New York, United States', lat: '40.7359', lon: '-73.9911', address: { country_code: 'us' } }],
};
// Far from every demo city, from the pin above and from every city the world's samples are put in (the nearest,
// Ōsaka, is 230 km away): the middle of Kanazawa. A place with samples of the world would not offer to drop any.
const KANAZAWA = { latitude: 36.5613, longitude: 136.6562 };
/** A price as a number, however its currency is written: "CHF 12" is 12, "¥1,800" is 1800. */
const amountOf = (price) => Number(price.replace(/[^\d.]/g, ''));
// The longest title the form takes, without a single place to break it.
const LONG_TITLE = 'Supercalifragilisticexpialidocious'.repeat(3).slice(0, 80);
const LONG_LINK = 'https://www.instagram.com/maximilian.hohenzollern.official.family.account';
// What the server answers to a payment when the host has changed the price or the guest rules since the page was loaded.
const TERMS_CHANGED = { status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'terms_changed', message: 'The host changed the price or the guest rules. Have another look before you pay.' } }) };
// Far from every sample city: the middle of the South Pacific.
const NOWHERE = { latitude: -40, longitude: -140 };
// The other screens a jump to a city is tried on, by the kind of layout they get: a small phone and a tablet held upright, a large monitor.
const MORE_SCREENS = { phone: [{ width: 360, height: 740 }, { width: 768, height: 1024 }], desktop: [{ width: 1920, height: 1080 }] };
// A phone held sideways: the bar with the filters and the buttons at the bottom leave nothing of the map free.
const NO_ROOM = { width: 640, height: 300 };
// Every demo city has this many sample activities at least.
const SAMPLES_PER_CITY = 20;

// While working on one part: UI_CHECK_ONLY=globe runs the checks whose names begin with that, after the one that opens the demo.
const ONLY = process.env.UI_CHECK_ONLY || '';

let failed = false;
// While this is a promise, the address service does not name a pin until it settles: a slow service, made by hand.
let namingWaits = null;
const problems = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** Run one named check. A failure is reported with a screenshot; the checks after it still run. */
async function step(name, page, run) {
  if (ONLY && !name.startsWith(ONLY) && !name.startsWith('the demo opens')) return;
  const started = Date.now();
  try {
    await run();
    console.log(`  ok    ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    failed = true;
    const shot = path.join(SHOTS, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 90)}.png`);
    // The whole page, not just what fits the window: what went wrong is often further down.
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    // The first lines say what failed; the browser's own account of what it was waiting for follows them.
    const told = String(err.message || err).split('\n').slice(0, 14).join('\n        ');
    console.log(`  FAIL  ${name}\n        ${told}\n        screenshot: ${shot}`);
    // Leave nothing open that would be in the way of the next check.
    for (let i = 0; i < 2; i++) await page.keyboard.press('Escape').catch(() => {});
  }
}

/** A browser window of one size, with the outside world stubbed: map tiles and the address service. */
async function openWindow(browser, size, label, { realServer = false, ...more } = {}) {
  const context = await browser.newContext({ viewport: size.viewport, geolocation: NOWHERE, permissions: ['geolocation'], ...more });
  context.setDefaultTimeout(15_000);
  // The opening animation plays once per session; skip it here.
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('ots:intro-played', '1');
    } catch {
      /* no storage, nothing to skip */
    }
  });
  await context.route(/\/\/tile\.openstreetmap\.org\//, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: BLANK_TILE }));
  await context.route(/\/\/nominatim\.openstreetmap\.org\//, async (route) => {
    const naming = route.request().url().includes('/reverse');
    if (naming && namingWaits) await namingWaits;
    // The form may have stopped waiting for the name meanwhile.
    await route
      .fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(naming ? LOOKED_UP : (FOUND[new URL(route.request().url()).searchParams.get('q')] ?? [])),
      })
      .catch(() => {});
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => problems.push(`${label}: page error: ${err.message}`));
  // With a real server the browser itself logs every refused request, and some checks provoke those on purpose.
  if (!realServer) page.on('console', (message) => message.type() === 'error' && problems.push(`${label}: console error: ${message.text()}`));
  return { context, page };
}

// ---- Things a visitor does ------------------------------------------------

// Every mark of the map: the pin of an activity that stands by itself, or the round mark of some that stand close together.
const pins = (page) => page.locator('.explore__map .leaflet-marker-icon');
const toastSaying = (page, text) => page.locator('.toast', { hasText: text });
const hasFocus = (locator) => locator.evaluate((el) => el === document.activeElement);
/** What the map on the host form says about its keys just now: the text of its hint, or "none". */
const keyHint = (map) => map.evaluate((el) => getComputedStyle(el, '::after').content);

/** How many pixels the page is wider than the screen. */
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function fitsScreen(page, what) {
  const extra = await sideways(page);
  check(extra <= 1, `${what} is ${extra} px wider than the screen`);
}

/** The whole element is on screen from left to right. */
async function insideScreen(page, locator, what) {
  const box = await locator.boundingBox();
  const width = page.viewportSize().width;
  check(box && box.x >= -1 && box.x + box.width <= width + 1, `${what} runs off the screen (from ${box && Math.round(box.x)} to ${box && Math.round(box.x + box.width)} of ${width} px)`);
}

/** A short piece of text, such as a price, stands on one line and is not cut into pieces. */
async function onOneLine(locator, what) {
  const lines = await locator.evaluate((el) => new Set([...el.getClientRects()].map((r) => Math.round(r.top))).size > 1 || el.getBoundingClientRect().height > 1.9 * parseFloat(getComputedStyle(el).fontSize));
  check(!lines, `${what} is broken over more than one line`);
}

/**
 * How many lines a phrase inside an element stands on, wherever its letters are kept: in one piece of text or in
 * several, in the element itself or in what it holds. 0 where the element does not say it.
 */
function linesOfPhrase(locator, phrase) {
  return locator.evaluate((el, wanted) => {
    const letters = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) for (let i = 0; i < node.data.length; i++) letters.push({ node, i, ch: node.data[i] });
    // Compared as the words, whatever kind of space lies between them.
    const plain = (text) => text.replace(/[\u202f\u00a0\s]/g, ' ');
    const from = plain(letters.map((letter) => letter.ch).join('')).indexOf(plain(wanted));
    if (from < 0) return 0;
    const tops = new Set();
    for (const letter of letters.slice(from, from + wanted.length)) {
      if (!letter.ch.trim()) continue;
      const range = document.createRange();
      range.setStart(letter.node, letter.i);
      range.setEnd(letter.node, letter.i + 1);
      const box = range.getBoundingClientRect();
      // Letters of one line begin within a few pixels of one another, whatever their size.
      if (![...tops].some((top) => Math.abs(top - box.top) < box.height / 2)) tops.add(box.top);
    }
    return tops.size;
  }, phrase);
}

/** How bright a patch of the screen is on the scale contrast is worked out on: 0 for black, 1 for white, the mean of its pixels. */
async function brightness(page, clip) {
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const pen = canvas.getContext('2d');
    pen.drawImage(picture, 0, 0);
    const pixels = pen.getImageData(0, 0, picture.width, picture.height).data;
    const linear = (level) => (level / 255 <= 0.03928 ? level / 255 / 12.92 : ((level / 255 + 0.055) / 1.055) ** 2.4);
    let sum = 0;
    for (let at = 0; at < pixels.length; at += 4) sum += 0.2126 * linear(pixels[at]) + 0.7152 * linear(pixels[at + 1]) + 0.0722 * linear(pixels[at + 2]);
    return sum / (pixels.length / 4);
  }, png);
}

/**
 * How well each end of a button can be told from the page it stands on: the contrast between a patch just inside
 * the end and the page right under it. 3:1 is what a control needs against what is next to it (WCAG 1.4.11).
 */
async function endsAgainstThePage(page, button) {
  await button.scrollIntoViewIfNeeded();
  // The pointer may lie on the button from the press before, and a button under the pointer is lit up.
  await page.mouse.move(0, 0);
  const box = await button.boundingBox();
  // Seven pixels across, between the rounded end and the label: the label of a button begins 14 px in at the least,
  // and white letters in the patch would make a dark end look light.
  const inside = (x) => ({ x: Math.round(x), y: Math.round(box.y + box.height / 2 - 5), width: 7, height: 10 });
  const under = (x) => ({ x: Math.round(x), y: Math.round(box.y + box.height + 9), width: 7, height: 8 });
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const [left, right] = [box.x + 5, box.x + box.width - 12];
  return {
    left: contrast(await brightness(page, inside(left)), await brightness(page, under(left))),
    right: contrast(await brightness(page, inside(right)), await brightness(page, under(right))),
  };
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

/**
 * Press Tab and Shift+Tab more often than the dialog has controls: focus must
 * never leave it. Then Escape closes it and focus is back where it came from.
 */
async function keepsTheKeyboard(page, dialog, opener, what) {
  const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
  for (let i = 1; i <= 12; i++) {
    await page.keyboard.press('Tab');
    check(await inside(), `${what}: Tab number ${i} took focus out of the dialog`);
  }
  for (let i = 1; i <= 14; i++) {
    await page.keyboard.press('Shift+Tab');
    check(await inside(), `${what}: Shift+Tab number ${i} took focus out of the dialog`);
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  check(await hasFocus(opener), `${what}: after closing, focus did not go back to what opened it`);
}

/** Wait until no message is left on screen, so that the ones counted next are new. */
const noToasts = (page) => page.waitForFunction(() => !document.querySelector('.toast'));

/** After the session ended behind a form, sending it must lead to the login screen and say so once, not twice in different words. */
async function sentToLogIn(page, v, from) {
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  check(v.here() === `/login?next=${encodeURIComponent(from)}`, `the login screen should remember where the visitor was, the address is "${v.here()}"`);
  await page.waitForTimeout(300);
  const said = await page.locator('.toast').allInnerTexts();
  check(said.length === 1 && said[0].startsWith('You were logged out.'), `the visitor should be told once that they were logged out, and was told ${JSON.stringify(said)}`);
}

/**
 * The host form is filled in, then the session ends (`endSession` sees to that). After logging in again the
 * form is back as it was typed. Sending it lets go of what was kept, and so does "Start over".
 *
 * A photo that was added is kept where its address outlives the page (`photosAreKept`). The static demo shows
 * pictures from addresses that die with the page; there the form has to say that the photo is gone.
 */
async function hostFormKeepsWhatWasTyped(page, v, stamp, endSession, photosAreKept) {
  const typed = { title: `Typed before the session ended ${stamp}`, description: 'Bring your own cup.', address: '3 Draft Lane', price: '7' };
  const fields = { title: page.getByLabel('Title', { exact: true }), description: page.getByLabel(/^Description/), address: page.getByLabel('Address or meeting point'), price: page.locator('.moneyinput input') };
  const onScreen = async () => JSON.stringify({ title: await fields.title.inputValue(), description: await fields.description.inputValue(), address: await fields.address.inputValue(), price: await fields.price.inputValue() });
  const note = page.getByText('Picking up where you left off');
  const photo = page.locator('.photogrid__item img');
  const pay = () => page.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: /Pay .* & publish/ });

  await v.go('/host');
  await fields.description.fill(typed.description);
  await page.locator('.photogrid input[type=file]').setInputFiles({ name: 'venue.png', mimeType: 'image/png', buffer: await page.screenshot() });
  await photo.waitFor();
  await v.fillHostForm(typed);
  await noToasts(page);
  await endSession();
  await pay().click();
  await sentToLogIn(page, v, '/host');
  await page.getByRole('button', { name: 'Log in as Demo' }).click();
  await fields.title.waitFor();
  check((await onScreen()) === JSON.stringify(typed), `after logging in again the form should hold ${JSON.stringify(typed)}, it holds ${await onScreen()}`);
  check((await page.locator('.map-canvas--picker .pin-dot').count()) === 1, 'the pin that was dropped is gone');
  check((await page.getByRole('radio', { name: 'Party', exact: true }).getAttribute('aria-checked')) === 'true' && (await page.getByRole('radio', { name: /Lively/ }).getAttribute('aria-checked')) === 'true', 'the category or the vibe that was picked is gone');
  await note.waitFor();
  if (photosAreKept) {
    await page.waitForFunction(() => document.querySelector('.photogrid__item img')?.complete);
    check((await photo.count()) === 1 && (await photo.evaluate((img) => img.naturalWidth > 0)), 'the photo that was added should be back in the form, and show');
    check((await page.getByText('The photos could not be kept').count()) === 0, 'the form says the photos are gone although it shows them');
  } else {
    check((await photo.count()) === 0, 'the static demo cannot keep a photo over a login, yet the form shows one');
    await page.getByText('The photos could not be kept').waitFor();
  }

  // Sent, there is nothing left to bring back.
  await page.getByRole('button', { name: /^Continue/ }).click();
  await pay().click();
  await page.getByRole('heading', { level: 1, name: typed.title }).waitFor();
  const published = v.here();

  // Changes to an activity that is on the map are kept the same way, and discarding them shows it as it is saved.
  const changes = page.getByText('Your changes from earlier are back');
  await v.go(`${published}/edit`);
  await fields.description.fill('Changed and not saved');
  // The static demo saves a moment after a change; a reload before that would not find the new activity.
  await page.waitForTimeout(1200);
  await page.reload();
  await changes.waitFor({ timeout: 30_000 });
  check((await fields.description.inputValue()) === 'Changed and not saved', `after a reload the changed description should still be there, the field holds "${await fields.description.inputValue()}"`);
  await page.getByRole('button', { name: 'Discard my changes' }).click();
  check((await fields.description.inputValue()) === typed.description && (await changes.count()) === 0, `"Discard my changes" should show the description as saved, the field holds "${await fields.description.inputValue()}"`);
  // The button goes away with its note; the keyboard must not be left on nothing.
  check(await hasFocus(fields.title), `after "Discard my changes" focus should be on the title, it is on ${await page.evaluate(() => document.activeElement?.tagName)}`);
  // An activity that was only looked at has no changes to bring back. Leaving the spots field puts its number back in, which changes nothing.
  await page.locator('.stepper__input').focus();
  await fields.title.focus();
  await page.reload();
  await fields.description.waitFor({ timeout: 30_000 });
  check((await changes.count()) === 0, 'an activity that was only looked at in the edit form came back with "changes from earlier"');

  await v.go('/host');
  // The edit form has a title field too: wait for the screen itself, or the field of the screen being left answers.
  await page.getByRole('heading', { level: 1, name: 'Host an activity' }).waitFor();
  await fields.title.waitFor();
  check((await fields.title.inputValue()) === '' && (await note.count()) === 0, 'the form that was sent came back as if it had not been');

  // A page that loads anew brings back what was typed, until the visitor throws it away.
  await fields.title.fill('Typed and then thrown away');
  await page.reload();
  await note.waitFor({ timeout: 30_000 });
  check((await fields.title.inputValue()) === 'Typed and then thrown away', `after a reload the title should still be there, the field holds "${await fields.title.inputValue()}"`);
  await page.getByRole('button', { name: 'Start over' }).click();
  check((await fields.title.inputValue()) === '' && (await note.count()) === 0, '"Start over" should leave an empty form');
  check(await hasFocus(fields.title), `after "Start over" focus should be on the title, it is on ${await page.evaluate(() => document.activeElement?.tagName)}`);
  await page.reload();
  await fields.title.waitFor({ timeout: 30_000 });
  check((await fields.title.inputValue()) === '' && (await note.count()) === 0, 'what was thrown away came back with the next reload');

  // Nor is there anything to bring back of a form that was walked through, or of one that was emptied again by hand.
  await page.locator('.stepper__input').focus();
  await fields.title.fill('Typed and deleted again');
  await fields.title.fill('');
  await fields.description.focus();
  await page.reload();
  await fields.title.waitFor({ timeout: 30_000 });
  check((await note.count()) === 0, 'a form in which nothing is typed came back as "what you typed earlier"');
}

/** The same for the profile form: back after logging in again, let go of once it is saved or discarded. */
async function profileKeepsWhatWasTyped(page, v, endSession) {
  const bio = page.getByLabel(/^Bio/);
  const discard = page.getByRole('button', { name: 'Discard it' });
  const save = page.getByRole('button', { name: 'Save', exact: true });

  await v.go('/profile');
  await bio.waitFor();
  const before = await bio.inputValue();
  await bio.fill('Typed before the session ended');
  await noToasts(page);
  await endSession();
  await save.click();
  await sentToLogIn(page, v, '/profile');
  await page.getByRole('button', { name: 'Log in as Demo' }).click();
  await bio.waitFor();
  check((await bio.inputValue()) === 'Typed before the session ended', `after logging in again the bio should be as it was typed, the field holds "${await bio.inputValue()}"`);

  await discard.click();
  check((await bio.inputValue()) === before && (await discard.count()) === 0, `"Discard it" should bring back the saved bio, the field holds "${await bio.inputValue()}"`);
  // The button goes away with its note; the keyboard must not be left on nothing.
  check(await hasFocus(page.getByLabel('Name shown to others')), `after "Discard it" focus should be on the name field, it is on ${await page.evaluate(() => document.activeElement?.tagName)}`);
  await page.waitForTimeout(1200);
  await page.reload();
  await bio.waitFor({ timeout: 30_000 });
  check((await bio.inputValue()) === before && (await discard.count()) === 0, 'what was discarded came back with the next reload');

  await bio.fill('Typed, kept over a reload, then saved');
  await page.reload();
  await discard.waitFor({ timeout: 30_000 });
  check((await bio.inputValue()) === 'Typed, kept over a reload, then saved', `after a reload the bio should still be as typed, the field holds "${await bio.inputValue()}"`);
  await save.click();
  await toastSaying(page, 'Profile saved.').waitFor();
  check((await discard.count()) === 0, 'a saved profile still offers to discard what was typed');
  await page.waitForTimeout(1200);
  await page.reload();
  await bio.waitFor({ timeout: 30_000 });
  check((await bio.inputValue()) === 'Typed, kept over a reload, then saved' && (await discard.count()) === 0, 'the saved profile came back as something still to be saved');
  // Leave the bio as it was found, so the script can be run against the same server again.
  await bio.fill(before);
  await save.click();
  await toastSaying(page, 'Profile saved.').waitFor({ state: 'detached' });
}

/** Press the mouse beside an open dialog, on the dimmed layer around it. */
async function pressBeside(page, what) {
  const { width, height } = page.viewportSize();
  // Wherever the dialog leaves room: it is in the middle on a desktop and at the bottom on a phone.
  const spots = [[8, 8], [width / 2, 8], [8, height / 2], [width - 8, 8]];
  const free = await page.evaluate((candidates) => candidates.find(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('modal-backdrop')), spots);
  check(free, `${what}: found no place beside the dialog to press on`);
  await page.mouse.click(free[0], free[1]);
}

/** Everything one visit needs to know about the build it is looking at. */
function visitor(page, size, origin, hashRouter) {
  const phone = size.name === 'phone';

  /** Go to a screen by its in-app path, without loading the page anew where the build allows it. */
  const go = (appPath) => (hashRouter ? page.evaluate((to) => void (window.location.hash = to), appPath) : page.goto(new URL(appPath.replace(/^\//, ''), origin).href));
  const here = () => (hashRouter ? new URL(page.url()).hash.slice(1) : new URL(page.url()).pathname + new URL(page.url()).search);

  /**
   * Wait until the map has stopped moving and the list beside it has caught up. Going to another place is a
   * short flight, and the list is loaded only after the landing.
   */
  async function mapAtRest() {
    const look = () =>
      page.evaluate(() => {
        const map = document.querySelector('.explore__map');
        // On a flight to another city Leaflet leaves the first two where they are until it has landed: what moves then is the pins and the tiles.
        const moving = [...(map?.querySelectorAll('.leaflet-map-pane, .leaflet-proxy, .leaflet-marker-icon, .leaflet-tile-container') ?? [])].map((el) => el.style.transform).join(' ');
        return `${moving} | ${map?.querySelectorAll('.leaflet-marker-icon').length} | ${document.querySelector('.listhead h1')?.textContent}`;
      });
    let last = await look();
    for (let quiet = 0, tries = 0; quiet < 3 && tries < 100; tries++) {
      await page.waitForTimeout(200);
      const now = await look();
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  }

  /** Wait until the map has landed where it was sent and the list has caught up. */
  async function landed() {
    // The list is asked for again once the map has landed: wait for the landing, for the answer, and for the pins that come with it.
    for (let i = 0; i < 2; i++) {
      await mapAtRest();
      await page.waitForFunction(() => /^\d+ activit/.test(document.querySelector('.listhead h1')?.textContent ?? ''));
    }
    await mapAtRest();
  }

  /** Jump to a demo city by its id and wait until the map is there. */
  async function jumpTo(city) {
    await page.locator('.citypick select').selectOption(city);
    await landed();
  }

  /** The map over the home city, with what is there loaded. An earlier check may have left it anywhere. */
  async function openMap() {
    await go('/');
    await page.locator('.citypick select').selectOption({ index: 1 });
    await page.locator('.explore__list .acard').first().waitFor({ state: 'attached', timeout: 30_000 });
    await mapAtRest();
  }

  /** The map with its list of activities showing. On a phone the list is behind a button. */
  async function openList() {
    await openMap();
    if (phone && (await page.locator('.explore').getAttribute('data-view')) === 'map') await page.locator('.viewtoggle').click();
  }

  /** Open an activity from the list: one with a photo, a price and room left, that this visitor has nothing to do with yet. */
  /**
   * Open a sample activity that costs something and has room. The list shows
   * what is inside the map's view, so which card comes first can differ from
   * one look to the next: name the ones already used in `not` to get another.
   */
  async function openSample(not = []) {
    await openList();
    let cards = page.locator('.explore__list .acard').filter({ has: page.locator('.acard__thumb') }).filter({ hasNot: page.locator('.spots.is-full') }).filter({ hasNot: page.locator('.price--free') }).filter({ hasNotText: 'Supercali' });
    for (const title of not) cards = cards.filter({ hasNotText: title });
    await cards.first().click();
    await page.locator('.joinbox').waitFor();
    return here();
  }

  async function become(name) {
    await page.getByRole('button', { name: 'Demo guide' }).click();
    const guide = page.getByRole('dialog', { name: 'Demo guide' });
    await guide.locator('.persona', { hasText: name }).click();
    await guide.locator('.persona.is-on', { hasText: name }).waitFor();
    await page.keyboard.press('Escape');
    await guide.waitFor({ state: 'detached' });
  }

  /** Fill in the host form and stop at the payment sheet. */
  async function fillHostForm({ title, address = '12 Check Street, 4th floor', price = '5' }) {
    await go('/host');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    await page.locator('.map-canvas--picker').click({ position: { x: 150, y: 150 } });
    await page.locator('.map-canvas--picker .pin-dot').waitFor();
    // The pin has its address looked up (stubbed here). Wait for that answer, so it cannot land in the middle of the typing below.
    await page.waitForFunction((label) => [...document.querySelectorAll('label.field')].some((f) => f.querySelector('span')?.textContent === label && f.querySelector('input')?.value), 'Address or meeting point');
    await page.getByLabel('Address or meeting point').fill(address);
    await page.locator('.moneyinput input').fill(price);
    await page.getByRole('button', { name: /^Continue/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Put it on the map' });
    await sheet.waitFor();
    return sheet;
  }

  /** On the host form: look a place up in the address search (see FOUND) and take the first answer, which sets the pin there. */
  async function pinAt(query) {
    const search = page.getByLabel('Search for an address or place');
    await search.fill(query);
    await search.press('Enter');
    await page.locator('.places button').first().click();
    await page.locator('.map-canvas--picker .pin-dot').waitFor();
  }

  /** Host an activity at a place the address search finds, and return its in-app path. */
  async function hostAt(query, { title, price, currency }) {
    await go('/host');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    await pinAt(query);
    // The form asks which money the pin is in. The price is typed once it knows.
    await page.waitForFunction((want) => document.querySelector('.moneyinput span')?.textContent === want, currency);
    await page.locator('.moneyinput input').fill(price);
    await page.getByRole('button', { name: /^Continue/ }).click();
    await page.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    return here();
  }

  /** Host an activity and return its in-app path. */
  async function host(details) {
    const sheet = await fillHostForm(details);
    await sheet.getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: details.title }).waitFor();
    return here();
  }

  /** The main menu: across the top on a desktop, along the bottom on a phone. */
  const menu = (name) => (phone ? page.locator('.tabbar').getByRole('link', { name }) : page.locator('.topnav').getByRole('link', { name, exact: true }));

  return { phone, go, here, mapAtRest, landed, jumpTo, openMap, openList, openSample, become, fillHostForm, host, pinAt, hostAt, menu };
}

// ---- The globe the map turns into when it is zoomed far out -----------------

const globe = (page) => page.locator('.explore__map .globe:not(.is-leaving)');
/**
 * What every round mark with a number has to be, as map-pins.cjs read it: a button the keyboard comes to, with
 * the number of the activities it stands for, said aloud with that number and with what a press does, and wide
 * enough to press.
 */
function wellMade(group, where) {
  const what = `${where} the mark with the number ${group.written}`;
  check(group.count >= 2 && group.ids.length === group.count, `${what} stands for ${group.ids.length} activities`);
  check(group.role === 'button' && group.tabIndex === 0, `${what} cannot be reached with the keyboard`);
  const said = group.asList ? `${group.count} activities at this spot. Choose one from a list.` : `${group.count} activities close together. Zoom in to tell them apart.`;
  check(group.name === said, `${what} should be announced as "${said}", it is announced as "${group.name}"`);
  check(group.pressable >= 24, `${what} takes a press on ${group.pressable} px only`);
}

const WORLD_HEADING = /^(\d+) activit(?:y|ies) around the world$/;
const AREA_HEADING = /^(\d+) activit(?:y|ies) in this area$/;
const wrapLng = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;
const showing = (view) => view.marks.filter((mark) => mark.shows);

/**
 * A point of the map or of the globe that nothing else lies on: the first of some offsets from its middle, in
 * pixels, at which the topmost thing on the page is the ground itself and not a pin, a mark, a bar or a button.
 */
async function freePoint(page, middle, offsets, ground) {
  const found = await page.evaluate(({ middle, offsets, ground }) => offsets.find((off) => document.elementFromPoint(middle.x + off.x, middle.y + off.y)?.matches(ground)) ?? null, { middle, offsets, ground });
  check(found, `none of the points tried around ${Math.round(middle.x)},${Math.round(middle.y)} is free ground (${ground})`);
  return found;
}
const FLAT_GROUND = '.map-canvas';
const GLOBE_GROUND = '.globe__canvas';

/** Two fingers on the screen that move apart or together around a point, held still for a moment and then lifted. */
async function pinch(page, middle, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const fingers = (apart) => [
    { x: Math.round(middle.x - apart / 2), y: Math.round(middle.y), id: 1 },
    { x: Math.round(middle.x + apart / 2), y: Math.round(middle.y), id: 2 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(from) });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(from + ((to - from) * i) / 12) });
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(200);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/**
 * Every view the globe passes through from now on is written down in the page, so that a check can tell a globe
 * that went somewhere in one go from one that moved there. Answers how to read the list and empty it.
 */
async function watchGlobeViews(page) {
  await page.evaluate(() => {
    window.globeViews = [];
    window.globeWatch?.disconnect();
    window.globeWatch = new MutationObserver(() => {
      const data = document.querySelector('.explore__map .globe')?.dataset;
      // Until it has been painted once it has no view to speak of.
      const view = data?.zoom ? `${data.lat} ${data.lng} ${data.zoom}` : 'no globe';
      if (window.globeViews[window.globeViews.length - 1] !== view) window.globeViews.push(view);
    });
    window.globeWatch.observe(document.querySelector('.explore__map'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-lat', 'data-lng', 'data-zoom'] });
  });
  return () =>
    page.evaluate(() => {
      const seen = window.globeViews;
      window.globeViews = [];
      return seen;
    });
}

async function globeSteps(browser, page, v, size) {
  const map = page.locator('.explore__map .map-canvas');
  const ball = page.locator('.explore__map .globe');
  const picker = page.locator('.citypick select');
  const headingSays = (pattern) => page.waitForFunction((source) => new RegExp(source).test(document.querySelector('.listhead h1')?.textContent ?? ''), pattern.source);
  const headingCount = async (pattern) => Number(pattern.exec(await page.locator('.listhead h1').textContent())?.[1]);
  /** The map itself, not the list: on a phone the two share the screen. */
  const showMap = async () => {
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
  };
  const overHome = async () => {
    await v.openMap();
    await showMap();
  };
  /** What the server inside the page lists when it is asked for the whole world, as the globe asks it. */
  const listedByServer = async (query = '') => (await page.evaluate((q) => window.otsDemo.ask(`/activities${q}`), query)).activities;
  /** Pick "The whole world" and wait until the Earth is there, at rest, with the list of the world beside it. */
  const wholeWorld = async () => {
    await picker.selectOption(WHOLE_WORLD);
    await headingSays(WORLD_HEADING);
    return globeAtRest(page);
  };
  /** Zoom the flat map with the keyboard, a step at a time, until it is at a zoom. */
  const flatZoomTo = async (zoom) => {
    await map.focus();
    let flat = await flatNow(page);
    for (let presses = 0; Math.abs(flat.zoom - zoom) > 0.01; presses++) {
      check(presses < 25, `the keyboard never brought the map to zoom ${zoom}, it is at ${flat.zoom}`);
      await page.keyboard.press(flat.zoom > zoom ? '-' : '=');
      await page.waitForTimeout(350);
      flat = await flatNow(page);
    }
    return flat;
  };
  const spread = [
    { x: 150, y: -90 },
    { x: -140, y: 100 },
    { x: 120, y: 120 },
    { x: -120, y: -110 },
    { x: 60, y: 150 },
    { x: -60, y: -150 },
    { x: 100, y: 40 },
    { x: -100, y: 40 },
  ].map((off) => (v.phone ? { x: off.x * 0.7, y: off.y * 0.9 } : off));

  await step('globe: zooming out beyond a continent turns the map into a globe of the same place and scale, and zooming in turns it into the map again', page, async () => {
    await overHome();
    let flat = await flatNow(page);
    const dressed = flat.dress;
    const floor = flatFromFor(flat.box.width, flat.box.height);
    check(flat.zoom >= floor + 4, `the map should open over a city, it is at zoom ${flat.zoom}`);
    check((await ball.count()) === 0, 'the globe is up although the map is over a city');
    await map.focus();
    // The minus key takes the flat map out a step at a time. Down to its furthest zoom it stays the flat map.
    for (let presses = 0; !(await globe(page).count()); presses++) {
      check(presses < 25, 'the minus key never brought the globe');
      flat = await flatNow(page);
      check(flat.zoom > floor - 0.01, `the flat map is at zoom ${flat.zoom}: on a map of ${Math.round(flat.box.width)}x${Math.round(flat.box.height)} the globe should have taken over below zoom ${floor}`);
      await page.keyboard.press('-');
      await page.waitForTimeout(350);
    }
    check(Math.abs(flat.zoom - floor) < 0.01, `the globe took over from zoom ${flat.zoom}, it should do so from zoom ${floor}, the last at which the map fills a globe of its scale to the corners`);
    const up = await globeAtRest(page);
    check(up.flatFrom === floor, `the globe says the flat map takes over at zoom ${up.flatFrom}, the map said ${floor}`);
    check(kmBetween(up, flat) < 5, `the globe came up over ${up.lat.toFixed(2)}, ${up.lng.toFixed(2)}, which is ${kmBetween(up, flat).toFixed(0)} km from the middle of the map (${flat.lat.toFixed(2)}, ${flat.lng.toFixed(2)})`);
    // The same scale in the middle as the flat map had, and from there the one step that was asked for.
    const sameScale = globeZoomFor(floor, flat.lat);
    check(Math.abs(up.zoom - (sameScale - GLOBE_STEP)) < 0.02, `the globe came to rest at zoom ${up.zoom}: one step out from the scale of the flat map is ${(sameScale - GLOBE_STEP).toFixed(3)}`);
    check(Math.abs(up.radius - radiusAtZoom(up.zoom)) < 1, `a globe at zoom ${up.zoom} has a radius of ${radiusAtZoom(up.zoom).toFixed(1)} px, this one says ${up.radius}`);
    check(await hasFocus(ball), 'the keyboard was on the map; after the hand-over it should be on the globe');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.explore__map .map-canvas')).visibility === 'hidden');
    check((await flatNow(page)).inert, 'the flat map under the globe can still be reached with the keyboard');
    await headingSays(WORLD_HEADING);
    // The credit is the globe's own while it is up, and the one of the flat map is out of sight with the map.
    const credit = page.locator('.globe__credit');
    check(/Natural Earth/.test(await credit.innerText()), `the credit line of the globe reads "${await credit.innerText()}"`);
    check((await credit.getByRole('link', { name: 'Natural Earth' }).getAttribute('href')) === 'https://www.naturalearthdata.com/', 'the credit for Natural Earth should link to its site');
    check(!(await map.locator('.leaflet-control-attribution').first().isVisible()), 'the credit line of the flat map still shows under the globe');
    // What a screen reader is told: what this is, how to work it, and where the same is said in words.
    const told = await ball.evaluate((el) => ({
      role: el.getAttribute('role'),
      name: el.getAttribute('aria-label') ?? '',
      hint: document.getElementById(el.getAttribute('aria-describedby'))?.textContent ?? '',
      list: Boolean(document.getElementById(el.getAttribute('aria-details'))?.querySelector('.listhead h1')),
      picture: el.querySelector('canvas').getAttribute('aria-hidden'),
    }));
    check(told.role === 'group' && /globe/i.test(told.name) && /\d+ activit/.test(told.name), `the globe is announced as ${told.role} "${told.name}"`);
    check(/arrow keys/i.test(told.hint) && /list/i.test(told.hint), `the globe's hint for the keyboard reads "${told.hint}"`);
    check(told.list, 'the globe should name the list of activities as the place where the same is said in words');
    check(told.picture === 'true', 'the picture of the globe has nothing to say to a screen reader and should be hidden from it');

    // And back: the plus key brings the globe closer until the flat map takes over where the globe was looking.
    let last = up;
    for (let presses = 0; await globe(page).count(); presses++) {
      check(presses < 8, 'the plus key never brought the flat map back');
      last = await globeAtRest(page);
      await page.keyboard.press('=');
      await page.waitForTimeout(450);
    }
    const back = await flatAtRest(page);
    check(Math.abs(back.zoom - floor) < 0.01, `the flat map took over at zoom ${back.zoom}, it should do so at its furthest, ${floor}`);
    check(kmBetween(back, last) < 5, `the flat map came back over ${back.lat.toFixed(2)}, ${back.lng.toFixed(2)}, which is ${kmBetween(back, last).toFixed(0)} km from where the globe was looking`);
    check(!back.inert && !back.hidden, 'the flat map is back but still out of sight or out of reach');
    // Nothing of the flat map was lost under the globe: it looks and clips as it did before.
    check(back.dress === dressed, `the flat map went under the globe as "${dressed}" and came back as "${back.dress}"`);
    check(await hasFocus(map), 'the keyboard was on the globe; after the hand-over it should be on the map');
    await headingSays(AREA_HEADING);
  });

  if (!v.phone) {
    // A phone has no zoom buttons on either map.
    await step('globe: the zoom buttons take the map out to the whole Earth and back in, and the keyboard stays on them', page, async () => {
      await overHome();
      await page.locator('.explore__map .leaflet-control-zoom-out').focus();
      for (let presses = 0; !(await globe(page).count()); presses++) {
        check(presses < 25, 'the zoom-out button never brought the globe');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(350);
      }
      let view = await globeAtRest(page);
      const zoomOut = page.locator('.globe__zoomout');
      check(await hasFocus(zoomOut), 'the keyboard was on the zoom-out button of the map; after the hand-over it should be on the one of the globe');
      for (let presses = 0; (await zoomOut.getAttribute('aria-disabled')) !== 'true'; presses++) {
        check(presses < 12, 'the zoom-out button of the globe never ran out');
        const before = view.zoom;
        await page.keyboard.press('Enter');
        await page.waitForTimeout(80);
        view = await globeAtRest(page);
        check(view.zoom < before - 0.05, `a press of the zoom-out button left the globe at zoom ${view.zoom}, it was at ${before}`);
      }
      // As far out as it goes the whole Earth is in view, with air around it.
      const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
      check(Math.abs(view.radius - whole) < 1.5, `as far out as it goes the globe has a radius of ${view.radius} px, the whole Earth on this map is ${whole.toFixed(1)}`);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      check((await globeAtRest(page)).zoom === view.zoom, 'the zoom-out button moved the globe although it had run out');
      await page.locator('.globe__zoomin').focus();
      for (let presses = 0; await globe(page).count(); presses++) {
        check(presses < 12, 'the zoom-in button of the globe never brought the flat map back');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(450);
      }
      const back = await flatAtRest(page);
      check(Math.abs(back.zoom - view.flatFrom) < 0.01, `the flat map took over at zoom ${back.zoom}, it should do so at ${view.flatFrom}`);
      check(await hasFocus(page.locator('.explore__map .leaflet-control-zoom-in')), 'the keyboard was on the zoom-in button of the globe; after the hand-over it should be on the one of the map');
    });
  }

  await step('globe: the wheel and a double click hand over as well, about the place under the pointer', page, async () => {
    await overHome();
    const opened = await flatNow(page);
    const floor = flatFromFor(opened.box.width, opened.box.height);
    // From one step above the hand-over, with the pointer well away from the middle of the map.
    const start = await flatZoomTo(floor + 1);
    const off = await freePoint(page, start, spread, FLAT_GROUND);
    const held = placeOnFlat(start, off.x, off.y);
    await page.mouse.move(start.x + off.x, start.y + off.y);
    for (let notches = 0; !(await globe(page).count()); notches++) {
      check(notches < 12, 'the wheel never brought the globe');
      check((await flatNow(page)).zoom > floor - 0.01, 'the flat map went out beyond its furthest zoom without the globe taking over');
      await page.mouse.wheel(0, 100);
      await page.waitForTimeout(450);
    }
    const up = await globeAtRest(page);
    const stayed = seenAt(up, held);
    const slipped = Math.hypot(stayed.x - off.x, stayed.y - off.y);
    check(slipped < 10, `the place under the pointer slipped ${slipped.toFixed(0)} px away from it while the wheel turned the map into the globe`);
    check(up.zoom < globeZoomFor(floor, up.lat) - 0.1, `the wheel brought the globe but did not zoom it out: it is at zoom ${up.zoom}`);

    // Two clicks on the globe zoom in about the place they are on. From this close that is back over the hand-over.
    const onGlobe = await freePoint(page, up, spread, GLOBE_GROUND);
    const clicked = placeSeenAt(up, onGlobe.x, onGlobe.y);
    await page.mouse.dblclick(up.x + onGlobe.x, up.y + onGlobe.y);
    const back = await flatAtRest(page);
    check(Math.abs(back.zoom - floor) < 0.01, `after the double click the flat map is at zoom ${back.zoom}, it should take over at ${floor}`);
    const now = seenOnFlat(back, clicked);
    const moved = Math.hypot(now.x - onGlobe.x, now.y - onGlobe.y);
    check(moved < 16, `the place that was double-clicked on the globe is ${moved.toFixed(0)} px from the pointer on the flat map that took over`);

    // With Shift held, two clicks zoom the flat map out, and at its furthest zoom that is the globe again.
    await v.mapAtRest();
    const onFlat = await freePoint(page, back, spread, FLAT_GROUND);
    await page.keyboard.down('Shift');
    await page.mouse.dblclick(back.x + onFlat.x, back.y + onFlat.y);
    await page.keyboard.up('Shift');
    const again = await globeAtRest(page);
    check(Math.abs(again.zoom - (globeZoomFor(floor, again.lat) - GLOBE_STEP)) < 0.05, `Shift and a double click brought the globe at zoom ${again.zoom}, one step out from the flat map is ${(globeZoomFor(floor, again.lat) - GLOBE_STEP).toFixed(2)}`);
    // And two more with Shift zoom the globe out.
    const free = await freePoint(page, again, spread, GLOBE_GROUND);
    await page.keyboard.down('Shift');
    await page.mouse.dblclick(again.x + free.x, again.y + free.y);
    await page.keyboard.up('Shift');
    await page.waitForTimeout(100);
    const further = await globeAtRest(page);
    check(further.zoom < again.zoom - 0.3, `Shift and a double click on the globe left it at zoom ${further.zoom}, it was at ${again.zoom}`);
  });

  await step('globe: a drag turns it with the place that was grabbed staying under the pointer, it glides on when let go, the arrow keys turn it, and north stays up', page, async () => {
    await overHome();
    let view = await wholeWorld();
    const radius = view.radius;
    const around = [
      { x: -0.3, y: 0.25 },
      { x: -0.2, y: 0.4 },
      { x: -0.45, y: 0.1 },
      { x: 0.25, y: 0.3 },
      { x: -0.1, y: -0.3 },
    ].map((share) => ({ x: share.x * radius, y: share.y * radius }));
    // What is painted is the Earth: land where there is land, water where there is water.
    let ground = await groundAgrees(page, view);
    check(ground.wrong.length === 0, `the picture of the globe does not agree with the map of the world: ${ground.wrong.join('; ')}`);
    check(ground.land >= 1 && ground.water >= 1, `too little of the picture could be held against the map of the world: ${ground.land} places on land, ${ground.water} at sea`);

    // Nothing is painted while nothing changes.
    const paints = () =>
      page.evaluate(() => {
        const painted = window.globePaints ?? 0;
        window.globePaints = 0;
        return painted;
      });
    await page.evaluate(() => {
      if (window.globePaintsCounted) return;
      window.globePaintsCounted = true;
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...box) {
        if (this.canvas.classList.contains('globe__canvas')) window.globePaints = (window.globePaints ?? 0) + 1;
        return clear.apply(this, box);
      };
    });
    await paints();
    await page.waitForTimeout(700);
    const idle = await paints();
    check(idle === 0, `the globe was painted ${idle} times in 0.7 s although nothing about it changed`);

    // Take hold of a place and move it: it stays under the pointer, also while the button is still down.
    const from = await freePoint(page, view, around, GLOBE_GROUND);
    const held = placeSeenAt(view, from.x, from.y);
    const to = { x: from.x + 0.4 * radius, y: from.y - 0.2 * radius };
    await page.mouse.move(view.x + from.x, view.y + from.y);
    await page.mouse.down();
    await page.mouse.move(view.x + to.x, view.y + to.y, { steps: 14 });
    await page.waitForTimeout(300);
    const during = await globeNow(page);
    const under = seenAt(during, held);
    const slipped = Math.hypot(under.x - to.x, under.y - to.y);
    check(slipped < 1.5, `the place that was grabbed is ${slipped.toFixed(1)} px from the pointer after the drag`);
    check(under.facing > 0, 'the place that was grabbed went round the back');
    check((await paints()) > 0, 'the drag turned the globe without it being painted anew');
    await page.mouse.up();
    let after = await globeAtRest(page);
    check(after.lat === during.lat && after.lng === during.lng, 'let go while standing still, the globe moved on');
    check(Math.abs(wrapLng(after.lng - view.lng)) > 5, `the drag turned the globe by only ${Math.abs(wrapLng(after.lng - view.lng)).toFixed(1)} degrees`);

    // Let go while it is moving, it turns on by itself for a moment.
    const grab = await freePoint(page, after, around, GLOBE_GROUND);
    await page.mouse.move(after.x + grab.x, after.y + grab.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(after.x + grab.x - i * 0.05 * radius, after.y + grab.y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
    const letGo = await globeNow(page);
    after = await globeAtRest(page);
    const glided = wrapLng(after.lng - letGo.lng);
    check(glided > 0.5, `let go in the middle of a drag to the left the globe should turn on to the east for a moment, it turned ${glided.toFixed(2)} degrees`);

    // The arrow keys turn it as they move the flat map: right shows what lies east, up what lies north.
    await ball.focus();
    const press = async (key) => {
      const before = await globeAtRest(page);
      await page.keyboard.press(key);
      await page.waitForTimeout(80);
      return [before, await globeAtRest(page)];
    };
    // Away from the poles first, where every key has room.
    for (let presses = 0; (await globeAtRest(page)).lat > 30 && presses < 8; presses++) await press('ArrowDown');
    for (let presses = 0; (await globeAtRest(page)).lat < -30 && presses < 8; presses++) await press('ArrowUp');
    const oneStep = (90 / radius) * (180 / Math.PI);
    let [a, b] = await press('ArrowRight');
    const across = oneStep / Math.max(0.2, Math.cos((a.lat * Math.PI) / 180));
    check(Math.abs(wrapLng(b.lng - a.lng) - across) < across * 0.05 && Math.abs(b.lat - a.lat) < 0.01, `the right arrow turned the globe from ${a.lat}, ${a.lng} to ${b.lat}, ${b.lng}: it should show what lies ${across.toFixed(1)} degrees further east`);
    [a, b] = await press('ArrowLeft');
    check(Math.abs(wrapLng(b.lng - a.lng) + across) < across * 0.05 && Math.abs(b.lat - a.lat) < 0.01, `the left arrow turned the globe from ${a.lat}, ${a.lng} to ${b.lat}, ${b.lng}: it should show what lies ${across.toFixed(1)} degrees further west`);
    [a, b] = await press('ArrowUp');
    check(Math.abs(b.lat - a.lat - oneStep) < oneStep * 0.05 && Math.abs(wrapLng(b.lng - a.lng)) < 0.01, `the up arrow turned the globe from ${a.lat}, ${a.lng} to ${b.lat}, ${b.lng}: it should show what lies ${oneStep.toFixed(1)} degrees further north`);
    [a, b] = await press('ArrowDown');
    check(Math.abs(b.lat - a.lat + oneStep) < oneStep * 0.05 && Math.abs(wrapLng(b.lng - a.lng)) < 0.01, `the down arrow turned the globe from ${a.lat}, ${a.lng} to ${b.lat}, ${b.lng}: it should show what lies ${oneStep.toFixed(1)} degrees further south`);
    ground = await groundAgrees(page, b);
    check(ground.wrong.length === 0, `after turning, the picture of the globe does not agree with the map of the world: ${ground.wrong.join('; ')}`);

    // Up and up: it stops over the pole instead of going over the top and showing the world upside down.
    for (let presses = 0; presses < 12; presses++) await page.keyboard.press('Shift+ArrowUp');
    await page.waitForTimeout(80);
    const top = await globeAtRest(page);
    check(top.lat > 85 && top.lat <= 90, `turned north for as long as it goes, the globe looks at latitude ${top.lat}`);
    // A drag down from there, further than the globe is high, cannot take it over the top either.
    await page.mouse.move(top.x, top.y - 0.5 * radius);
    await page.mouse.down();
    await page.mouse.move(top.x, top.y + 0.9 * radius, { steps: 10 });
    await page.waitForTimeout(300);
    await page.mouse.up();
    const over = await globeAtRest(page);
    check(over.lat >= -90 && over.lat <= 90, `after a long drag over the pole the globe looks at latitude ${over.lat}`);
    for (let presses = 0; presses < 3; presses++) await press('ArrowDown');
    const down = await globeAtRest(page);
    check(down.lat < top.lat - 10, `the down arrow should turn the globe south again from the pole, it went from ${top.lat} to ${down.lat}`);
    ground = await groundAgrees(page, down);
    check(ground.wrong.length === 0 && ground.land + ground.water >= 2, `after a turn to the pole and back the picture should still be the Earth the right way up (${ground.land + ground.water} places looked at): ${ground.wrong.join('; ')}`);
  });

  await step('globe: every activity the server lists is in exactly one mark, and the marks of the side that faces show where their places are', page, async () => {
    await overHome();
    let view = await wholeWorld();
    const listed = await listedByServer();
    const byId = new Map(listed.map((activity) => [activity.id, activity]));
    check(listed.length >= 20, `the server lists only ${listed.length} activities for the whole world`);
    check((await headingCount(WORLD_HEADING)) === listed.length, `the list says "${await page.locator('.listhead h1').textContent()}", the server lists ${listed.length}`);
    if (v.phone) check((await page.locator('.viewtoggle').innerText()).includes(String(listed.length)), `the button to the list reads "${await page.locator('.viewtoggle').innerText()}", the world has ${listed.length} activities`);
    // Turn until some of it is on the far side, if it is not already.
    await ball.focus();
    for (let turns = 0; turns < 12 && view.marks.every((mark) => mark.shows); turns++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(80);
      view = await globeAtRest(page);
    }
    const looks = [view];
    // And from the other side of the world, where what was hidden shows.
    for (let turns = 0; turns < 12 && Math.abs(wrapLng(view.lng - looks[0].lng)) < 120; turns++) {
      await page.keyboard.press('Shift+ArrowRight');
      await page.waitForTimeout(80);
      view = await globeAtRest(page);
    }
    looks.push(view);
    let shown = 0;
    let away = 0;
    for (const look of looks) {
      const inMarks = look.marks.flatMap((mark) => mark.ids);
      check(inMarks.length === new Set(inMarks).size, 'an activity is in two marks at once');
      const missing = listed.filter((activity) => !inMarks.includes(activity.id));
      const unknown = inMarks.filter((id) => !byId.has(id));
      check(missing.length === 0 && unknown.length === 0, `${missing.length} of the activities the server lists are in no mark (${missing.slice(0, 3).map((a) => a.title).join(', ')}), and ${unknown.length} marked ones are not on its list`);
      let facing = 0;
      for (const mark of look.marks) {
        // A mark stands in the middle of what it stands for, going by where the server says those are.
        const middle = middleOf(mark.ids.map((id) => byId.get(id)));
        check(kmBetween(middle, mark) < 2, `the mark of ${mark.name} stands ${kmBetween(middle, mark).toFixed(0)} km from the middle of its ${mark.ids.length} activities`);
        const seen = seenAt(look, middle);
        const onScreen = Math.abs(seen.x) < look.box.width / 2 && Math.abs(seen.y) < look.box.height / 2;
        if (seen.facing > FACES_FROM + 0.02 && onScreen) {
          facing += mark.ids.length;
          check(mark.shows, `${mark.name} is on the side that faces (${seen.facing.toFixed(2)}) and does not show`);
          const off = Math.hypot(mark.x - (look.x + seen.x), mark.y - (look.y + seen.y));
          check(off < 1.5, `the mark of ${mark.name} is ${off.toFixed(1)} px from where its place is on the globe`);
        } else if (seen.facing < FACES_FROM - 0.02) {
          check(!mark.shows, `${mark.name} is on the far side (${seen.facing.toFixed(2)}) and shows all the same`);
        }
        if (!mark.shows) continue;
        // What it says: the number of activities, or the one activity and its price.
        if (mark.ids.length > 1) {
          check(mark.number === String(mark.ids.length), `a mark for ${mark.ids.length} activities has "${mark.number}" written on it`);
          check(new RegExp(`^.+: ${mark.ids.length} activities$`).test(mark.name), `a mark for ${mark.ids.length} activities is announced as "${mark.name}": it should name the place and the number`);
        } else {
          const one = byId.get(mark.ids[0]);
          check(mark.number === null && mark.name.startsWith(`${one.title}, `), `the mark of "${one.title}" is announced as "${mark.name}"`);
        }
      }
      // Counted against the server: as many activities show as it lists for the side that faces.
      const counted = showing(look).reduce((sum, mark) => sum + mark.ids.length, 0);
      const edge = look.marks.filter((mark) => Math.abs(seenAt(look, mark).facing - FACES_FROM) <= 0.02).reduce((sum, mark) => sum + mark.ids.length, 0);
      check(counted >= facing && counted <= facing + edge, `the marks that show stand for ${counted} activities, the server lists ${facing} on the side that faces (and ${edge} right on the edge)`);
      shown += showing(look).length;
      away += look.marks.length - showing(look).length;
    }
    check(shown > 0 && away > 0, `seen from two sides the globe showed ${shown} marks and hid ${away}: this check needs some of each`);

    // Pointed at, or reached with the keyboard, a mark says what it stands for in a note that stays on screen.
    view = await globeAtRest(page);
    for (let turns = 0; turns < 12 && !showing(view).some((mark) => seenAt(view, mark).facing > 0.5); turns++) {
      await page.keyboard.press('Shift+ArrowRight');
      await page.waitForTimeout(80);
      view = await globeAtRest(page);
    }
    const mark = showing(view).find((candidate) => seenAt(view, candidate).facing > 0.5);
    check(mark, 'no mark faces the viewer squarely from any side');
    const note = page.locator('.globe__note');
    // The pointer is put where no mark can be: in a corner of the map, beside the Earth. Wherever an earlier step
    // left it, a world full of activities may have turned a mark under it.
    await page.mouse.move(view.box.left + 3, view.box.top + view.box.height - 3);
    await page.waitForTimeout(250);
    check(!(await note.isVisible()), 'a note about a mark shows although no mark is pointed at');
    await page.mouse.move(mark.x, mark.y);
    await note.waitFor();
    const said = (await note.innerText()).replace(/\s+/g, ' ').trim();
    const wanted = mark.ids.length > 1 ? `${mark.ids.length} activities` : byId.get(mark.ids[0]).title;
    check(said.includes(wanted), `the note about ${mark.name} reads "${said}"`);
    await insideScreen(page, note, 'the note about a mark');
    await page.mouse.move(view.x, view.box.top + view.box.height - 4);
    await note.waitFor({ state: 'hidden' });
    // Tab from the globe comes to its marks, which are one stop: at the one nearest the middle of the disc.
    await ball.focus();
    await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement?.classList.contains('globe__mark') && !document.activeElement.hidden), 'Tab from the globe should reach a mark that shows');
    view = await globeAtRest(page);
    const fromMiddle = (one) => Math.hypot(one.x - view.x, one.y - view.y);
    const on = await page.evaluate(() => document.activeElement.dataset.ids);
    const reached = view.marks.find((one) => one.ids.join(' ') === on);
    const middlemost = Math.min(...showing(view).map(fromMiddle));
    check(fromMiddle(reached) <= middlemost + 1, `Tab from the globe came to ${reached.name}, ${Math.round(fromMiddle(reached))} px from the middle of the disc; the nearest mark is ${Math.round(middlemost)} px from it`);
    await note.waitFor();
    await insideScreen(page, note, 'the note about a mark the keyboard is on');
  });

  await step('globe: pressing a mark dives to its place on the flat map, where several activities are all in view and a single one is picked', page, async () => {
    await overHome();
    let view = await wholeWorld();
    const listed = await listedByServer();
    const byId = new Map(listed.map((activity) => [activity.id, activity]));
    // A mark for several activities. From far out it can stand for a whole region, wider than any flat map of this
    // size holds: pressed, the globe comes closer and the mark falls apart into the marks of its places. A mark the
    // flat map can hold takes the visitor down to it. Whatever world the demo made up, the nearest one is tried first.
    const reach = (mark) => Math.max(...mark.ids.map((id) => kmBetween(byId.get(id), mark)));
    const several = (look) => showing(look).filter((mark) => mark.ids.length > 1 && seenAt(look, mark).facing > 0.5).sort((one, other) => reach(one) - reach(other))[0];
    let pressed = several(view);
    check(pressed, `no mark that faces stands for several activities: ${showing(view).map((mark) => `${mark.name} (${reach(mark).toFixed(0)} km)`).join('; ')}`);
    for (let presses = 0; ; presses++) {
      check(presses < 6, `pressing marks for several activities never arrived at the flat map, the last was ${pressed.name}`);
      await page.mouse.click(pressed.x, pressed.y);
      await page.waitForTimeout(900);
      if (!(await globeNow(page))) break;
      // Still the globe: it has come closer, and what the mark stood for is several marks now.
      const closer = await globeAtRest(page);
      check(closer.zoom > view.zoom + 0.2, `${pressed.name} is too wide for one flat map: pressed, the globe should come closer, it went from zoom ${view.zoom} to ${closer.zoom}`);
      const parts = closer.marks.filter((mark) => mark.ids.some((id) => pressed.ids.includes(id)));
      check(parts.length > 1, `${pressed.name} should fall apart into the marks of its places when the globe comes closer, it is still one mark`);
      view = closer;
      pressed = several(view);
      check(pressed, `after coming closer no mark that faces stands for several activities: ${showing(view).map((mark) => mark.name).join('; ')}`);
    }
    const city = pressed;
    let flat = await flatAtRest(page);
    await v.landed();
    flat = await flatNow(page);
    // One city is shown from close up; several places from as close as holds them all.
    if (reach(city) < 60) check(flat.zoom >= 10, `pressing ${city.name} should show its city from close up, the map is at zoom ${flat.zoom}`);
    for (const id of city.ids) {
      const at = seenOnFlat(flat, byId.get(id));
      check(Math.abs(at.x) < flat.box.width / 2 && Math.abs(at.y) < flat.box.height / 2, `"${byId.get(id).title}" was in the mark that was pressed and is not in view on the flat map (${Math.round(at.x)}, ${Math.round(at.y)} from its middle)`);
    }
    const inView = await headingCount(AREA_HEADING);
    check(inView >= city.ids.length, `the mark stood for ${city.ids.length} activities, the list of the flat map counts ${inView} in view`);
    const seen = await pinsOnMap(page);
    // Everything that was pressed has a mark on the flat map, a pin of its own or a number it shares, and that mark
    // stands clear of the bars and the edge. A neighbour that was not in the mark may be cut by the edge.
    const unmarked = city.ids.filter((id) => !seen.ids.includes(id));
    const hidden = city.ids.filter((id) => seen.hiddenIds.includes(id));
    check(unmarked.length === 0 && hidden.length === 0, `after the dive ${unmarked.length} of the ${city.ids.length} activities of the mark have no mark on the map, and ${hidden.length} are under one that is hidden: ${seen.hidden.join('; ')}`);
    // The number beside the map is the sum of the marks in view, on this side of the hand-over as on the other.
    check(inView === seen.inView, `after the dive the list counts ${inView} activities in view, the marks in view stand for ${seen.inView}`);

    // One activity alone on the globe: its title is searched for, and the cities that have one of that name get a mark each.
    const alone = listed.find((activity) => listed.filter((other) => other.title === activity.title && kmBetween(other, activity) < 500).length === 1);
    check(alone, 'no activity has a title of its own within 500 km');
    const search = page.getByLabel('Search activities');
    await search.fill(alone.title);
    const found = await listedByServer(`?q=${encodeURIComponent(alone.title)}`);
    try {
      view = await wholeWorld();
      await page.waitForFunction((n) => new RegExp(`^${n} activit`).test(document.querySelector('.listhead h1')?.textContent ?? ''), found.length);
      view = await globeAtRest(page);
      check(view.marks.flatMap((mark) => mark.ids).length === found.length, `the search finds ${found.length} activities, the globe marks ${view.marks.flatMap((mark) => mark.ids).length}`);
      await ball.focus();
      const single = () => showing(view).find((mark) => mark.ids.length === 1 && mark.ids[0] === alone.id && seenAt(view, mark).facing > 0.3);
      // Where the globe has not turned to it by itself, the keyboard turns it there, wherever on Earth it is. Up or
      // down first: a place far in the south never faces a globe that looks at the north, and how far one press turns
      // sideways depends on how near a pole the globe looks. A press that carries the globe past the place is followed
      // by smaller ones; on a small screen even a small press is a long way, so once those have gone past it twice
      // the place is as near the middle as the keys can bring it that way, and the other way has its turn.
      const past = { lat: 0, lng: 0 };
      const before = { lat: 0, lng: 0 };
      for (let turns = 0; turns < 60 && !single(); turns++) {
        const up = alone.lat - view.lat;
        const sideways = ((alone.lng - view.lng + 540) % 360) - 180;
        const axis = Math.abs(up) > 15 && past.lat < 3 ? 'lat' : 'lng';
        const want = axis === 'lat' ? up : sideways;
        if (before[axis] && Math.sign(want) !== Math.sign(before[axis])) past[axis] += 1;
        before[axis] = want;
        const key = axis === 'lat' ? (want > 0 ? 'ArrowUp' : 'ArrowDown') : want > 0 ? 'ArrowRight' : 'ArrowLeft';
        await page.keyboard.press(past[axis] ? key : `Shift+${key}`);
        await page.waitForTimeout(80);
        view = await globeAtRest(page);
      }
      check(single(), `"${alone.title}" has no mark of its own on the globe: ${view.marks.map((mark) => mark.name).join('; ')}`);
      // It is announced with its price, the same the list has for it.
      if (v.phone) await page.locator('.viewtoggle').click();
      const price = (await page.locator(`#card-${alone.id} .price`).innerText()).trim();
      const where = (await page.locator(`#card-${alone.id} .acard__place`).innerText()).trim();
      if (v.phone) await page.locator('.viewtoggle').click();
      check(single().name === `${alone.title}, ${price}`, `the mark of "${alone.title}" is announced as "${single().name}", the list has its price as "${price}"`);
      check(/^· \S/.test(where), `in the list of the world a card should say where its activity is, this one says "${where}"`);
      // Pressed with the keyboard, it takes the map down to the activity and picks it there.
      // Tab comes to the marks, and from the one it comes to the arrow keys lead to this one.
      const button = page.locator(`.globe__mark[data-ids="${alone.id}"]`);
      await ball.focus();
      await page.keyboard.press('Tab');
      for (let presses = 0; presses < 30 && !(await hasFocus(button)); presses++) {
        const from = await page.evaluate(() => {
          const box = document.activeElement.getBoundingClientRect();
          return document.activeElement.classList.contains('globe__mark') ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
        });
        check(from, `on the way to the mark of "${alone.title}" the keyboard left the marks`);
        const to = single();
        const [right, down] = [to.x - from.x, to.y - from.y];
        await page.keyboard.press(Math.abs(right) >= Math.abs(down) ? (right > 0 ? 'ArrowRight' : 'ArrowLeft') : down > 0 ? 'ArrowDown' : 'ArrowUp');
        view = await globeAtRest(page);
      }
      check(await hasFocus(button), `Tab and the arrow keys never reached the mark of "${alone.title}"`);
      await page.locator('.globe__note').waitFor();
      check((await page.locator('.globe__note').innerText()).includes(price), `the note about "${alone.title}" reads "${(await page.locator('.globe__note').innerText()).replace(/\s+/g, ' ')}", without its price`);
      await page.keyboard.press('Enter');
      await flatAtRest(page);
      await v.mapAtRest();
      flat = await flatNow(page);
      check(flat.zoom >= 14, `the dive to one activity should end close up, the map is at zoom ${flat.zoom}`);
      check(kmBetween(flat, alone) < 0.3, `the dive to "${alone.title}" ended ${kmBetween(flat, alone).toFixed(1)} km from it`);
      await page.locator('.preview', { hasText: alone.title }).waitFor();
      check(await page.evaluate(() => Boolean(document.activeElement?.closest('.explore__map'))), 'the keyboard was on the mark; after the dive it should be on the map, not nowhere');
      check(await hasFocus(map), 'after the dive the keyboard should be on the flat map itself');
    } finally {
      await showMap();
      await search.fill('');
      await page.keyboard.press('Escape');
    }
  });

  await step('globe: the keyboard passes the globe in a few stops, and on its marks the arrow keys step from mark to mark by where they stand', page, async () => {
    await overHome();
    let view = await wholeWorld();
    check(showing(view).length >= 8, `only ${showing(view).length} marks show on the whole Earth over the home city: too few to tell an order from a jumble`);
    /** What the keyboard is on: a mark by the activities it stands for, or one of the other things of the globe, or something outside it. */
    const focusNow = () =>
      page.evaluate(() => {
        const on = document.activeElement;
        if (!on?.closest('.explore__map .globe')) return { outside: true, what: on?.className || on?.tagName };
        return on.classList.contains('globe__mark') ? { mark: on.dataset.ids, name: on.getAttribute('aria-label'), hidden: on.hidden } : { what: on.className };
      });
    const byKey = (seen) => new Map(showing(seen).map((mark) => [mark.ids.join(' '), mark]));
    const ARROWS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    /** How a mark lies from another for an arrow key: how far ahead, how far to the side, and how far in all with the side counting double. */
    const lies = (from, to, [right, down]) => {
      const [x, y] = [to.x - from.x, to.y - from.y];
      const [ahead, beside] = [x * right + y * down, Math.abs(x * down - y * right)];
      return { ahead, beside, far: Math.hypot(ahead, 2 * beside) };
    };
    /** The mark an arrow key should step to: the nearest of those that lie more that way than beside it. */
    const nextTo = (seen, from, arrow) => {
      let best = null;
      for (const mark of showing(seen)) {
        const way = lies(from, mark, ARROWS[arrow]);
        if (mark === from || way.ahead <= 0.5 || way.beside > way.ahead) continue;
        if (!best || way.far < best.far) best = { mark, far: way.far };
      }
      return best?.mark ?? null;
    };
    /**
     * Whether it is beyond doubt, from where the marks stand on screen, what an arrow key does on a mark. The screen
     * has them at tenths of a pixel and the globe decides by its own unrounded numbers: a mark within a pixel of lying
     * as far beside as ahead is that way for the one and not for the other, now and then.
     */
    const beyondDoubt = (seen, from, arrow) => {
      const to = nextTo(seen, from, arrow);
      if (to) {
        const way = lies(from, to, ARROWS[arrow]);
        return way.ahead > 1.5 && way.ahead - way.beside >= 1;
      }
      return !showing(seen).some((mark) => {
        const way = lies(from, mark, ARROWS[arrow]);
        return mark !== from && way.ahead > -0.5 && way.beside <= way.ahead + 1;
      });
    };

    // Tab by Tab from the globe itself until the keyboard is past it: the marks are one stop, whatever their number.
    await ball.focus();
    const stops = [];
    for (let presses = 0; presses < 60; presses++) {
      await page.keyboard.press('Tab');
      const on = await focusNow();
      if (on.outside) break;
      stops.push(on);
    }
    const said = stops.map((stop) => (stop.mark ? `the mark of ${stop.name}` : stop.what)).join(', ');
    check(stops.filter((stop) => stop.mark).length === 1, `on the way past the globe Tab should stop at its marks once, it stopped at: ${said}`);
    check(stops[0].mark && !stops[0].hidden, `the first Tab from the globe should come to a mark, it came to ${said}`);
    check(stops.length <= 4, `it takes ${stops.length + 1} presses of Tab to get past a globe with ${showing(view).length} marks: ${said}`);
    check((await page.locator('.explore__map .globe__mark:not([hidden])[tabindex="0"]').count()) === 1, 'more or less than one mark takes the Tab key');
    // Every mark is still a button with a name of its own for a screen reader, and the globe says how its keys work.
    const named = await page.locator('.explore__map .globe__mark:not([hidden])').evaluateAll((all) => all.filter((mark) => mark.tagName === 'BUTTON' && mark.getAttribute('aria-label')?.trim() && mark.getAttribute('aria-hidden') !== 'true').length);
    check(named === showing(view).length, `${named} of the ${showing(view).length} marks that show are buttons with a name`);
    const hint = await page.evaluate(() => document.getElementById(document.querySelector('.explore__map .globe').getAttribute('aria-describedby'))?.textContent ?? '');
    check(/arrow keys/.test(hint) && /marks/.test(hint) && /Escape/.test(hint), `the globe describes its keys as "${hint.trim()}"`);

    // Back on the marks: Shift+Tab from behind them comes to the same mark, and from there back to the globe itself.
    await ball.focus();
    await page.keyboard.press('Tab');
    const first = await focusNow();
    await page.keyboard.press('Tab');
    check(!(await focusNow()).mark, 'Tab from a mark went to another mark');
    await page.keyboard.press('Shift+Tab');
    check((await focusNow()).mark === first.mark, 'Shift+Tab from behind the marks did not come back to the mark the keyboard had been on');
    await page.keyboard.press('Shift+Tab');
    check(await hasFocus(ball), 'Shift+Tab from a mark should go back to the globe itself');
    await page.keyboard.press('Tab');

    // From mark to mark with the arrow keys, to marks all over the disc: each press steps to the nearest mark that
    // way and leaves the globe as it is turned. The way to each is planned from where the marks stand, over steps
    // that are beyond doubt.
    view = await globeAtRest(page);
    const targets = [...showing(view)].sort((a, b) => Math.atan2(a.y - view.y, a.x - view.x) - Math.atan2(b.y - view.y, b.x - view.x)).filter((mark, i, all) => i % Math.ceil(all.length / 6) === 0);
    // The walk ends on a mark from which the right arrow goes beyond doubt, step by step, to the last mark on the right: that walk comes next.
    const plainToTheRight = (from) => {
      for (let at = from, steps = 0; at && steps < 40; at = nextTo(view, at, 'ArrowRight'), steps++) {
        if (!beyondDoubt(view, at, 'ArrowRight')) return false;
      }
      return true;
    };
    const lastStop = [targets.at(-1), ...showing(view)].find(plainToTheRight);
    check(lastStop, `none of the ${showing(view).length} marks has a way to the right that can be told from where the marks stand`);
    if (lastStop !== targets.at(-1)) targets.push(lastStop);
    let pressed = 0;
    for (const target of targets) {
      for (let presses = 0; presses < 40; presses++) {
        const on = byKey(view).get((await focusNow()).mark);
        check(on, `on the way to ${target.name} the keyboard is not on a mark that shows`);
        if (on === target) break;
        // The first arrow of the shortest way there.
        const from = new Map([[on, null]]);
        const queue = [on];
        let key = null;
        while (queue.length && !key) {
          const at = queue.shift();
          for (const arrow of Object.keys(ARROWS)) {
            const to = nextTo(view, at, arrow);
            if (!to || from.has(to) || !beyondDoubt(view, at, arrow)) continue;
            from.set(to, from.get(at) ?? arrow);
            if (to === target) key = from.get(to);
            queue.push(to);
          }
        }
        check(key, `no arrow keys lead from ${on.name} to ${target.name}`);
        const wanted = nextTo(view, on, key);
        await page.keyboard.press(key);
        pressed++;
        const now = await focusNow();
        const got = byKey(view).get(now.mark);
        check(got && got !== on, `${key} on ${on.name} should step to ${wanted.name}; the keyboard is on ${now.name ?? now.what}`);
        // The mark it came to is that way, and no other mark that way is nearer by more than the width of a hair.
        const way = lies(on, got, ARROWS[key]);
        check(way.ahead > 0 && way.beside <= way.ahead + 3 && way.far <= lies(on, wanted, ARROWS[key]).far + 3, `${key} on ${on.name} stepped to ${got.name}, ${Math.round(way.ahead)} px that way and ${Math.round(way.beside)} beside it; ${wanted.name} is the nearest that way`);
        const after = await globeNow(page);
        check(after.lat === view.lat && after.lng === view.lng && after.zoom === view.zoom, `${key} on a mark with another mark that way turned the globe`);
      }
      check((await focusNow()).mark === target.ids.join(' '), `the arrow keys did not reach ${target.name}`);
      // The mark the keyboard is on says what it is.
      await page.locator('.globe__note').waitFor();
    }
    check(pressed >= 5, `only ${pressed} presses of an arrow key were tried between ${targets.length} marks`);

    // Where no mark lies that way the globe turns on, as it does under the arrow keys on the globe itself, and the keyboard keeps its mark.
    let on = byKey(view).get((await focusNow()).mark);
    for (let presses = 0; presses < 30 && nextTo(view, on, 'ArrowRight'); presses++) {
      await page.keyboard.press('ArrowRight');
      on = byKey(view).get((await focusNow()).mark);
    }
    check(on && !nextTo(view, on, 'ArrowRight'), 'the right arrow never came to the last mark on the right');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    const turned = await globeAtRest(page);
    check(wrapLng(turned.lng - view.lng) > 2, `the right arrow on the last mark on the right should turn the globe on to the east, it went from ${view.lng} to ${turned.lng}`);
    const kept = await focusNow();
    check(kept.mark === on.ids.join(' ') || (kept.what && !kept.outside), `after that turn the keyboard is on ${kept.name ?? kept.what}`);
    // Shift with an arrow turns the globe from a mark as well, whatever lies that way.
    if (kept.mark) {
      await page.keyboard.press('Shift+ArrowLeft');
      await page.waitForTimeout(250);
      const back = await globeAtRest(page);
      check(wrapLng(back.lng - turned.lng) < -2, 'Shift and the left arrow on a mark did not turn the globe');
    }
    // Escape leaves the marks for the globe itself.
    await ball.focus();
    await page.keyboard.press('Tab');
    check((await focusNow()).mark, 'Tab from the globe did not come to a mark after it had been turned');
    await page.keyboard.press('Escape');
    check(await hasFocus(ball), 'Escape on a mark should bring the keyboard back to the globe itself');
  });

  await step('globe: the list of the world begins with what is featured and nearest to the middle of the globe, no title follows itself, and it follows the globe when it is turned', page, async () => {
    await overHome();
    let view = await wholeWorld();
    const listed = await listedByServer();
    const byId = new Map(listed.map((activity) => [activity.id, activity]));
    const showList = async (wanted) => {
      if (v.phone && ((await page.locator('.explore').getAttribute('data-view')) === 'list') !== wanted) await page.locator('.viewtoggle').click();
    };
    /** The cards of the list as they stand, held against the order the list of the world keeps, seen from the middle of the globe. */
    const inOrder = async (seen, when) => {
      await showList(true);
      await page.locator('.explore__list .acard').first().waitFor();
      const cards = (await page.locator('.explore__list .cards > li').evaluateAll((all) => all.map((card) => Number(card.id.replace('card-', ''))))).map((id) => byId.get(id));
      check(cards.length === Math.min(40, listed.length) && cards.every(Boolean) && new Set(cards).size === cards.length, `${when} the list of the world shows ${cards.length} cards of ${listed.length} activities, some twice or unknown to the server`);
      const far = (activity) => kmBetween(seen, activity);
      // What is featured comes first, all of it before anything else.
      const featured = listed.filter((activity) => activity.featured).length;
      cards.forEach((card, i) => check(card.featured === i < featured, `${when} card ${i + 1} of the list of the world is "${card.title}", ${card.featured ? 'featured' : 'not featured'}; ${featured} activities are featured`));
      for (const [i, card] of cards.entries()) {
        const before = cards[i - 1];
        if (!before) continue;
        // No title follows itself: the same sample in four cities is not four lines in a row.
        check(card.title !== before.title, `${when} "${card.title}" follows itself in the list of the world, as cards ${i} and ${i + 1}`);
        // Nearest to the middle of the globe first. A card stands before a nearer one only to keep that one from following its own title.
        if (card.featured === before.featured && far(before) > far(card) + 1) {
          check(cards[i - 2]?.title === card.title, `${when} card ${i} of the list of the world, "${before.title}", is ${Math.round(far(before))} km from the middle of the globe and stands before "${card.title}", which is ${Math.round(far(card))} km from it`);
        }
      }
      // And the very first is the nearest of its kind.
      const nearest = Math.min(...listed.filter((activity) => activity.featured === cards[0].featured).map(far));
      check(far(cards[0]) <= nearest + 1, `${when} the list of the world begins with "${cards[0].title}", ${Math.round(far(cards[0]))} km from the middle of the globe; the nearest of its kind is ${Math.round(nearest)} km from it`);
      return cards;
    };
    const first = await inOrder(view, 'over the home city');
    // The globe is turned a good way round: the list goes round with it.
    await showList(false);
    await ball.focus();
    for (let presses = 0; presses < (v.phone ? 3 : 6); presses++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    const turned = await globeAtRest(page);
    check(Math.abs(wrapLng(turned.lng - view.lng)) > 60, `six presses of the right arrow turned the globe by ${Math.abs(wrapLng(turned.lng - view.lng)).toFixed(0)} degrees only`);
    const then = await inOrder(turned, 'with the globe turned');
    check(then[0].id !== first[0].id, `turned by ${Math.abs(wrapLng(turned.lng - view.lng)).toFixed(0)} degrees, the list of the world still begins with "${then[0].title}"`);
    // However it is ordered, the list is as long as it was, and the button that leads to it says so.
    check((await headingCount(WORLD_HEADING)) === listed.length, `the list says "${await page.locator('.listhead h1').textContent()}", the server lists ${listed.length}`);
    await showList(false);
    if (v.phone) check((await page.locator('.viewtoggle').innerText()).includes(String(listed.length)), `the button to the list reads "${await page.locator('.viewtoggle').innerText()}", the world has ${listed.length} activities`);
  });

  await step('globe: back from an activity that was opened far down the list of the world, the list is where it was left', page, async () => {
    await overHome();
    await wholeWorld();
    if (v.phone) await page.locator('.viewtoggle').click();
    const list = page.locator('.explore__list');
    const cards = list.locator('.cards > li');
    await cards.first().waitFor();
    const total = await headingCount(WORLD_HEADING);
    check(total > 45, `the world has only ${total} activities: this check needs a list that is longer than what it shows at first`);
    check((await cards.count()) === 40, `the list of the world begins with ${await cards.count()} cards`);
    await page.getByRole('button', { name: /^Show \d+ more$/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.explore__list .cards > li').length > 40);
    const shown = await cards.count();
    // An activity far down, in what was added: opened from there.
    const card = cards.nth(shown - 4);
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const id = await card.getAttribute('id');
    const left = await list.evaluate((el) => el.scrollTop);
    check(left > 2000, `card ${shown - 3} of the list of the world is only ${Math.round(left)} px down the list`);
    await card.locator('.acard').click();
    await page.locator('.detail__head h1').waitFor();
    await page.goBack();
    await headingSays(WORLD_HEADING);
    if (v.phone) check((await page.locator('.explore').getAttribute('data-view')) === 'list', 'back from an activity that was opened from the list, the phone shows the map and not the list');
    await cards.first().waitFor();
    await page.waitForTimeout(400);
    check((await cards.count()) === shown, `back from an activity the list of the world shows ${await cards.count()} cards, it was left with ${shown}`);
    const now = await list.evaluate((el) => el.scrollTop);
    check(Math.abs(now - left) <= 2, `back from an activity the list of the world is ${Math.round(now)} px down, it was left ${Math.round(left)} px down`);
    // The card the visitor came back from is before their eyes.
    const [frame, back] = [await list.boundingBox(), await page.locator(`#${id}`).boundingBox()];
    check(back && back.y + back.height > frame.y + 20 && back.y < frame.y + frame.height - 20, 'the card of the activity the visitor came back from is out of sight');
    // The globe is as it was, too, and the list still follows it: scrolled further, it remembers that as well.
    await globeAtRest(page);
    await list.evaluate((el) => el.scrollBy(0, -300));
    await page.waitForTimeout(150);
    // The card nearest the middle of the list is brought to its middle, so that pressing it does not scroll the list
    // any further. Which cards stand there, and how high they are, is different in every world: a card that
    // happened to be in full view after those 300 px was there in most worlds and not in all.
    const inView = await list.evaluate((el) => {
      const frame = el.getBoundingClientRect();
      const fromMiddle = (one) => (one.getBoundingClientRect().top + one.getBoundingClientRect().bottom) / 2 - (frame.top + frame.height / 2);
      const nearest = [...el.querySelectorAll('.cards > li')].reduce((best, one) => (Math.abs(fromMiddle(one)) < Math.abs(fromMiddle(best)) ? one : best));
      el.scrollBy(0, fromMiddle(nearest));
      return nearest.id;
    });
    await page.waitForTimeout(150);
    const further = await list.evaluate((el) => el.scrollTop);
    check(Math.abs(further - left) > 100, `scrolled on, the list of the world is ${Math.round(further)} px down: hardly anywhere else than the ${Math.round(left)} px it was left at before`);
    const [around, chosen] = [await list.boundingBox(), await page.locator(`#${inView}`).boundingBox()];
    check(chosen && Math.abs(chosen.y + chosen.height / 2 - (around.y + around.height / 2)) <= 4, 'the card that was brought to the middle of the list of the world is not there');
    await page.locator(`#${inView} .acard`).click();
    await page.locator('.detail__head h1').waitFor();
    await page.goBack();
    await headingSays(WORLD_HEADING);
    await cards.first().waitFor();
    await page.waitForTimeout(400);
    const again = await list.evaluate((el) => el.scrollTop);
    check(Math.abs(again - further) <= 2, `back a second time the list of the world is ${Math.round(again)} px down, it was left ${Math.round(further)} px down`);
    // A city and the world again is a new look at the world: the list begins at its beginning.
    await showMap();
    await v.jumpTo((await picker.locator('option').evaluateAll((all) => all.map((option) => option.value).filter(Boolean)))[0]);
    await wholeWorld();
    if (v.phone) await page.locator('.viewtoggle').click();
    await cards.first().waitFor();
    check((await cards.count()) === 40, `picked anew, the list of the world begins with ${await cards.count()} cards`);
    await showMap();
  });

  await step('globe: "The whole world" shows the whole Earth, a city leaves it again, and coming back from an activity finds the globe as it was', page, async () => {
    await overHome();
    const options = await picker.locator('option').evaluateAll((all) => all.map((option) => ({ value: option.value, text: option.textContent })));
    check(options[options.length - 1].value === WHOLE_WORLD && options[options.length - 1].text === 'The whole world', `the last entry of the city picker should be "The whole world", it is "${options[options.length - 1].text}"`);
    const visited = await page.evaluate(() => history.length);
    const view = await wholeWorld();
    const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
    check(Math.abs(view.radius - whole) < 1.5, `"The whole world" shows a globe with a radius of ${view.radius} px, the whole Earth on this map is ${whole.toFixed(1)}`);
    check(view.radius <= view.box.width / 2 && view.radius <= view.box.height / 2, 'the whole Earth does not fit the map');
    check((await picker.inputValue()) === '', 'the city picker should show its own name again after the jump');
    if (!v.phone) check((await page.locator('.globe__zoomout').getAttribute('aria-disabled')) === 'true', 'with the whole Earth in view the zoom-out button should say it has run out');
    check((await page.evaluate(() => history.length)) === visited, 'going to the globe added a step to the history: the back button would not leave the map');
    // Picked again while it is up, it stays as it is.
    await picker.selectOption(WHOLE_WORLD);
    await page.waitForTimeout(300);
    check((await globeAtRest(page)).zoom === view.zoom, '"The whole world" picked a second time moved the globe');

    // A city from the picker leaves the globe.
    const city = options.find((option) => option.value && option.value !== WHOLE_WORLD);
    await v.jumpTo(city.value);
    check((await ball.count()) === 0, `after the jump to ${city.text} the globe is still up`);
    const seen = await pinsOnMap(page);
    check(seen.count >= SAMPLES_PER_CITY, `after the jump from the globe to ${city.text} the marks of the map stand for ${seen.count} activities`);
    check(AREA_HEADING.test(await page.locator('.listhead h1').textContent()), `after the jump to ${city.text} the list is headed "${await page.locator('.listhead h1').textContent()}"`);

    // Turned and zoomed a little, then left for an activity from the list: the way back leads to the same globe.
    await wholeWorld();
    await ball.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('=');
    await page.waitForTimeout(300);
    const left = await globeAtRest(page);
    if (v.phone) await page.locator('.viewtoggle').click();
    await page.locator('.explore__list .acard').first().click();
    await page.locator('.detail__head h1').waitFor();
    await page.goBack();
    const again = await globeAtRest(page);
    check(Math.abs(again.lat - left.lat) < 0.01 && Math.abs(wrapLng(again.lng - left.lng)) < 0.01 && Math.abs(again.zoom - left.zoom) < 0.01, `back from an activity the globe looks at ${again.lat}, ${again.lng} from zoom ${again.zoom}; it was left at ${left.lat}, ${left.lng}, ${left.zoom}`);
    await headingSays(WORLD_HEADING);
    // "Go to my location" leaves it as well: the flat map is over the place.
    await showMap();
    await page.getByRole('button', { name: 'Go to my location' }).click();
    const there = await flatAtRest(page);
    check(kmBetween(there, { lat: NOWHERE.latitude, lng: NOWHERE.longitude }) < 5, `"Go to my location" from the globe ended over ${there.lat.toFixed(2)}, ${there.lng.toFixed(2)}`);
  });

  await step('globe: "See the whole world", asked for where nothing is on, shows the whole Earth in place of the list, with the keyboard on the globe', page, async () => {
    await overHome();
    // The visitor's "own location" is the middle of the ocean here.
    await page.getByRole('button', { name: 'Go to my location' }).click();
    const empty = page.locator('.explore__list .empty', { hasText: 'Nothing in this part of the map' });
    await empty.waitFor({ state: 'attached' });
    if (v.phone) await page.locator('.viewtoggle').click();
    const button = empty.getByRole('button', { name: 'See the whole world' });
    await button.focus();
    await page.keyboard.press('Enter');
    await headingSays(WORLD_HEADING);
    const view = await globeAtRest(page);
    const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
    check(Math.abs(view.radius - whole) < 1.5, `"See the whole world" shows a globe with a radius of ${view.radius} px, the whole Earth on this map is ${whole.toFixed(1)}`);
    // The visitor is looking at it: on a phone the list that held the button has made way for the map.
    check((await page.locator('.explore').getAttribute('data-view')) === 'map', 'after "See the whole world" the list is still up');
    const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.globe, .explore__list')?.className ?? 'something else', [view.x, view.y]);
    check(/\bglobe\b/.test(top), `in the middle of the map, where the Earth should be seen, is ${top}`);
    // And the keyboard is on the globe, not on nothing: the arrow keys turn it.
    const on = await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName);
    check(await hasFocus(ball), `after "See the whole world" the keyboard is on ${on}`);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    const after = await globeAtRest(page);
    check(Math.abs(wrapLng(after.lng - view.lng)) > 5, 'the right arrow did not turn the globe after "See the whole world"');
  });

  await step('globe: a search that finds something on the far side only turns the globe to face it, but not under a hand that is turning it, and not when the same question is answered again', page, async () => {
    const search = page.getByLabel('Search activities');
    const countSays = (n) => page.waitForFunction((count) => new RegExp(`^${count} activit(?:y|ies) around the world$`).test(document.querySelector('.listhead h1')?.textContent ?? ''), n);
    /** Turn the globe with the arrow keys towards a place until it shows what is asked of it. */
    const turnUntil = async (place, done) => {
      await ball.focus();
      let view = await globeAtRest(page);
      for (let turns = 0; turns < 60 && !done(view); turns++) {
        const up = place.lat - view.lat;
        await page.keyboard.press(Math.abs(up) > 20 ? (up > 0 ? 'ArrowUp' : 'ArrowDown') : wrapLng(place.lng - view.lng) > 0 ? 'ArrowRight' : 'ArrowLeft');
        await page.waitForTimeout(80);
        view = await globeAtRest(page);
      }
      return view;
    };
    const sameView = (a, b) => Math.abs(a.lat - b.lat) < 0.01 && Math.abs(wrapLng(a.lng - b.lng)) < 0.01 && Math.abs(a.zoom - b.zoom) < 0.01;
    /** The globe has set off, or a mark is in sight already. A globe that does neither is found out by the check that follows. */
    const onItsWay = () =>
      page.waitForFunction(() => document.querySelector('.explore__map .globe')?.dataset.rest === 'false' || document.querySelectorAll('.explore__map .globe__mark:not([hidden])').length > 0, null, { timeout: 4000 }).catch(() => {});
    try {
      await overHome();
      let view = await wholeWorld();
      const listed = await listedByServer();
      // Something that is found in one part of the world only, whatever world this demo has made up.
      const counts = new Map();
      for (const activity of listed) counts.set(activity.title, (counts.get(activity.title) ?? 0) + 1);
      let found = null;
      let title = null;
      for (const candidate of [...counts.keys()].sort((a, b) => counts.get(a) - counts.get(b)).slice(0, 12)) {
        const answer = await listedByServer(`?q=${encodeURIComponent(candidate)}`);
        if (answer.length && answer.every((activity) => kmBetween(activity, answer[0]) < 2000)) [found, title] = [answer, candidate];
        if (found) break;
      }
      check(found, 'no title of this world is found in one part of it only');
      const middle = middleOf(found);
      const farSide = { lat: -middle.lat, lng: wrapLng(middle.lng + 180) };
      const allBehind = (seen) => found.every((activity) => seenAt(seen, activity).facing < -0.2);
      /** The marks of what was found that are seen well: facing the visitor, clear of the edge of the disc, inside the globe's box. */
      const inSight = (seen) =>
        showing(seen).filter((mark) => mark.ids.some((id) => found.some((activity) => activity.id === id)) && seenAt(seen, mark).facing >= 0.3 && Math.abs(mark.x - seen.x) < seen.box.width / 2 - 20 && Math.abs(mark.y - seen.y) < seen.box.height / 2 - 20);
      view = await turnUntil(farSide, allBehind);
      check(allBehind(view), `the arrow keys did not bring "${title}" to the far side: the globe looks at ${view.lat}, ${view.lng}`);

      // The search: all that is found is on the far side, so the globe turns to it, as far in as it was.
      const turned = await watchGlobeViews(page);
      await search.fill(title);
      await countSays(found.length);
      await onItsWay();
      let after = await globeAtRest(page);
      check(inSight(after).length > 0, `"${title}" was searched for with all ${found.length} of it on the far side: the globe looks at ${after.lat.toFixed(1)}, ${after.lng.toFixed(1)}, and ${middle.lat.toFixed(1)}, ${middle.lng.toFixed(1)} is where it is`);
      check(Math.abs(after.zoom - view.zoom) < 0.01, `the turn to what was found changed the zoom from ${view.zoom} to ${after.zoom}`);
      check((await turned()).length >= 3, 'the globe did not fly to what was found, it was simply there');

      // The search is cleared: what is in view is part of the answer, and the globe stays.
      await search.fill('');
      await countSays(listed.length);
      await page.waitForTimeout(600);
      check(sameView(await globeAtRest(page), after), 'clearing the search turned the globe, with a part of the answer in view');

      // The same question answered again turns nothing: the visitor has turned away from what was found, and a
      // filter is switched on and off again before the list asks, so that it asks what it asked before.
      await search.fill(title);
      await countSays(found.length);
      view = await turnUntil(farSide, allBehind);
      check(allBehind(view), `the arrow keys did not bring "${title}" to the far side again: the globe looks at ${view.lat}, ${view.lng}`);
      const pressed = await page.evaluate(async () => {
        const chip = document.querySelector('.chiprow .chip');
        chip.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const on = chip.getAttribute('aria-pressed');
        chip.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
        return [on, chip.getAttribute('aria-pressed')];
      });
      check(pressed[0] === 'true' && pressed[1] === 'false', `a filter pressed twice was ${pressed[0]} and then ${pressed[1]}`);
      await page.waitForTimeout(900);
      await countSays(found.length);
      check(sameView(await globeAtRest(page), view), 'the same question answered again turned the globe away from where the visitor had put it');

      // While the visitor is turning the globe it is theirs: the answer waits until they let go.
      await search.fill('');
      await countSays(listed.length);
      await page.waitForTimeout(600);
      view = await turnUntil(farSide, allBehind);
      check(allBehind(view), `the arrow keys did not bring "${title}" to the far side a third time: the globe looks at ${view.lat}, ${view.lng}`);
      const grip = { x: view.x + 30, y: view.y - 20 };
      await page.mouse.move(grip.x, grip.y);
      await page.mouse.down();
      await page.mouse.move(grip.x + 12, grip.y, { steps: 3 });
      await page.waitForTimeout(150);
      const held = await globeNow(page);
      await search.fill(title);
      await countSays(found.length);
      await page.waitForTimeout(700);
      const still = await globeNow(page);
      check(sameView(still, held), `the globe turned under the pointer that held it: from ${held.lat}, ${held.lng} to ${still.lat}, ${still.lng}`);
      await page.mouse.up();
      await onItsWay();
      after = await globeAtRest(page);
      check(inSight(after).length > 0, `let go of, the globe did not turn to "${title}": it looks at ${after.lat.toFixed(1)}, ${after.lng.toFixed(1)}`);

      // On a phone the search field and the filters lie over the top of the map. What is found under them is not
      // in sight either: closer in, with the only activity that is found there, the globe turns it out from under them.
      if (v.phone) {
        await search.fill('');
        await countSays(listed.length);
        await page.waitForTimeout(600);
        await ball.focus();
        for (let steps = 0; steps < 3; steps++) await page.keyboard.press('=');
        await page.waitForTimeout(300);
        view = await globeAtRest(page);
        const bar = await page.locator('.explore__filters').boundingBox();
        check(view.y - view.radius < bar.y, `three steps in, the Earth does not reach all the way under the filters: its top is at ${Math.round(view.y - view.radius)}, their upper edge at ${Math.round(bar.y)}`);
        // Something that only one search finds, brought under the filters with the arrow keys: sideways first, then up the disc.
        let hidden = null;
        for (const candidate of listed.filter((activity) => counts.get(activity.title) === 1 && activity.lat > -45 && activity.lat < 55).slice(0, 8)) {
          if ((await listedByServer(`?q=${encodeURIComponent(candidate.title)}`)).length === 1) hidden = candidate;
          if (hidden) break;
        }
        check(hidden, 'no activity of this world is the only one a search for its title finds');
        const under = (seen) => {
          const at = seenAt(seen, hidden);
          const [x, y] = [seen.x + at.x, seen.y + at.y];
          return at.facing >= 0.34 && x > bar.x + 30 && x < bar.x + bar.width - 30 && y > bar.y + 12 && y < bar.y + bar.height - 12;
        };
        for (let presses = 0; presses < 60 && !under(view); presses++) {
          const sideways = wrapLng(hidden.lng - view.lng);
          const at = seenAt(view, hidden);
          // The right and left arrows turn the globe until the place is near its middle line; the up arrow brings what is too high down the disc, the down arrow the rest up.
          const tooHigh = view.y + at.y < bar.y + 12 || (at.facing < 0.34 && at.y < 0);
          const key = Math.abs(sideways) > 14 / Math.max(0.3, Math.cos((view.lat * Math.PI) / 180)) ? (sideways > 0 ? 'ArrowRight' : 'ArrowLeft') : tooHigh ? 'ArrowUp' : 'ArrowDown';
          await page.keyboard.press(key);
          await page.waitForTimeout(80);
          view = await globeAtRest(page);
        }
        check(under(view), `the arrow keys did not bring "${hidden.title}" under the filters: it is at ${Math.round(view.x + seenAt(view, hidden).x)}, ${Math.round(view.y + seenAt(view, hidden).y)}, and they end at ${Math.round(bar.y + bar.height)}`);
        await search.fill(hidden.title);
        await countSays(1);
        await onItsWay();
        after = await globeAtRest(page);
        const mark = showing(after).find((one) => one.ids.includes(hidden.id));
        check(mark && seenAt(after, mark).facing >= 0.3 && mark.y > bar.y + bar.height + 8, `"${hidden.title}" was found under the filters and the globe left it there: its mark is at ${mark ? `${Math.round(mark.x)}, ${Math.round(mark.y)}` : 'no place that shows'}, the filters end at ${Math.round(bar.y + bar.height)}`);
      }
    } finally {
      await page.mouse.up();
      await showMap();
      await search.fill('');
    }
  });

  await step('globe: a still field of stars lies around the Earth and never on it, is painted once, and is the same on every visit', page, async () => {
    await overHome();
    let view = await wholeWorld();
    const first = await skyNow(page);
    check(first, 'the globe has no field of stars');
    check(first.under, 'the stars should lie under the Earth, which covers whatever of them is behind it');
    // Around the whole Earth there is sky, and in it a few stars: enough to be seen, few enough to be felt more than seen.
    check(first.stars >= 12, `the sky around the whole Earth has ${first.stars} stars`);
    const share = first.beside / first.sky;
    check(first.beside >= 30 && share < 0.004, `${first.beside} of the ${first.sky} pixels of sky beside the Earth are lit by a star (${(share * 100).toFixed(2)}%): the field should be there, and sparse`);
    check(first.bright >= 1 && first.faint >= 10, `beside the Earth ${first.bright} pixels are bright and ${first.faint} faint: the stars should be of more than one brightness`);
    check(first.uncovered === 0, `${first.uncovered} pixels of a star lie where the Earth is and show through it`);

    // Nothing about the stars moves: turning the globe, zooming it and dragging it paints the Earth and leaves the sky alone.
    await page.evaluate(() => {
      window.skyPaints = 0;
      if (window.skyPaintsCounted) return;
      window.skyPaintsCounted = true;
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...box) {
        if (this.canvas.classList.contains('globe__stars')) window.skyPaints++;
        return clear.apply(this, box);
      };
    });
    await ball.focus();
    for (const key of ['ArrowRight', 'ArrowDown', '=', 'Shift+ArrowLeft', '-']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(80);
      view = await globeAtRest(page);
      const now = await skyNow(page);
      check(now.mark === first.mark, `after "${key}" the stars are not where they were`);
      check(now.uncovered === 0, `after "${key}" ${now.uncovered} pixels of a star show through the Earth`);
    }
    const grab = await freePoint(page, view, [{ x: 0, y: view.radius * 0.4 }, { x: view.radius * 0.3, y: view.radius * 0.3 }, { x: -view.radius * 0.3, y: view.radius * 0.3 }], GLOBE_GROUND);
    await page.mouse.move(view.x + grab.x, view.y + grab.y);
    await page.mouse.down();
    await page.mouse.move(view.x + grab.x - view.radius * 0.3, view.y + grab.y, { steps: 6 });
    await page.mouse.up();
    await globeAtRest(page);
    check((await page.evaluate(() => window.skyPaints)) === 0, `turning, zooming and dragging the globe painted the stars ${await page.evaluate(() => window.skyPaints)} times: they are a still picture`);
    await page.waitForTimeout(500);
    check((await page.evaluate(() => window.skyPaints)) === 0, 'the stars were painted while nothing changed');

    // A map of another size has more or less sky around the same stars, and the size it had gets the sky it had.
    try {
      await page.setViewportSize({ width: size.viewport.width - 40, height: size.viewport.height - 90 });
      await page.waitForFunction((before) => document.querySelector('.explore__map .globe__stars')?.height !== before, first.height);
      await globeAtRest(page);
      const other = await skyNow(page);
      check(other.mark !== first.mark && other.stars > 0 && other.uncovered === 0, `on a smaller map the sky has ${other.stars} stars, ${other.uncovered} of their pixels showing through the Earth`);
      check((await page.evaluate(() => window.skyPaints)) >= 1, 'the map changed its size and the stars were not painted for it');
    } finally {
      await page.setViewportSize(size.viewport);
    }
    await page.waitForFunction((before) => document.querySelector('.explore__map .globe__stars')?.height === before, first.height);
    await globeAtRest(page);
    check((await skyNow(page)).mark === first.mark, 'back at the size it had, the map does not have the sky it had');

    // The same sky on every visit: after the page is loaded anew, and after the globe has gone and come back.
    await page.reload();
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await overHome();
    await wholeWorld();
    check((await skyNow(page)).mark === first.mark, 'after the page was loaded anew the stars are not the same stars');
    const city = (await picker.locator('option').evaluateAll((all) => all.map((option) => option.value))).find((value) => value && value !== WHOLE_WORLD);
    await v.jumpTo(city);
    check((await skyNow(page)) === null, 'the stars are still there over the flat map');
    await wholeWorld();
    check((await skyNow(page)).mark === first.mark, 'the globe came back with other stars');
  });

  await step('globe: on every size of screen nothing is wider than the screen, and nothing lies on the Earth or on anything else', page, async () => {
    try {
      for (const screen of [size.viewport, ...MORE_SCREENS[size.name]]) {
        await page.setViewportSize(screen);
        const on = `on a ${screen.width}x${screen.height} screen`;
        await overHome();
        const view = await wholeWorld();
        await fitsScreen(page, `the globe ${on}`);
        check(view.box.left >= -1 && view.box.left + view.box.width <= screen.width + 1, `the globe runs off the screen ${on}`);
        const boxes = await page.evaluate(() => {
          const all = {};
          for (const selector of ['.explore__filters', '.citypick', '.mapbtn', '.viewtoggle', '.tabbar', '.globe__zoom', '.globe__credit', '.topbar']) {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            if (box && box.width > 0 && box.height > 0) all[selector] = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
          }
          return all;
        });
        // Nothing reaches onto the disc of the Earth.
        for (const [selector, box] of Object.entries(boxes)) {
          const nearest = { x: Math.min(Math.max(view.x, box.left), box.right), y: Math.min(Math.max(view.y, box.top), box.bottom) };
          const gap = Math.hypot(nearest.x - view.x, nearest.y - view.y) - view.radius;
          check(gap >= 0, `${selector} reaches ${Math.round(-gap)} px onto the whole Earth ${on}`);
        }
        // And the globe's own line and buttons keep clear of the app's.
        const meet = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        for (const own of ['.globe__credit', '.globe__zoom']) {
          for (const other of ['.citypick', '.mapbtn', '.viewtoggle', '.tabbar', '.explore__filters', own === '.globe__credit' ? '.globe__zoom' : '.globe__credit']) {
            if (boxes[own] && boxes[other]) check(meet(boxes[own], boxes[other]) <= 0, `${own} and ${other} lie on each other ${on}`);
          }
        }
        check(boxes['.globe__credit'], `the credit for the globe's map does not show ${on}`);
        await insideScreen(page, page.locator('.globe__credit'), `the credit line of the globe ${on}`);
        check(Boolean(boxes['.globe__zoom']) === screen.width > 860, `${on} the globe ${boxes['.globe__zoom'] ? 'has' : 'lacks'} zoom buttons, unlike the flat map`);
        for (const mark of showing(view)) check(mark.x > 0 && mark.x < screen.width, `the mark of ${mark.name} is off the screen ${on}`);
        // The list of the world fits as well.
        if (screen.width <= 860) await page.locator('.viewtoggle').click();
        await page.locator('.explore__list .acard').first().waitFor();
        await fitsScreen(page, `the list of the world ${on}`);
        check(WORLD_HEADING.test(await page.locator('.listhead h1').innerText()), `the list beside the globe is headed "${await page.locator('.listhead h1').innerText()}" ${on}`);
        const more = page.getByRole('button', { name: /^Show \d+ more$/ });
        const cards = await page.locator('.explore__list .acard').count();
        const total = await headingCount(WORLD_HEADING);
        check(cards === total || (cards < total && (await more.count()) === 1), `the list of the world shows ${cards} of ${total} activities and ${await more.count()} buttons for more`);
        if (await more.count()) {
          await more.click();
          await page.waitForFunction((before) => document.querySelectorAll('.explore__list .acard').length > before, cards);
        }
        if (screen.width <= 860) await page.locator('.viewtoggle').click();
      }
    } finally {
      await page.setViewportSize(size.viewport);
    }
  });

  await step('globe: when the window changes its size or the phone is turned, the whole Earth fits its new box, turned as it was, and half-way in it stays half-way in', page, async () => {
    const turned = { width: size.viewport.height, height: size.viewport.width };
    const others = v.phone ? [turned, { width: 360, height: 740 }, { width: 740, height: 360 }] : [{ width: 900, height: 600 }, { width: 1920, height: 1080 }, { width: 700, height: 800 }];
    /** The globe once its box has the size that goes with a size of window, and it has come to rest there. */
    const resized = async (screen) => {
      const before = (await globeNow(page)).box;
      await page.setViewportSize(screen);
      await page.waitForFunction(
        ([width, height]) => {
          const box = document.querySelector('.explore__map .globe')?.getBoundingClientRect();
          return box && (box.width !== width || box.height !== height);
        },
        [before.width, before.height],
      );
      return globeAtRest(page);
    };
    const inBox = (view) => view.x - view.radius >= view.box.left - 0.5 && view.x + view.radius <= view.box.left + view.box.width + 0.5 && view.y - view.radius >= view.box.top - 0.5 && view.y + view.radius <= view.box.top + view.box.height + 0.5;
    try {
      await overHome();
      let view = await wholeWorld();
      const first = view;
      for (const screen of [...others, size.viewport]) {
        view = await resized(screen);
        const on = `after the window became ${screen.width}x${screen.height}`;
        const whole = (WHOLE_EARTH_SHARE / 2) * Math.min(view.box.width, view.box.height);
        check(Math.abs(view.radius - whole) < 1.5, `${on} the Earth has a radius of ${view.radius} px in a box of ${Math.round(view.box.width)}x${Math.round(view.box.height)}: the whole Earth there is ${whole.toFixed(1)}`);
        check(inBox(view), `${on} the Earth is cropped by its box`);
        check(Math.abs(view.lat - first.lat) < 0.01 && Math.abs(wrapLng(view.lng - first.lng)) < 0.01, `${on} the globe looks at ${view.lat}, ${view.lng}; before it looked at ${first.lat}, ${first.lng}`);
        check(view.flatFrom === flatFromFor(view.box.width, view.box.height), `${on} the flat map would take over at zoom ${view.flatFrom}, a map of that size hands over at ${flatFromFor(view.box.width, view.box.height)}`);
        if (screen.width > 860) check((await page.locator('.globe__zoomout').getAttribute('aria-disabled')) === 'true', `${on} the zoom-out button does not say it has run out, with the whole Earth in view`);
        await fitsScreen(page, `the globe ${on}`);
      }
      check(Math.abs(view.zoom - first.zoom) < 0.01, `back at the first size the globe is at zoom ${view.zoom}, it was at ${first.zoom}`);

      // Half-way in: as far in as it was, between the whole Earth and the flat map's scale, and never handed to the flat map by a resize.
      await ball.focus();
      await page.keyboard.press('=');
      await page.keyboard.press('=');
      await page.waitForTimeout(300);
      view = await globeAtRest(page);
      const depthOf = (seen) => {
        const whole = Math.log2((2 * Math.PI * (WHOLE_EARTH_SHARE / 2) * Math.min(seen.box.width, seen.box.height)) / 256);
        return (seen.zoom - whole) / (globeZoomFor(seen.flatFrom, seen.lat) - whole);
      };
      const depth = depthOf(view);
      check(depth > 0.2 && depth < 0.9, `two steps in from the whole Earth the globe is ${depth.toFixed(2)} of the way to the flat map: this check needs it in between`);
      for (const screen of [...others, size.viewport]) {
        const next = await resized(screen);
        const on = `half-way in, after the window became ${screen.width}x${screen.height}`;
        check(Math.abs(depthOf(next) - depth) < 0.02, `${on} the globe is ${depthOf(next).toFixed(2)} of the way in, it was ${depth.toFixed(2)}`);
        check(Math.abs(next.lat - view.lat) < 0.01 && Math.abs(wrapLng(next.lng - view.lng)) < 0.01, `${on} the globe looks at ${next.lat}, ${next.lng}; before it looked at ${view.lat}, ${view.lng}`);
        const flat = await flatNow(page);
        check(flat.hidden && flat.inert, `${on} the flat map is up`);
      }

      // Left with the whole Earth in view for an activity, and back in a window of another size: the whole Earth again.
      await wholeWorld();
      if (v.phone) await page.locator('.viewtoggle').click();
      await page.locator('.explore__list .acard').first().click();
      await page.locator('.detail__head h1').waitFor();
      await page.setViewportSize(others[0]);
      await page.goBack();
      const again = await globeAtRest(page);
      check(Math.abs(again.radius - (WHOLE_EARTH_SHARE / 2) * Math.min(again.box.width, again.box.height)) < 1.5 && inBox(again), `back from an activity in a window of ${others[0].width}x${others[0].height} the Earth has a radius of ${again.radius} px in a box of ${Math.round(again.box.width)}x${Math.round(again.box.height)}`);
    } finally {
      await page.setViewportSize(size.viewport);
      await showMap();
    }
  });

  {
    // A visitor who has asked their system for less motion, in a window of their own; and beside it the same moves with motion, to show the check can tell.
    const calm = await openWindow(browser, size, `${size.name}, reduced motion`, { reducedMotion: 'reduce' });
    const cv = visitor(calm.page, size, baseUrl, true);
    await step('globe: for a visitor who asked for less motion nothing animates, and the same moves do animate for everyone else', calm.page, async () => {
      const moves = async (p, pv) => {
        await pv.openMap();
        if (pv.phone && (await p.locator('.explore').getAttribute('data-view')) === 'list') await p.locator('.viewtoggle').click();
        const views = await watchGlobeViews(p);
        const seen = {};
        // Up it comes, out to the whole Earth.
        await p.locator('.citypick select').selectOption(WHOLE_WORLD);
        await p.waitForTimeout(1200);
        seen.arriving = (await views()).filter((view) => view !== 'no globe').length;
        const at = await globeAtRest(p);
        await p.locator('.explore__map .globe').focus();
        await p.keyboard.press('ArrowRight');
        await p.waitForTimeout(600);
        seen.turning = (await views()).length;
        await p.keyboard.press('=');
        await p.waitForTimeout(600);
        seen.zooming = (await views()).length;
        // A drag that is let go in full swing.
        const from = await freePoint(p, at, [{ x: 0, y: at.radius * 0.5 }, { x: at.radius * 0.3, y: at.radius * 0.4 }, { x: -at.radius * 0.3, y: at.radius * 0.4 }], GLOBE_GROUND);
        await p.mouse.move(at.x + from.x, at.y + from.y);
        await p.mouse.down();
        for (let i = 1; i <= 6; i++) {
          await p.mouse.move(at.x + from.x - i * 0.05 * at.radius, at.y + from.y);
          await p.waitForTimeout(16);
        }
        await p.mouse.up();
        // The last move of the drag is painted in the frame after it; what comes later than that is the globe moving by itself.
        await p.waitForTimeout(70);
        await views();
        await p.waitForTimeout(600);
        seen.gliding = (await views()).length;
        // What the style sheets animate around the globe: how long the longest of it takes, in milliseconds.
        seen.styled = await p.evaluate(() => Math.max(0, ...document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('.explore__map')).map((animation) => Number(animation.effect.getComputedTiming().duration) || 0)));
        // A search for something that is on the far side only: the globe turns to it.
        const now = await globeAtRest(p);
        const ask = (query) => p.evaluate((q) => window.otsDemo.ask(`/activities${q}`), query);
        let behind = null;
        for (const activity of (await ask('')).activities.filter((one) => seenAt(now, one).facing < -0.3).slice(0, 12)) {
          const found = (await ask(`?q=${encodeURIComponent(activity.title)}`)).activities;
          if (found.every((one) => seenAt(now, one).facing < -0.2)) behind = { title: activity.title, found };
          if (behind) break;
        }
        check(behind, 'nothing of this world is found on the far side only');
        // The marks are made anew for the answer, which the watch notes with the view the globe still has: that one is no move.
        await views();
        const before = await p.evaluate(() => ['lat', 'lng', 'zoom'].map((name) => document.querySelector('.explore__map .globe').dataset[name]).join(' '));
        await p.getByLabel('Search activities').fill(behind.title);
        await p.waitForFunction((count) => new RegExp(`^${count} activit(?:y|ies) around the world$`).test(document.querySelector('.listhead h1')?.textContent ?? ''), behind.found.length);
        await p.waitForTimeout(1200);
        seen.finding = (await views()).filter((view) => view !== before).length;
        const turned = await globeAtRest(p);
        seen.found = behind.found.some((one) => seenAt(turned, one).facing >= 0.3);
        await p.getByLabel('Search activities').fill('');
        await p.waitForFunction((count) => !new RegExp(`^${count} activit`).test(document.querySelector('.listhead h1')?.textContent ?? ''), behind.found.length);
        return seen;
      };
      await calm.page.goto(`${baseUrl}?nointro`);
      await pins(calm.page).first().waitFor({ state: 'attached', timeout: 30_000 });
      const still = await moves(calm.page, cv);
      check(still.arriving <= 1, `with less motion asked for, the globe passed through ${still.arriving} views on its way out to the whole Earth: it should be there in one go`);
      check(still.turning <= 1, `with less motion asked for, one press of an arrow key took the globe through ${still.turning} views`);
      check(still.zooming <= 1, `with less motion asked for, one press of the plus key took the globe through ${still.zooming} views`);
      check(still.gliding === 0, `with less motion asked for, the globe turned on by itself after a drag (${still.gliding} views)`);
      check(still.styled <= 1, `with less motion asked for, something around the globe is animated for ${still.styled} ms`);
      check(still.found && still.finding === 1, `with less motion asked for, the globe should be turned to what a search found at once: it passed through ${still.finding} views and what was found ${still.found ? 'faces' : 'does not face'} the visitor`);
      const lively = await moves(page, v);
      check(lively.arriving >= 4 && lively.turning >= 3 && lively.zooming >= 3 && lively.gliding >= 3 && lively.finding >= 3 && lively.found, `without that wish the same moves should animate; the globe passed through ${JSON.stringify(lively)} views`);
    });
    await calm.context.close();
  }

  if (v.phone) {
    // Fingers, in a window that has a touch screen.
    const touch = await openWindow(browser, size, `${size.name}, touch`, { hasTouch: true });
    const tv = visitor(touch.page, size, baseUrl, true);
    await step('globe: two fingers pinch the map into the globe and the globe back into the map, and one finger turns it', touch.page, async () => {
      const p = touch.page;
      await p.goto(`${baseUrl}?nointro`);
      await pins(p).first().waitFor({ state: 'attached', timeout: 30_000 });
      await tv.openMap();
      if ((await p.locator('.explore').getAttribute('data-view')) === 'list') await p.locator('.viewtoggle').click();
      const opened = await flatNow(p);
      const floor = flatFromFor(opened.box.width, opened.box.height);
      // Down to the furthest zoom of the flat map with the keyboard, and from there with two fingers.
      await p.locator('.explore__map .map-canvas').focus();
      let flat = opened;
      for (let presses = 0; Math.abs(flat.zoom - floor) > 0.01; presses++) {
        check(presses < 25, `the keyboard never brought the map to zoom ${floor}`);
        await p.keyboard.press('-');
        await p.waitForTimeout(350);
        flat = await flatNow(p);
      }
      const middle = { x: flat.x, y: flat.y + 40 };
      // Fingers that come together to less than half their distance: more than one zoom step out.
      await pinch(p, middle, 220, 90);
      const up = await globeAtRest(p);
      const pinched = globeZoomFor(floor, flat.lat) + Math.log2(90 / 220);
      check(Math.abs(up.zoom - pinched) < 0.15, `the pinch should leave the globe where the fingers let go of the map, at zoom ${pinched.toFixed(2)}; it is at ${up.zoom}`);
      check(kmBetween(up, flat) < 600, `the pinch brought the globe up ${kmBetween(up, flat).toFixed(0)} km from the middle of the map`);

      // One finger turns the globe, and the place under it stays under it.
      const grab = await freePoint(p, up, [{ x: -50, y: 120 }, { x: 60, y: 130 }, { x: -80, y: -60 }, { x: 40, y: -100 }], GLOBE_GROUND);
      const held = placeSeenAt(up, grab.x, grab.y);
      const cdp = await p.context().newCDPSession(p);
      const finger = (dx) => [{ x: Math.round(up.x + grab.x + dx), y: Math.round(up.y + grab.y), id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: finger(0) });
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: finger(i * 9) });
        await p.waitForTimeout(25);
      }
      await p.waitForTimeout(300);
      const during = await globeNow(p);
      const under = seenAt(during, held);
      check(Math.hypot(under.x - (grab.x + 90), under.y - grab.y) < 2, `the place under the finger is ${Math.hypot(under.x - (grab.x + 90), under.y - grab.y).toFixed(1)} px from it after the drag`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      const turned = await globeAtRest(p);
      check(wrapLng(turned.lng - up.lng) < -2, `a finger moved to the right should turn the globe to show what lies west, it turned ${wrapLng(turned.lng - up.lng).toFixed(1)} degrees`);

      // Two taps zoom in, as on the flat map. The browser aims a finger that comes down just beside something that
      // takes a press at that thing, so a tap that is meant for the ground keeps well clear of every mark.
      const clear = [{ x: 30, y: 100 }, { x: -60, y: 110 }, { x: 50, y: -90 }]
        .concat([110, 70, 140, 40].flatMap((far) => [0, 1, 2, 3, 4, 5, 6, 7].map((eighth) => ({ x: Math.round(far * Math.cos((eighth * Math.PI) / 4)), y: Math.round(far * Math.sin((eighth * Math.PI) / 4)) }))))
        .filter((off) => Math.hypot(off.x, off.y) < turned.radius - 20 && showing(turned).every((mark) => Math.hypot(mark.x - (turned.x + off.x), mark.y - (turned.y + off.y)) > 48));
      check(clear.length, `no point of the globe is 48 px clear of all ${showing(turned).length} marks that show`);
      const tapAt = await freePoint(p, turned, clear, GLOBE_GROUND);
      await p.touchscreen.tap(turned.x + tapAt.x, turned.y + tapAt.y);
      await p.waitForTimeout(90);
      await p.touchscreen.tap(turned.x + tapAt.x, turned.y + tapAt.y);
      await p.waitForTimeout(500);
      const closer = await globeNow(p);
      check(!closer || closer.zoom > turned.zoom + 0.5, `two taps should zoom the globe in, it went from zoom ${turned.zoom} to ${closer && closer.zoom}`);

      // Fingers that move apart bring the globe closer, and past the hand-over the flat map is back.
      for (let pinches = 0; await p.locator('.explore__map .globe:not(.is-leaving)').count(); pinches++) {
        check(pinches < 4, 'spreading two fingers never brought the flat map back');
        const now = await globeAtRest(p);
        await pinch(p, { x: now.x, y: now.y + 40 }, 80, 230);
        await p.waitForTimeout(400);
      }
      const back = await flatAtRest(p);
      check(back.zoom >= floor - 0.01 && back.zoom <= floor + 1.01, `after the pinch the flat map is at zoom ${back.zoom}; it takes over at ${floor}`);
      check(!back.hidden && !back.inert, 'the flat map is back but still out of sight or out of reach');
    });
    await touch.context.close();
  }
}

// ---- The look ---------------------------------------------------------------

/**
 * What the brand's look comes to on this screen, measured from screenshots of it: how bright the page behind
 * everything is on its left and on its right quarter (0 to 255), what share of each quarter its triangles cover, and
 * how bright the O of the logo in the top bar is at each of its two ends.
 */
async function lookOf(page) {
  const drawn = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // The O is a ring round the middle of the first hundred units of the logo's own drawing, open at the bottom, and
  // the middle of its band lies 39 units out. Each end is looked at twenty degrees in from the gap, where the pixels
  // around the spot are still inside the band. The drawing itself says where on the screen that is, so the check
  // does not depend on what the ring is put together from inside the drawing. It is read from the screen as the
  // visitor sees it, before anything is hidden.
  const ends = await page
    .locator('.topbar')
    .getByRole('img', { name: 'OTS' })
    .evaluate((logo) => {
      const toScreen = logo.getScreenCTM();
      // Degrees clockwise from three o'clock: the gap at the bottom runs from 70 to 110.
      return [130, 50].map((degrees) => {
        const turn = (degrees * Math.PI) / 180;
        const spot = new DOMPoint(50 + 39 * Math.cos(turn), 50 + 39 * Math.sin(turn)).matrixTransform(toScreen);
        return { x: Math.floor(spot.x), y: Math.floor(spot.y) };
      });
    });
  const shots = [await page.screenshot()];
  // The page behind everything: all that lies on it is put out of sight, and it is taken once as it is and once
  // without its triangles (every picture among the layers of its background taken away, the fade under them left).
  // Where the two differ, there is a triangle.
  const bare = await page.addStyleTag({ content: 'body > * { visibility: hidden !important }' });
  let plain = null;
  try {
    await drawn();
    shots.push(await page.screenshot());
    const fade = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage.replace(/url\("(?:[^"\\]|\\.)*"\)/g, 'none'));
    plain = await page.addStyleTag({ content: `body::before { background-image: ${fade} !important }` });
    await drawn();
    shots.push(await page.screenshot());
  } finally {
    // Whatever happens, the next check finds the page as it was.
    for (const tag of [plain, bare]) if (tag) await tag.evaluate((el) => el.remove());
    await drawn();
  }
  // The browser reads its own pictures.
  return page.evaluate(
    async ({ shots, ends }) => {
      const [seen, withTriangles, withoutTriangles] = await Promise.all(
        shots.map(async (png) => {
          const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }));
          const canvas = new OffscreenCanvas(picture.width, picture.height);
          const pen = canvas.getContext('2d');
          pen.drawImage(picture, 0, 0);
          return pen.getImageData(0, 0, picture.width, picture.height);
        }),
      );
      const light = (shot, x, y) => 0.2126 * shot.data[(y * shot.width + x) * 4] + 0.7152 * shot.data[(y * shot.width + x) * 4 + 1] + 0.0722 * shot.data[(y * shot.width + x) * 4 + 2];
      const { width, height } = withTriangles;
      /** A quarter of the page's width, from top to bottom. */
      const quarter = (from) => {
        let lightness = 0;
        let covered = 0;
        const columns = Math.floor(width / 4);
        for (let y = 0; y < height; y += 1) {
          for (let x = from; x < from + columns; x += 1) {
            const at = (y * width + x) * 4;
            lightness += light(withTriangles, x, y);
            const differs = [0, 1, 2].reduce((sum, c) => sum + Math.abs(withTriangles.data[at + c] - withoutTriangles.data[at + c]), 0);
            if (differs >= 3) covered += 1;
          }
        }
        return { lightness: lightness / (columns * height), covered: covered / (columns * height) };
      };
      /** An end of the O: the pixel there and the eight around it. */
      const end = ({ x, y }) => [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => light(seen, x + dx, y + dy))).reduce((sum, one) => sum + one, 0) / 9;
      return { left: quarter(0), right: quarter(width - Math.floor(width / 4)), o: { left: end(ends[0]), right: end(ends[1]) } };
    },
    { shots: shots.map((shot) => shot.toString('base64')), ends },
  );
}

// ---- The pages: what stands where, at the widths between a phone and a laptop too ----

/*
 * These come last in a visit: they host one more activity as Demo and send two other members to it, and no check
 * before them counts on what Demo hosts. Each leaves the visitor as Demo and the window at its own size.
 */
async function pageSteps(page, v, size, stamp) {
  const title = `Long table ${size.name} ${stamp}`;
  // Too long for one line of a ticket on any screen.
  const address = 'Back room of the Old Tram Depot, 148 Harbour Road, second floor, through the green door beside the bakery';
  let hosted = '';
  /** The window at another size for as long as `look` takes. */
  const atSize = async (width, height, look) => {
    await page.setViewportSize({ width, height });
    try {
      await look();
    } finally {
      await page.setViewportSize(size.viewport);
    }
  };

  await step('pages: the main button of an empty state stands out from the page at both of its ends', page, async () => {
    await v.become('Demo');
    await v.go(`/no-such-page-${stamp}`);
    const button = page.locator('.empty .btn--primary');
    await button.waitFor();
    await noToasts(page);
    const ends = await endsAgainstThePage(page, button);
    check(ends.left >= 3 && ends.right >= 3, `"${(await button.innerText()).trim()}" should stand out from the page at both ends by 3:1 at least, it does by ${ends.left.toFixed(1)}:1 on the left and ${ends.right.toFixed(1)}:1 on the right`);
  });

  await step('pages: an activity keeps its hours on one line beside the join box on a small laptop, shows its age limit, and tells its host once how many spots are left', page, async () => {
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await v.go('/host');
    await page.locator('.moneyinput input').waitFor();
    // What an earlier check left in the form comes back as a draft. This one starts from an empty form.
    const startOver = page.getByRole('button', { name: 'Start over' });
    if (await startOver.count()) await startOver.click();
    await page.waitForFunction(() => !document.querySelector('.map-canvas--picker .pin-dot'));
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    await page.locator('.map-canvas--picker').click({ position: { x: 150, y: 150 } });
    await page.locator('.map-canvas--picker .pin-dot').waitFor();
    await page.waitForFunction((label) => [...document.querySelectorAll('label.field')].some((f) => f.querySelector('span')?.textContent === label && f.querySelector('input')?.value), 'Address or meeting point');
    await page.getByLabel('Address or meeting point').fill(address);
    await page.locator('.moneyinput input').fill('12');
    await page.getByRole('radio', { name: /ID-verified only/ }).click();
    await page.getByRole('button', { name: '18+' }).click();
    await page.getByRole('button', { name: /^Continue/ }).click();
    await page.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    hosted = v.here();
    await noToasts(page);

    // The age limit in the corner of the picture: its figures against the pill they stand on.
    const age = await page.locator('.hero .tag--age').evaluate((tag) => {
      const levels = (colour) => (colour.match(/[\d.]+/g) ?? []).map(Number);
      const linear = (level) => (level / 255 <= 0.03928 ? level / 255 / 12.92 : ((level / 255 + 0.055) / 1.055) ** 2.4);
      const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      const style = getComputedStyle(tag);
      const [ink, pill] = [levels(style.color), levels(style.backgroundColor)];
      // A pill that lets the picture through is as light as what shows through it: take it over white, the lightest there is in that corner.
      const alpha = pill[3] ?? 1;
      const solid = pill.slice(0, 3).map((level) => level * alpha + 255 * (1 - alpha));
      const [a, b] = [light(ink), light(solid)];
      return { text: tag.textContent, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
    check(age.text === '18+' && age.contrast >= 4.5, `the age limit "${age.text}" should read on its pill at 4.5:1 at least, it does at ${age.contrast.toFixed(1)}:1`);

    // The host's box: how many are in, and what is left said once.
    const box = page.locator('.joinbox');
    const heading = (await box.getByRole('heading').innerText()).trim();
    check(/^\d+ of \d+ going$/.test(heading), `the host's box should say how many of how many are going, it says "${heading}"`);
    const said = ((await box.innerText()).match(/spots? left/g) ?? []).length;
    check(said === 1, `the host's box says how many spots are left ${said} times`);

    // Between a tablet and a laptop the join box still stands beside the facts, and each fact keeps its line.
    const when = (await page.locator('.facts dd').first().evaluate((dd) => dd.firstChild?.textContent ?? '')).trim();
    const looks = async (what) => {
      await fitsScreen(page, `the activity page ${what}`);
      for (const fact of await page.locator('.facts > div').all()) await insideScreen(page, fact, `a fact of the activity ${what}`);
      const lines = await linesOfPhrase(page.locator('.facts dd').first(), when);
      check(lines === 1, `${what} "${when}" stands on ${lines} lines`);
    };
    if (v.phone) await looks('on a phone');
    else {
      for (const width of [880, 1000, 1080]) {
        await atSize(width, 800, async () => {
          const [head, side] = [await page.locator('.detail__head').boundingBox(), await page.locator('.detail__side').boundingBox()];
          check(side.x > head.x + head.width, `at ${width} px the join box should still stand beside the facts`);
          await looks(`at ${width} px`);
        });
      }
    }
  });

  await step('pages: the door list fits the smallest phone, its code field shows its whole hint, and "Check in" stands out from the page', page, async () => {
    check(hosted, 'needs the activity hosted in the check before this one');
    await v.go(`${hosted}/door`);
    const field = page.getByLabel('Ticket code');
    await field.waitFor();
    await page.getByRole('button', { name: 'Add sample guests' }).first().click();
    await page.locator('.door li').first().waitFor();
    await noToasts(page);
    // One guest has arrived: the button of that row says the hour, and is the widest a row can hold.
    await page.locator('.door li').first().getByRole('button', { name: 'Check in' }).click();
    await page.locator('.door li.is-in').first().waitFor();
    const fits = async (what) => {
      await fitsScreen(page, `the door list ${what}`);
      for (const piece of await page.locator('.page > *, .door li, .door li button').all()) await insideScreen(page, piece, `a piece of the door list ${what}`);
      const hint = await field.evaluate((input) => {
        const pen = document.createElement('canvas').getContext('2d');
        const style = getComputedStyle(input);
        pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return { text: input.placeholder, needs: pen.measureText(input.placeholder).width, has: input.clientWidth };
      });
      check(hint.text.includes('Ticket code') && hint.needs <= hint.has, `${what} the hint "${hint.text}" needs ${Math.round(hint.needs)} px and the field has ${Math.round(hint.has)}`);
    };
    await fits(v.phone ? 'on a phone' : 'on a laptop');
    if (v.phone) await atSize(320, 568, () => fits('at 320 px'));
    // The example of a code is still on the page, for whoever has never seen one.
    check((await page.locator('.page .fineprint', { hasText: 'ABCD-2345' }).count()) === 1, 'the door list no longer shows what a ticket code looks like');
    // With a code typed the button can be pressed, and then it has to be told from the page behind it.
    await field.fill('ABCD2345');
    const press = page.locator('.checkin').getByRole('button', { name: 'Check in' });
    check(await press.isEnabled(), 'with a code typed "Check in" should be ready to press');
    const ends = await endsAgainstThePage(page, press);
    check(ends.left >= 3 && ends.right >= 3, `"Check in" should stand out from the page at both ends by 3:1 at least, it does by ${ends.left.toFixed(1)}:1 on the left and ${ends.right.toFixed(1)}:1 on the right`);
    await field.fill('');
  });

  await step('pages: the line under the title of a group breaks between its pieces, never inside the price or the spots', page, async () => {
    check(hosted, 'needs the activity hosted two checks before this one');
    await v.become('Sam');
    try {
      await v.go(hosted);
      await page.getByRole('button', { name: /Party up with friends/ }).click();
      const card = page.locator('.lobby__activity');
      await card.waitFor();
      const line = card.locator('.muted');
      const said = (await line.innerText()).replace(/\s+/g, ' ').trim();
      // The last two of its pieces: "$12 each" and "7 spots left". (The first, the day and the hour, may say "· in 2 h" itself.)
      const [price, spots] = said.split(' · ').slice(-2);
      check(/ each$/.test(price ?? '') && /^\d+ spots? left$/.test(spots ?? ''), `the line under the title should end with the price for each and the spots left, it says "${said}"`);
      // The card is made narrower step by step, down to where the line needs three lines: at none of the widths is a piece torn.
      const full = (await card.boundingBox()).width;
      try {
        for (let width = Math.min(full, 400); width >= 250; width -= 4) {
          await card.evaluate((el, w) => void (el.style.width = `${w}px`), width);
          for (const piece of [price, spots]) {
            const lines = await linesOfPhrase(line, piece);
            check(lines === 1, `in a card of ${width} px "${piece}" is torn over ${lines} lines`);
          }
        }
      } finally {
        await card.evaluate((el) => void (el.style.width = ''));
      }
    } finally {
      // The group is given up again, whatever the check found: Sam goes to this activity alone in the check after this one.
      const giveUp = page.getByRole('button', { name: 'Dissolve the group' });
      if (await giveUp.count()) {
        await giveUp.click();
        await page.locator('.joinbox').waitFor();
        await noToasts(page);
      }
      await v.become('Demo');
    }
  });

  await step('pages: no hour of an activity is torn from its AM or PM, no line of a fact begins with the dash or ends in a scrap, at any width and in wider letters too', page, async () => {
    check(hosted, 'needs the activity hosted three checks before this one');
    // As a guest: the box for joining then says until when a ticket can be given back, which is one more hour on the page.
    await v.become('Sam');
    try {
      // Where a line breaks depends on the letters of the machine: one address stood on five even lines here and on
      // seven with a scrap at the end on another, whose font sets the same words a sixth wider. So every width is
      // looked at three times, twice with the letters set further apart, which is what a wider font does to a line:
      // by 1 px a letter the address above is as long as in the widest font found on the machines that run this, by
      // 2 px a good deal longer.
      const WIDER = [0, 1, 2];
      // Browsers even out the lines of a short text only, six at the most. Beside one another a fact stays within
      // that, or whether it ends in a scrap is a matter of luck.
      const EVENED = 6;
      const looks = async (width, wider, where) => {
        const found = await page.evaluate((wider) => {
          const out = { hours: 0, torn: [], dash: [], scraps: [], lines: 0, across: 0 };
          const parts = [...document.querySelectorAll('.facts, .joinbox')];
          for (const part of parts) part.style.letterSpacing = wider ? `${wider}px` : '';
          try {
            /** The lines a piece of text stands on, from the top: where each begins and ends. */
            const linesOf = (range) => {
              const lines = new Map();
              for (const box of range.getClientRects()) {
                if (!box.width) continue;
                const top = [...lines.keys()].find((t) => Math.abs(t - box.top) < box.height / 2) ?? box.top;
                const line = lines.get(top) ?? { left: box.left, right: box.right };
                lines.set(top, { left: Math.min(line.left, box.left), right: Math.max(line.right, box.right) });
              }
              return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
            };
            for (const part of parts) {
              const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const hour = /\d{1,2}:\d{2}[\s\u202f\u00a0]?[AP]M/g;
                for (let m = hour.exec(node.data); m; m = hour.exec(node.data)) {
                  const range = document.createRange();
                  range.setStart(node, m.index);
                  range.setEnd(node, m.index + m[0].length);
                  out.hours += 1;
                  if (linesOf(range).length > 1) out.torn.push(`"${m[0]}" in "${node.data.trim()}"`);
                }
                // The dash between two hours: the letter before it is on its line.
                const dash = node.data.indexOf('–');
                if (dash > 1) {
                  const range = document.createRange();
                  range.setStart(node, dash - 2);
                  range.setEnd(node, dash + 1);
                  if (linesOf(range).length > 1) out.dash.push(`"${node.data.trim()}"`);
                }
              }
            }
            // What a fact says, and the small line under it: where it needs more than one line, the last is no scrap.
            for (const dd of document.querySelectorAll('.facts dd')) {
              for (const node of [dd.firstChild, dd.querySelector('small')?.lastChild]) {
                if (!node || node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                const widths = linesOf(range).map((line) => line.right - line.left);
                out.lines = Math.max(out.lines, widths.length);
                if (widths.length > 1 && widths[widths.length - 1] < Math.max(...widths) / 3) out.scraps.push(`"${node.data.trim()}" ends in a line of ${Math.round(widths[widths.length - 1])} px under one of ${Math.round(Math.max(...widths))}`);
              }
            }
            // How many facts stand beside one another.
            const tops = [...document.querySelectorAll('.facts > div')].map((fact) => Math.round(fact.getBoundingClientRect().top));
            out.across = tops.filter((top) => top === tops[0]).length;
            return out;
          } finally {
            for (const part of parts) part.style.letterSpacing = '';
          }
        }, wider);
        const at = `at ${width} px${wider ? `, with its letters ${wider} px further apart,` : ''} ${where}`;
        // The start and the end at the least, or nothing was looked at.
        check(found.hours >= 2, `${at} shows ${found.hours} hours, it should show when it starts and when it ends`);
        if (found.torn.length) wrong.push(`${at} tears an hour over two lines: ${found.torn.join('; ')}`);
        if (found.dash.length) wrong.push(`${at} begins a line with the dash between two hours: ${found.dash.join('; ')}`);
        if (found.scraps.length) wrong.push(`${at} ends a fact in a scrap of a line: ${found.scraps.join('; ')}`);
        if (found.across > 1 && found.lines > EVENED) wrong.push(`${at} has a fact of ${found.lines} lines beside the others, more than the ${EVENED} a browser evens out`);
        return found;
      };
      // The activity hosted above, whose address is a long one, and three that every world of the demo begins with:
      // the first that keeps its address until a guest has joined, and the first two that show theirs.
      const world = (await page.evaluate(() => window.otsDemo.ask('/activities'))).activities.sort((one, other) => one.id - other.id);
      const samples = [world.find((a) => a.address === null), ...world.filter((a) => a.address !== null && `/a/${a.id}` !== hosted).slice(0, 2)].filter(Boolean);
      check(samples.length === 3, `the demo should have an activity that keeps its address and two that show theirs, ${samples.length} of the three were found`);
      const pages = [{ path: hosted, where: 'the page of an activity with a long address' }, ...samples.map((a) => ({ path: `/a/${a.id}`, where: `the page of "${a.title}"` }))];
      // Every page and width is looked at before anything is said, so that one report names all that is wrong.
      const wrong = [];
      const seen = { across: 0, under: 0, broken: 0 };
      for (const { path, where } of pages) {
        await v.go(path);
        await page.locator('.joinbox').waitFor();
        await page.locator('.facts dd').first().waitFor();
        for (const width of v.phone ? [320, 360, 390] : [768, 900, 1081, 1180, 1280, 1440, 1920]) {
          await atSize(width, 800, async () => {
            for (const wider of WIDER) {
              const found = await looks(width, wider, where);
              if (found.across > 1) seen.across += 1;
              else seen.under += 1;
              if (found.across > 1 && found.lines > 1) seen.broken += 1;
            }
          });
        }
      }
      check(!wrong.length, wrong.join('\n        '));
      // Both ways the facts can stand have to have been looked at, and beside one another a fact has to have needed a
      // second line somewhere: otherwise nothing above was put to the test.
      check(seen.under > 0, 'on none of the pages the facts of an activity stood under one another, so this check has not looked at that');
      if (!v.phone) check(seen.across > 0 && seen.broken > 0, `the facts stood beside one another ${seen.across} times and a fact needed a second line there ${seen.broken} times, so this check has shown nothing of that`);
    } finally {
      await v.become('Demo');
    }
  });

  await step('pages: the payment sheet says the name of a card on one line and what the card does on one line, on the narrowest phone too', page, async () => {
    check(hosted, 'needs the activity hosted four checks before this one');
    await v.become('Sam');
    try {
      await v.go(hosted);
      await page.getByRole('button', { name: /^Join · / }).click();
      const sheet = page.getByRole('dialog', { name: 'Get your spot' });
      await sheet.waitFor();
      const cards = sheet.locator('.method');
      check((await cards.count()) >= 2, 'the payment sheet of the demo should offer two cards');
      const looks = async (what) => {
        for (const card of await cards.all()) {
          const [name, does] = [(await card.locator('.method__label').innerText()).trim(), (await card.locator('.method__hint').innerText()).trim()];
          check(name && does, `a card of the payment sheet has no name or says nothing about itself ${what}`);
          const [nameLines, doesLines] = [await linesOfPhrase(card, name), await linesOfPhrase(card, does)];
          check(nameLines === 1, `${what} the name of the card "${name}" stands on ${nameLines} lines`);
          check(doesLines === 1, `${what} "${does}" under the card "${name}" stands on ${doesLines} lines`);
          await insideScreen(page, card, `the card "${name}" ${what}`);
        }
        await fitsScreen(page, `the payment sheet ${what}`);
      };
      await looks(v.phone ? 'on a phone' : 'on a laptop');
      if (v.phone) await atSize(320, 568, () => looks('at 320 px'));
      // The second card can still be picked, by its name.
      await sheet.getByRole('radio', { name: /0002/ }).check();
      check(await cards.nth(1).evaluate((card) => card.classList.contains('is-on')), 'the second card was pressed and is not the one picked');
    } finally {
      // The sheet is closed whatever the check found: left open, it lies over the button that leads back to Demo.
      const open = page.getByRole('dialog', { name: 'Get your spot' });
      if (await open.count()) {
        await page.keyboard.press('Escape');
        await open.waitFor({ state: 'detached' });
      }
      await v.become('Demo');
    }
  });

  await step('pages: on a ticket a long address stands beside its pin, and a wallet entry keeps its date in sight', page, async () => {
    check(hosted, 'needs the activity hosted five checks before this one');
    await v.become('Sam');
    try {
      await v.go(hosted);
      await page.getByRole('button', { name: /^Join · / }).click();
      await page.getByRole('dialog', { name: 'Get your spot' }).getByRole('button', { name: /^Pay / }).click();
      await page.locator('.joinbox--in').waitFor();
      await noToasts(page);
      await v.go('/tickets');
      const ticket = page.locator('.ticket', { has: page.locator('.ticket__title', { hasText: title }) });
      await ticket.waitFor();
      const where = ticket.locator('.ticket__fact', { hasText: 'Harbour Road' });
      // The pin and the first word of the address are on one line: the address did not go under the pin as a whole.
      const beside = await where.evaluate((fact) => {
        const pin = fact.querySelector('svg').getBoundingClientRect();
        const walker = document.createTreeWalker(fact, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.data.trim()) node = walker.nextNode();
        const range = document.createRange();
        range.setStart(node, node.data.search(/\S/));
        range.setEnd(node, node.data.search(/\S/) + 1);
        const first = range.getBoundingClientRect();
        return { pin: [Math.round(pin.top), Math.round(pin.bottom)], word: [Math.round(first.top), Math.round(first.bottom)], level: first.top < pin.bottom && first.bottom > pin.top && first.left > pin.right };
      });
      check(beside.level, `the address of the ticket should begin beside its pin: the pin lies from ${beside.pin[0]} to ${beside.pin[1]} px down the screen, the first word from ${beside.word[0]} to ${beside.word[1]}`);
      check((await where.getByRole('link', { name: 'Directions' }).count()) === 1, 'the ticket lost its link to directions');
      await fitsScreen(page, 'the tickets page');

      await v.go('/wallet');
      const entry = page.locator('.entries li', { hasText: title }).first();
      await entry.waitFor();
      // The hour the ticket was paid at: every letter of it lies inside the row and inside whatever cuts its line short.
      const date = await entry.evaluate((row) => {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const found = /\d{1,2}:\d{2}/.exec(node.data);
          if (!found) continue;
          const range = document.createRange();
          range.setStart(node, found.index);
          range.setEnd(node, node.data.length);
          const box = range.getBoundingClientRect();
          for (let around = node.parentElement; around; around = around === row ? null : around.parentElement) {
            const frame = around.getBoundingClientRect();
            if (box.right > frame.right + 1 || box.left < frame.left - 1) return { said: node.data, cut: around.className || around.tagName };
          }
          return { said: node.data, cut: null };
        }
        return { said: null, cut: null };
      });
      check(date.said !== null, 'the wallet entry of the ticket says no hour');
      check(date.cut === null, `the date of the wallet entry, "${date.said}", runs out of its line and is cut off (by "${date.cut}")`);
      await fitsScreen(page, 'the wallet');
    } finally {
      await v.become('Demo');
    }
  });

  await step('pages: the host form names a country that takes "the" with it', page, async () => {
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await v.go('/host');
    await page.locator('.moneyinput input').waitFor();
    const startOver = page.getByRole('button', { name: 'Start over' });
    if (await startOver.count()) await startOver.click();
    await page.waitForFunction(() => !document.querySelector('.map-canvas--picker .pin-dot'));
    await v.pinAt('check new york');
    const note = page.locator('#price-money');
    await page.waitForFunction(() => /Your pin is in/.test(document.querySelector('#price-money')?.textContent ?? ''));
    const said = (await note.innerText()).replace(/\s+/g, ' ').trim();
    check(said === 'Your pin is in the United States, so guests pay in US dollars.', `with the pin in New York the form says "${said}"`);
  });
}

// ---- Places that stand close together on the flat map ----------------------

/**
 * Watch the marks of the flat map from frame to frame. The answer, asked for later, has an entry for every frame
 * in which they moved: the zoom the map said it had arrived at by then. While the map flies, that is still the
 * zoom it left, since Leaflet says where it is only once it has landed. So a jump is a move or two, all at the
 * new zoom, and a flight is many moves at the old one.
 */
async function watchFlatMoves(page) {
  await page.evaluate(() => {
    const map = document.querySelector('.explore__map');
    const zoomNow = () => {
      const found = /scale\(([-+\d.e]+)\)/.exec(map.querySelector('.leaflet-proxy')?.style.transform ?? '');
      return found ? Math.round((Math.log2(Number(found[1])) + 1) * 100) / 100 : null;
    };
    const look = () => [...map.querySelectorAll('.leaflet-marker-icon')].map((el) => el.style.transform).join(' ');
    const watch = (window.flatMoves = { moves: [], last: look() });
    const frame = () => {
      if (window.flatMoves !== watch) return;
      const now = look();
      if (now !== watch.last) watch.moves.push(zoomNow());
      watch.last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return () =>
    page.evaluate(() => {
      const { moves } = window.flatMoves;
      window.flatMoves = null;
      return moves;
    });
}

/**
 * The marks of the flat map that share a number: what they have to be at every zoom, what a press of one does, by
 * mouse, finger and keyboard, and what becomes of places no zoom can part. `page` is the window of the visit,
 * with whatever the checks before these left in its world; some of these open a window, and a world, of their own.
 */
async function groupSteps(browser, page, v, size, stamp) {
  const canvas = (p) => p.locator('.explore__map .map-canvas');
  const headingCount = async (p) => Number(AREA_HEADING.exec((await p.locator('.listhead h1').textContent()).trim())?.[1]);
  /** The map itself, not the list: on a phone the two share the screen. */
  const showMap = async (p) => {
    if (v.phone && (await p.locator('.explore').getAttribute('data-view')) === 'list') await p.locator('.viewtoggle').click();
  };
  /** A window of its own on a world of its own, with the map over the home city. */
  const freshWorld = async (label, more = {}) => {
    const opened = await openWindow(browser, size, `${size.name}, ${label}`, more);
    const pv = visitor(opened.page, size, baseUrl, true);
    await opened.page.goto(`${baseUrl}?nointro`);
    await pins(opened.page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await pv.openMap();
    await showMap(opened.page);
    return { ...opened, pv };
  };
  /** Zoom the flat map with the keyboard, a step at a time, until it is at a zoom and the list beside it has caught up. */
  const zoomTo = async (p, pv, zoom) => {
    await canvas(p).focus();
    let flat = await flatNow(p);
    for (let presses = 0; Math.abs(flat.zoom - zoom) > 0.01; presses++) {
      check(presses < 25, `the keyboard never brought the map to zoom ${zoom}, it is at ${flat.zoom}`);
      await p.keyboard.press(flat.zoom > zoom ? '-' : '=');
      await p.waitForTimeout(350);
      flat = await flatNow(p);
    }
    await pv.landed();
    // A mark under the pointer is drawn larger: keep the pointer off the map.
    await p.mouse.move(1, 1);
    return flat;
  };
  /** Zoom in with the keyboard until the map goes no closer. */
  const zoomAllTheWayIn = async (p, pv) => {
    await canvas(p).focus();
    let flat = await flatNow(p);
    for (let presses = 0; presses < 20; presses++) {
      await p.keyboard.press('=');
      await p.waitForTimeout(350);
      const now = await flatNow(p);
      if (now.zoom === flat.zoom) break;
      flat = now;
    }
    await pv.landed();
    await p.mouse.move(1, 1);
    return flat;
  };
  /** The furthest zoom the flat map shows before it hands over to the globe. */
  const furthest = async (p) => {
    const flat = await flatNow(p);
    return flatFromFor(flat.box.width, flat.box.height);
  };
  /** The marks with a number that a press flies in to, the one that stands for the most first: those that are in view and clear of the bars. */
  const numbersIn = (seen) => {
    const hidden = new Set(seen.hiddenIds);
    return seen.groups.filter((group) => !group.asList && group.own && !group.ids.some((id) => hidden.has(id))).sort((a, b) => b.count - a.count);
  };
  /**
   * What has to hold of the marks at any zoom, in any world: no two lie on each other, a press on the middle of
   * a round one is its own, every activity has exactly one mark, every number is well made, and the list beside
   * the map names what the marks in view stand for, no more and no less.
   */
  const marksAgree = async (p, where) => {
    const seen = await pinsOnMap(p);
    const at = `${where} (zoom ${seen.zoom})`;
    check(seen.stacked.length === 0, `${at} marks lie on each other: ${seen.stacked.slice(0, 4).join('; ')}${seen.stacked.length > 4 ? ` and ${seen.stacked.length - 4} more pairs` : ''}`);
    check(seen.taken.length === 0, `${at} a press on the middle of a dot or a number goes to something else: ${seen.taken.join('; ')}`);
    check(new Set(seen.ids).size === seen.ids.length, `${at} ${seen.ids.length - new Set(seen.ids).size} activities have more than one mark`);
    for (const group of seen.groups) wellMade(group, at);
    const cards = await p.locator('.explore__list .cards > li').evaluateAll((items) => items.map((item) => Number(item.id.replace('card-', ''))));
    const listed = await headingCount(p);
    const [marked, inList] = [new Set(seen.idsInView), new Set(cards)];
    const unlisted = [...marked].filter((id) => !inList.has(id));
    const unmarked = [...inList].filter((id) => !marked.has(id));
    check(listed === seen.inView && unlisted.length === 0 && unmarked.length === 0, `${at} the list says ${listed} and has ${cards.length} cards, the marks in view stand for ${seen.inView}; ${unlisted.length} of those are not in the list, and ${unmarked.length} of the list have no mark in view`);
    return seen;
  };
  /** Every activity the server lists that the map shows the place of has a mark: none falls out between the pins and the numbers. */
  const nothingLost = async (p, seen, where) => {
    const flat = await flatNow(p);
    const listed = (await p.evaluate(() => window.otsDemo.ask('/activities'))).activities;
    const onMap = listed.filter((activity) => {
      const at = seenOnFlat(flat, activity);
      return Math.abs(at.x) < flat.box.width / 2 && Math.abs(at.y) < flat.box.height / 2;
    });
    const marked = new Set(seen.ids);
    const lost = onMap.filter((activity) => !marked.has(activity.id));
    check(onMap.length > 0 && lost.length === 0, `${where} (zoom ${seen.zoom}) ${lost.length} of the ${onMap.length} activities whose place the map shows have no mark: ${lost.slice(0, 3).map((activity) => `"${activity.title}"`).join(', ')}`);
  };
  /** Wait until the map has stopped after a press, and for the list beside it. */
  const settled = async (p, pv) => {
    await p.waitForTimeout(250);
    await pv.landed();
    await p.mouse.move(1, 1);
  };

  await step('groups: at five zooms from a city to a continent, in three worlds, no two marks lie on each other and every activity in view is counted once, by the map as by the list', page, async () => {
    for (let world = 1; world <= 3; world++) {
      const { context, page: p, pv } = await freshWorld(`world ${world} for the groups`);
      try {
        const from = (await flatNow(p)).zoom;
        const to = await furthest(p);
        check(from - to >= 6, `expected the home city from close up and a continent far out, the map is at zoom ${from} and goes out to ${to}`);
        let numbers = 0;
        // From the zoom of the city out to the furthest the flat map goes, in four even strides.
        for (const zoom of [0, 1, 2, 3, 4].map((stride) => Math.round(from - (stride * (from - to)) / 4))) {
          await zoomTo(p, pv, zoom);
          const where = `in world ${world}`;
          const seen = await marksAgree(p, where);
          await nothingLost(p, seen, where);
          numbers += seen.groups.length;
          // From a continent away a city is no heap of dots: what stands in it shares a number.
          if (zoom === to) check(seen.groups.some((group) => group.count >= SAMPLES_PER_CITY / 2), `${where} from zoom ${zoom} no number stands for most of a city: the marks are ${seen.groups.map((group) => group.written).join(', ') || 'all single'}`);
        }
        check(numbers > 0, `in world ${world} no two activities ever shared a mark`);
      } finally {
        await context.close();
      }
    }
  });

  await step('groups: a number that is pressed flies in and falls apart with nothing lost, and pressing again and again ends in single pins or in a list', page, async () => {
    await v.openMap();
    await showMap(page);
    const errors = problems.length;
    await zoomTo(page, v, (await furthest(page)) + 1);
    let seen = await marksAgree(page, 'before the first press');
    const first = numbersIn(seen)[0];
    check(first && first.count >= SAMPLES_PER_CITY / 2, `expected a number for most of a city from this far out, the numbers in view are ${numbersIn(seen).map((group) => group.written).join(', ') || 'none'}`);
    let pressed = first;
    let last = first;
    for (let presses = 1; pressed; presses++) {
      check(presses <= 12, `after ${presses - 1} presses the places of the first number still share marks that zoom in: ${numbersIn(seen).map((group) => group.written).join(', ')}`);
      const before = seen;
      last = pressed;
      await page.mouse.click(pressed.x, pressed.y);
      await settled(page, v);
      seen = await marksAgree(page, `after press ${presses}, on the ${pressed.written}`);
      check(seen.zoom >= before.zoom + 1, `press ${presses} on the ${pressed.written} should bring the map closer, it went from zoom ${before.zoom} to ${seen.zoom}`);
      // What the number stood for is still all there, in view and clear of the bars, under more marks than one.
      const parts = [...seen.pins, ...seen.groups].filter((mark) => mark.ids.some((id) => pressed.ids.includes(id)));
      const held = parts.flatMap((mark) => mark.ids).filter((id) => pressed.ids.includes(id));
      check(held.length === pressed.count, `the ${pressed.written} was pressed, and ${held.length} of its activities have a mark afterwards`);
      check(parts.length >= 2, `the ${pressed.written} was pressed and is still one mark, a ${parts[0]?.written ?? 'pin'}, at zoom ${seen.zoom}`);
      const gone = pressed.ids.filter((id) => !seen.idsInView.includes(id) || seen.hiddenIds.includes(id));
      check(gone.length === 0, `after the press on the ${pressed.written}, ${gone.length} of its activities are out of view or under a bar: ${seen.hidden.join('; ')}`);
      // The next press is on the largest of the numbers it fell apart into.
      pressed = numbersIn(seen).find((group) => group.ids.some((id) => last.ids.includes(id)));
    }
    // Where it ends, each place of the last number that was pressed has a pin or a dot of its own, or is under a number that offers a list.
    const single = new Set(seen.pins.map((pin) => pin.id));
    const asList = new Set(seen.groups.filter((group) => group.asList).flatMap((group) => group.ids));
    const neither = last.ids.filter((id) => !single.has(id) && !asList.has(id));
    check(neither.length === 0, `pressing again and again should end in single pins or in a list; ${neither.length} activities of the last number, a ${last.written}, are under a number that does neither`);
    check(problems.length === errors, `pressing the numbers left errors behind: ${problems.slice(errors).join(' | ')}`);
  });

  await step('groups: a double click on a number, a second press in the middle of the flight and a key held down are one press of it, and the map ends where one press takes it', page, async () => {
    await v.openMap();
    await showMap(page);
    const errors = problems.length;
    const far = (await furthest(page)) + 1;
    const markOf = (p, group) => p.locator(`.explore__map .pin-group[data-ids="${group.ids.join(' ')}"]`);
    /** From far out again, the map's middle where it is: the number to press, the largest in view or the one that was pressed before. */
    const fromFar = async (p, pv, same) => {
      await zoomTo(p, pv, far);
      const numbers = numbersIn(await pinsOnMap(p));
      const number = same ? numbers.find((group) => group.ids.join(' ') === same.ids.join(' ')) : numbers[0];
      check(number && number.count >= SAMPLES_PER_CITY / 2, same ? `the ${same.written} that was pressed before should stand there again from zoom ${far}; the numbers in view are ${numbers.map((group) => group.written).join(', ') || 'none'}` : `expected a number for most of a city from this far out, the numbers in view are ${numbers.map((group) => group.written).join(', ') || 'none'}`);
      return number;
    };
    /** Do something to a number and say where the map is once it has come to rest, and what is open then. */
    const after = async (p, pv, number, act) => {
      await act(number);
      await p.waitForTimeout(600);
      await settled(p, pv);
      const [flat, seen] = [await flatNow(p), await pinsOnMap(p)];
      return { flat, inView: number.ids.filter((id) => seen.idsInView.includes(id)).length, open: (await p.locator('.preview').count()) + (await p.getByRole('dialog').count()) };
    };
    /** Whatever was done to the number, the map is where one press of it took it, with all of it in view and nothing opened on the way. */
    const asOnePress = (now, one, number, what) => {
      const off = seenOnFlat(one.flat, now.flat);
      check(now.flat.zoom === one.flat.zoom && Math.hypot(off.x, off.y) < 2, `${what} on the ${number.written} should end where one press of it ends, at zoom ${one.flat.zoom}; it ended at zoom ${now.flat.zoom}, ${Math.round(Math.hypot(off.x, off.y))} px from there`);
      check(now.inView === number.count, `after ${what} on the ${number.written}, ${now.inView} of its activities are in view`);
      check(now.open === 0, `${what} on the ${number.written} opened ${now.open} previews or lists on the way`);
    };
    // One press brings the map's middle over the places of the number. From far out again, every try begins at the same view.
    const first = await fromFar(page, v);
    await after(page, v, first, (number) => page.mouse.click(number.x, number.y));
    const one = await after(page, v, await fromFar(page, v, first), (number) => page.mouse.click(number.x, number.y));
    check(one.flat.zoom >= far + 1 && one.inView === first.count, `one press on the ${first.written} should bring all of it closer, the map went from zoom ${far} to ${one.flat.zoom} with ${one.inView} of them in view`);
    const tries = {
      // The two clicks of a double click and what the browser says after them: the map would zoom a step about the pointer and stop the flight.
      'a double click': (number) => page.mouse.dblclick(number.x, number.y),
      // By then the number has fallen apart, and other marks pass under the pointer.
      'a second press a third of a second after the first': async (number) => {
        await page.mouse.click(number.x, number.y);
        await page.waitForTimeout(330);
        await page.mouse.click(number.x, number.y);
      },
      // The key repeats for longer than the flight lasts: the mark the keyboard is on by then hears every repeat.
      'Enter held down': async (number) => {
        await page.keyboard.press('Shift');
        await markOf(page, number).focus();
        await page.keyboard.down('Enter');
        for (let repeats = 0; repeats < 36; repeats++) {
          await page.waitForTimeout(33);
          await page.keyboard.down('Enter');
        }
        await page.keyboard.up('Enter');
      },
    };
    for (const [what, act] of Object.entries(tries)) asOnePress(await after(page, v, await fromFar(page, v, first), act), one, first, what);

    // The map has its own double click back: on free ground it zooms a step closer, as it always did.
    const before = await flatNow(page);
    const ground = await freePoint(page, before, [{ x: 0, y: before.box.height / 4 }, { x: -before.box.width / 4, y: before.box.height / 5 }, { x: before.box.width / 4, y: before.box.height / 5 }], FLAT_GROUND);
    await page.mouse.dblclick(before.x + ground.x, before.y + ground.y);
    await page.waitForTimeout(500);
    await settled(page, v);
    check((await flatNow(page)).zoom === before.zoom + 1, `a double click on the map itself should still zoom a step closer, the map went from zoom ${before.zoom} to ${(await flatNow(page)).zoom}`);

    // A pin is a button as a number is: the space bar presses it, once however long it is held, and scrolls nothing.
    const seen = await pinsOnMap(page);
    const pin = seen.pins.find((one) => !seen.hiddenIds.includes(one.id) && (one.dot ? one.own : true));
    check(pin, 'expected a pin in view from close up');
    await page.keyboard.press('Shift');
    await page.locator(`.explore__map .pin-anchor[data-id="${pin.id}"]`).focus();
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await page.locator('.preview .acard', { hasText: pin.title }).waitFor();
    check((await page.evaluate(() => window.scrollY)) === 0, 'the space bar on a pin scrolled the page');
    await page.getByRole('button', { name: 'Close preview' }).click();

    if (v.phone) {
      // Two taps of a finger in a row, on a screen that is touched.
      const touch = await freshWorld('touch for a double tap', { hasTouch: true });
      try {
        const [p, pv] = [touch.page, touch.pv];
        const tapped = await fromFar(p, pv);
        await after(p, pv, tapped, (number) => p.touchscreen.tap(number.x, number.y));
        const tap = await after(p, pv, await fromFar(p, pv, tapped), (number) => p.touchscreen.tap(number.x, number.y));
        const twice = await after(p, pv, await fromFar(p, pv, tapped), async (number) => {
          await p.touchscreen.tap(number.x, number.y);
          await p.waitForTimeout(120);
          await p.touchscreen.tap(number.x, number.y);
        });
        asOnePress(twice, tap, tapped, 'a double tap');
      } finally {
        await touch.context.close();
      }
    }
    check(problems.length === errors, `pressing a number twice left errors behind: ${problems.slice(errors).join(' | ')}`);
  });

  await step('groups: with the keyboard on one of its marks the map still arrives where it is sent, in a city far away as in the one it left', page, async () => {
    await v.openMap();
    await showMap(page);
    const errors = problems.length;
    const picker = page.locator('.citypick select');
    const cities = (await picker.locator('option').evaluateAll((all) => all.map((option) => ({ value: option.value, text: option.textContent })))).filter((city) => city.value && !/world/i.test(city.text));
    check(cities.length >= 2, `this check needs two cities to jump between, the picker offers ${cities.length}`);
    const home = await flatNow(page);
    /** Which mark of the map the keyboard is on: the activities it stands for, or null where it is on none. */
    const keyboardOn = () =>
      page.evaluate(() => {
        const mark = document.activeElement;
        return mark?.closest('.explore__map .map-canvas') && (mark.dataset.ids ?? mark.dataset.id) ? (mark.dataset.ids ?? mark.dataset.id).split(' ').map(Number) : null;
      });
    /** The map is over a city, from close up, with what is on there under its marks and in its list. */
    const arrived = async (what, from) => {
      const [flat, seen] = [await flatNow(page), await marksAgree(page, what)];
      check(flat.zoom >= 12 && seen.inView >= SAMPLES_PER_CITY, `${what} the map should be over that city from close up with its activities in view; it is at zoom ${flat.zoom}, ${Math.round(kmBetween(flat, from))} km from where it left, with ${seen.inView} activities in view`);
      return flat;
    };

    // A number is pressed with the keyboard: the keyboard stays with what was pressed, on a mark of the map.
    await zoomTo(page, v, (await furthest(page)) + 1);
    const number = numbersIn(await pinsOnMap(page))[0];
    check(number, 'expected a number in view from this far out');
    await page.keyboard.press('Shift');
    await page.locator(`.explore__map .pin-group[data-ids="${number.ids.join(' ')}"]`).focus();
    await page.keyboard.press('Enter');
    await settled(page, v);
    check(await keyboardOn(), 'after Enter on a number the keyboard should be on a mark of the map');
    // The map is sent to another city by something that leaves the keyboard where it is, as a press on a list of
    // choices or on a button does in some browsers. On the way the mark the keyboard is on goes under a number
    // and is handed on, far out of view; the map must not turn round for it.
    await picker.selectOption(cities[1].value);
    await v.landed();
    const away = await arrived(`sent to ${cities[1].text} with the keyboard on a mark,`, home);
    check(kmBetween(away, home) > 100, `sent to ${cities[1].text} with the keyboard on a mark, the map is ${Math.round(kmBetween(away, home))} km from ${cities[0].text}, where it was`);

    // And back, with the keyboard on a pin of this city.
    const seen = await pinsOnMap(page);
    const pin = seen.pins.find((one) => !seen.hiddenIds.includes(one.id) && (one.dot ? one.own : true));
    check(pin, `expected a pin in view in ${cities[1].text}`);
    await page.keyboard.press('Shift');
    await page.locator(`.explore__map .pin-anchor[data-id="${pin.id}"]`).focus();
    check((await keyboardOn())?.[0] === pin.id, 'the keyboard should be on the pin it was put on');
    await picker.selectOption(cities[0].value);
    await v.landed();
    const back = await arrived(`sent back to ${cities[0].text} with the keyboard on a pin,`, away);
    check(kmBetween(back, home) < 30, `sent back to ${cities[0].text} with the keyboard on a pin, the map is ${Math.round(kmBetween(back, home))} km from where it began there`);
    check(problems.length === errors, `sending the map away with the keyboard on a mark left errors behind: ${problems.slice(errors).join(' | ')}`);
  });

  await step('groups: places at one address share a number at every zoom, and a press offers them as a list; choosing from it is pressing that pin', page, async () => {
    const marked = `door ${stamp}`;
    // The third has a name too long for one line of the list.
    const titles = ['First', 'Second', 'Third, with a name too long for one line,'].map((nth) => `${nth} ${marked}`);
    // Three activities at the very same point. Others may stand there already; the search leaves these three.
    for (const [i, title] of titles.entries()) await v.hostAt('check tokyo', { title, price: String(500 + 100 * i), currency: 'JPY' });
    const search = page.getByLabel('Search activities');
    try {
      await v.go('/');
      await search.fill(marked);
      // Wherever the map is, the three are found; "Take me there" is offered where they are out of view.
      await page.waitForFunction((want) => /^3 activit/.test(document.querySelector('.listhead h1')?.textContent ?? '') || [...document.querySelectorAll('.explore__list .empty button')].some((button) => button.textContent.includes(want)), 'Take me there');
      if (await page.locator('.explore__list .empty').count()) {
        // On a phone the list, and the button in it, are behind the map.
        if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'map') await page.locator('.viewtoggle').click();
        await page.locator('.explore__list .empty').getByRole('button', { name: 'Take me there' }).click();
        // The map has landed there before anything else is asked of it.
        await page.locator('.explore__list .acard').first().waitFor({ state: 'attached' });
        await v.mapAtRest();
      }
      await showMap(page);
      await v.landed();
      await noToasts(page);
      const errors = problems.length;
      const group = page.locator('.explore__map .leaflet-marker-icon.pin-group');
      const dialog = page.getByRole('dialog', { name: '3 activities at this spot' });
      const theOne = async (where) => {
        const seen = await marksAgree(page, where);
        check(seen.pins.length === 0 && seen.groups.length === 1 && seen.groups[0].count === 3 && seen.groups[0].asList, `${where} three activities at one address should be one mark with a 3 that offers a list; the map has ${seen.pins.length} pins and the numbers ${seen.groups.map((mark) => `${mark.written}${mark.asList ? ' (list)' : ''}`).join(', ') || 'none'}`);
        check(seen.hidden.length === 0, `${where}: ${seen.hidden.join('; ')}`);
        return seen.groups[0];
      };
      let mark = await theOne('where the search led');
      // From as close as the map goes they are no further apart.
      const closest = await zoomAllTheWayIn(page, v);
      check(closest.zoom >= 18, `the map should go in to its streets, it stops at zoom ${closest.zoom}`);
      mark = await theOne(`from the closest zoom, ${closest.zoom},`);

      // A press opens the list: the three, each with its price, as the cards beside the map have them.
      await page.mouse.click(mark.x, mark.y);
      await dialog.waitFor();
      const items = dialog.locator('.pin-list__item');
      const offered = await items.evaluateAll((all) =>
        all.map((item) => {
          const title = item.querySelector('strong');
          return { title: title.textContent, price: item.querySelector('.pin-list__price').textContent, when: item.querySelector('.pin-list__what span').textContent, cut: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1 };
        }),
      );
      const cards = await page.locator('.explore__list .acard').evaluateAll((all) => all.map((card) => ({ title: card.querySelector('h3').textContent.trim(), price: card.querySelector('.price').textContent.trim() })));
      check(offered.length === 3 && titles.every((title) => offered.some((item) => item.title === title)), `the list should offer ${titles.join(', ')}; it offers ${offered.map((item) => item.title).join(', ')}`);
      for (const item of offered) {
        const card = cards.find((one) => one.title === item.title);
        check(card && card.price === item.price && /^¥\d/.test(item.price), `"${item.title}" costs ${item.price} in the list of its group and ${card?.price} on its card`);
        check(item.when.length > 5, `"${item.title}" should say when it is, the list of its group says "${item.when}"`);
        // The lines are there to tell the activities apart: a long title takes a second line and is not cut short.
        check(!item.cut, `the list of the group shows only a part of the title "${item.title}"`);
      }
      check((await group.getAttribute('aria-expanded')) === 'true', 'the mark does not say that its list is open');
      await fitsScreen(page, 'the page with the list of a group open');
      // It comes in over a fifth of a second: where it stands is asked once it is there.
      await page.waitForTimeout(300);
      const panel = await dialog.boundingBox();
      const frame = await page.locator('.explore__map').boundingBox();
      if (v.phone) {
        // A sheet from the bottom, as wide as the screen, with every line whole.
        await insideScreen(page, dialog, 'the sheet with the list of a group');
        check(panel.y + panel.height <= size.viewport.height + 1 && panel.y > size.viewport.height / 4, `the list of a group should be a sheet at the bottom of the screen, it reaches from ${Math.round(panel.y)} to ${Math.round(panel.y + panel.height)} of ${size.viewport.height} px`);
      } else {
        // A card on the map, beside its mark and not on it.
        check(panel.x >= frame.x && panel.x + panel.width <= frame.x + frame.width && panel.y >= frame.y && panel.y + panel.height <= frame.y + frame.height, `the list of a group runs off the map: ${Math.round(panel.x)},${Math.round(panel.y)} ${Math.round(panel.width)}x${Math.round(panel.height)}`);
        check(panel.y + panel.height <= mark.y - mark.radius || panel.y >= mark.y + mark.radius, 'the list of a group lies on its own mark');
        check(Math.abs(panel.x + panel.width / 2 - mark.x) < panel.width / 2, 'the list of a group does not stand over or under its mark');
      }
      for (const item of await items.all()) {
        const line = await item.boundingBox();
        check(line.height >= 44 && line.x >= panel.x && line.x + line.width <= panel.x + panel.width + 1, `a line of the list is ${Math.round(line.height)} px high and reaches from ${Math.round(line.x)} to ${Math.round(line.x + line.width)}; a finger needs 44, inside the list`);
      }
      // It is a dialog: the keyboard is in it and stays in it, Escape puts it away and the keyboard is back on the mark.
      check(await dialog.evaluate((el) => el.contains(document.activeElement)), 'the keyboard is not in the list that was opened');
      await keepsTheKeyboard(page, dialog, group, 'the list of a group');
      check((await group.getAttribute('aria-expanded')) === 'false', 'the mark still says its list is open after Escape');

      if (!v.phone) {
        // A double click is one press: the second half of it does not put away the list the first half opened.
        await page.mouse.dblclick(mark.x, mark.y);
        await dialog.waitFor();
        await page.waitForTimeout(500);
        check(await dialog.isVisible(), 'a double click on the mark opened its list and put it away again');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
      }

      // A second press on the mark puts the list away, and so does a press beside it.
      await page.mouse.click(mark.x, mark.y);
      await dialog.waitFor();
      if (v.phone) await pressBeside(page, 'the list of a group');
      else await page.mouse.click(mark.x, mark.y);
      await dialog.waitFor({ state: 'detached' });
      if (!v.phone) {
        await page.mouse.click(mark.x, mark.y);
        await dialog.waitFor();
        const ground = await freePoint(page, { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }, [{ x: 0, y: frame.height / 3 }, { x: -frame.width / 3, y: frame.height / 4 }, { x: frame.width / 3, y: frame.height / 4 }], FLAT_GROUND);
        await page.mouse.click(frame.x + frame.width / 2 + ground.x, frame.y + frame.height / 2 + ground.y);
        await dialog.waitFor({ state: 'detached' });
      }

      // The keyboard: Enter on the mark opens it, the space bar too, and neither moves the page or the map.
      await page.keyboard.press('Shift');
      await group.focus();
      const still = await flatNow(page);
      for (const key of ['Enter', 'Space']) {
        await page.keyboard.press(key);
        await dialog.waitFor();
        check(await dialog.evaluate((el) => el.contains(document.activeElement)), `${key} opened the list and left the keyboard outside it`);
        if (key === 'Enter') {
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'detached' });
          check(await hasFocus(group), 'after Escape the keyboard should be back on the mark');
        }
      }
      const now = await flatNow(page);
      check(now.zoom === still.zoom && kmBetween(now, still) < 0.001 && (await page.evaluate(() => window.scrollY)) === 0, 'opening the list with the keyboard moved the map or the page');
      // The second of them, chosen with the keyboard: it is selected, as if its pin had been pressed, and the keyboard is on that pin.
      const second = dialog.locator('.pin-list__item', { hasText: titles[1] });
      for (let tabs = 0; tabs < 6 && !(await hasFocus(second)); tabs++) await page.keyboard.press('Tab');
      check(await hasFocus(second), `Tab never came to "${titles[1]}" in the list`);
      await page.keyboard.press('Enter');
      await dialog.waitFor({ state: 'detached' });
      await page.locator('.preview .acard', { hasText: titles[1] }).waitFor();
      const chosen = await marksAgree(page, `with "${titles[1]}" chosen from the list`);
      const pin = chosen.pins.find((one) => one.selected);
      check(pin?.title === titles[1] && !pin.dot && pin.name === `${titles[1]}, ¥600`, `"${titles[1]}" was chosen and should have a selected pin with its price, announced as such; the selected pin is ${pin ? `"${pin.name}"` : 'none'}`);
      check(chosen.groups.length === 1 && chosen.groups[0].count === 2 && chosen.pins.length === 1, `with one of three chosen, the other two should share a 2; the map has the numbers ${chosen.groups.map((one) => one.written).join(', ') || 'none'} and ${chosen.pins.length} pins`);
      check(await hasFocus(page.locator(`.explore__map .pin-anchor[data-id="${pin.id}"]`)), `after choosing "${titles[1]}" the keyboard should be on its pin, it is on ${await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName)}`);
      // Its price stands clear of the number it came from, once it has moved up there: neither covers the other.
      await page.waitForTimeout(300);
      const label = await page.locator(`.explore__map .pin-anchor[data-id="${pin.id}"] .pin`).boundingBox();
      const rest = chosen.groups[0];
      check(label.y + label.height <= rest.y - rest.radius, `the price of the chosen pin reaches down to ${Math.round(label.y + label.height)} px and covers the number under it, whose rim is at ${Math.round(rest.y - rest.radius)}`);
      // Put back, the three share their mark again.
      await page.getByRole('button', { name: 'Close preview' }).click();
      await page.waitForFunction(() => document.querySelector('.explore__map .pin-group b')?.textContent === '3');
      await theOne('after the preview was closed');
      check(problems.length === errors, `the list of a group left errors behind: ${problems.slice(errors).join(' | ')}`);
    } finally {
      await page.keyboard.press('Escape');
      await v.go('/');
      await search.fill('');
      await v.openMap();
    }
  });

  await step('groups: the keyboard comes to a number as it comes to a pin, Enter and the space bar fly in, and the keyboard stays with what was pressed', page, async () => {
    await v.openMap();
    await showMap(page);
    const far = (await furthest(page)) + 2;
    await zoomTo(page, v, far);
    let seen = await marksAgree(page, 'before the keyboard');
    const first = numbersIn(seen)[0];
    check(first, 'expected a number in view from this far out');
    const markOf = (group) => page.locator(`.explore__map .pin-group[data-ids="${group.ids.join(' ')}"]`);
    // Tab from the map comes to its marks, the numbers among them.
    await canvas(page).focus();
    const onNumber = () => page.evaluate(() => document.activeElement?.classList.contains('pin-group') ?? false);
    for (let tabs = 0; tabs < seen.pins.length + seen.groups.length + 8 && !(await onNumber()); tabs++) await page.keyboard.press('Tab');
    check(await onNumber(), 'Tab from the map never came to a mark with a number');
    await markOf(first).focus();
    const ring = await markOf(first).locator('.pin-group__disc').evaluate((el) => getComputedStyle(el).outlineStyle);
    check(ring === 'solid', `a number the keyboard is on should have a ring around it, its outline is "${ring}"`);
    for (const key of ['Enter', 'Space']) {
      // Each key from the same place: the number the keyboard is on, far out.
      await zoomTo(page, v, far);
      const before = await marksAgree(page, `before ${key}`);
      const pressed = numbersIn(before)[0];
      check(pressed, 'expected a number in view from this far out');
      await page.keyboard.press('Shift');
      await markOf(pressed).focus();
      await page.keyboard.press(key);
      await settled(page, v);
      seen = await marksAgree(page, `after ${key} on the ${pressed.written}`);
      check(seen.zoom >= before.zoom + 1 && (await page.evaluate(() => window.scrollY)) === 0, `${key} on the ${pressed.written} should bring the map closer and leave the page where it is, the map went from zoom ${before.zoom} to ${seen.zoom}`);
      // The keyboard is on the mark that stands for the first of what was pressed, not on nothing.
      const on = await page.evaluate(() => {
        const mark = document.activeElement;
        return mark?.closest('.explore__map') ? (mark.dataset.ids ?? mark.dataset.id ?? '').split(' ').filter(Boolean).map(Number) : null;
      });
      check(on && on.includes(pressed.ids[0]), `after ${key} on the ${pressed.written} the keyboard should be on the mark of its first activity, it is on ${on ? `a mark for ${on.length}` : await page.evaluate(() => document.activeElement?.tagName)}`);
      const parts = [...seen.pins, ...seen.groups].filter((mark) => mark.ids.some((id) => pressed.ids.includes(id)));
      check(parts.length >= 2 && pressed.ids.every((id) => seen.idsInView.includes(id)), `${key} on the ${pressed.written} should part it with all of it in view, it is ${parts.length} marks`);
    }
  });

  await step('groups: a card of the list lights up the number its activity stands under, and a selected activity keeps a pin of its own however far out the map goes', page, async () => {
    await v.openMap();
    await showMap(page);
    const far = (await furthest(page)) + 3;
    await zoomTo(page, v, far);
    let seen = await marksAgree(page, 'before a card is pointed at');
    const group = numbersIn(seen)[0];
    check(group, 'expected a number in view from this far out');
    const lit = async () => (await pinsOnMap(page)).groups.filter((one) => one.lit).map((one) => one.ids.join(' '));
    check((await lit()).length === 0, 'a number is lit although no card is pointed at');
    // The keyboard on a card does what the pointer over it does. On a phone the list is behind the map, and its cards can be reached all the same.
    if (v.phone) await page.locator('.viewtoggle').click();
    const card = page.locator(`#card-${group.ids[0]} .acard`);
    if (v.phone) await card.focus();
    else await card.hover();
    await page.waitForTimeout(150);
    const now = await lit();
    check(now.length === 1 && now[0] === group.ids.join(' '), `with the card of one of its activities pointed at, the ${group.written} should be lit and nothing else; lit are ${now.length} numbers`);
    if (v.phone) {
      await card.blur();
      await page.locator('.viewtoggle').click();
    } else await page.mouse.move(1, 1);
    await page.waitForTimeout(150);
    check((await lit()).length === 0, 'the number stayed lit after the pointer had left the card');

    // One activity is selected from close up. Further out its neighbours gather; it does not go under their number.
    await zoomTo(page, v, far + 5);
    seen = await pinsOnMap(page);
    const pin = seen.pins.find((one) => !seen.hiddenIds.includes(one.id) && (one.dot ? one.own : true));
    check(pin, 'expected a pin in view from close up');
    await page.locator(`.explore__map .pin-anchor[data-id="${pin.id}"]`).focus();
    await page.keyboard.press('Enter');
    await page.locator('.preview .acard', { hasText: pin.title }).waitFor();
    for (const zoom of [far + 2, far]) {
      await zoomTo(page, v, zoom);
      const out = await marksAgree(page, `with "${pin.title}" selected`);
      const own = out.pins.find((one) => one.id === pin.id);
      check(own?.selected && !own.dot, `"${pin.title}" is selected and should keep its pin with its price at zoom ${zoom}; ${own ? 'it stands as a dot or is not marked as selected' : 'it has no pin of its own'}`);
      check(!out.groups.some((one) => one.ids.includes(pin.id)), `"${pin.title}" is selected and stands under a number at zoom ${zoom}`);
    }
    check(seen.count >= SAMPLES_PER_CITY && (await pinsOnMap(page)).groups.length > 0, 'from this far out the neighbours of the selected pin should share numbers');
    await page.getByRole('button', { name: 'Close preview' }).click();
  });

  await step('groups: with a filter or a search on, the numbers count what is left, and a ring has the colours of what is under it', page, async () => {
    await v.openMap();
    await showMap(page);
    await zoomTo(page, v, (await furthest(page)) + 2);
    const all = await marksAgree(page, 'without a filter');
    const search = page.getByLabel('Search activities');
    const calmOnly = page.locator('.chiprow').getByRole('button', { name: 'Calm', exact: true });
    try {
      // One vibe only: fewer activities, and every ring in the colour of that vibe from end to end.
      await calmOnly.click();
      await page.waitForFunction((before) => Number(/^(\d+) activit/.exec(document.querySelector('.listhead h1')?.textContent ?? '')?.[1]) < before, all.inView);
      await v.landed();
      const calm = await marksAgree(page, 'with only calm activities');
      check(calm.inView > 0 && calm.inView < all.inView && calm.groups.length > 0, `"Calm" should leave some of the ${all.inView} activities in view under numbers, it leaves ${calm.inView} under ${calm.groups.length} numbers`);
      const rings = await page.locator('.explore__map .pin-group__disc').evaluateAll((discs) => discs.map((disc) => disc.style.getPropertyValue('--ring')));
      check(rings.every((ring) => /^conic-gradient\(var\(--calm\) 0\.0deg 360\.0deg\)$/.test(ring)), `with only calm activities every ring should be calm all the way round: ${rings.find((ring) => !/^conic-gradient\(var\(--calm\) 0\.0deg 360\.0deg\)$/.test(ring))}`);
      await calmOnly.click();
      await page.waitForFunction((before) => Number(/^(\d+) activit/.exec(document.querySelector('.listhead h1')?.textContent ?? '')?.[1]) > before, calm.inView);
      await v.landed();
      // Unfiltered, a ring is shared out between the vibes by how many of each stand under it.
      const listed = (await page.evaluate(() => window.otsDemo.ask('/activities'))).activities;
      const vibeOf = new Map(listed.map((activity) => [activity.id, activity.vibe]));
      const mixed = (await marksAgree(page, 'with the filter off again')).groups.find((group) => new Set(group.ids.map((id) => vibeOf.get(id))).size > 1);
      check(mixed, 'expected a number with more than one vibe under it');
      const ring = await page.locator(`.explore__map .pin-group[data-ids="${mixed.ids.join(' ')}"] .pin-group__disc`).evaluate((disc) => disc.style.getPropertyValue('--ring'));
      for (const vibe of ['calm', 'lively', 'active']) {
        const share = mixed.ids.filter((id) => vibeOf.get(id) === vibe).length / mixed.count;
        const drawn = new RegExp(`var\\(--${vibe}\\) ([\\d.]+)deg ([\\d.]+)deg`).exec(ring);
        const turned = drawn ? (Number(drawn[2]) - Number(drawn[1])) / 360 : 0;
        check(Math.abs(turned - share) < 0.002, `${Math.round(share * 100)} % of the ${mixed.written} are ${vibe}, and ${Math.round(turned * 100)} % of its ring: ${ring}`);
      }
      // A search for one title: what is found is counted, alone or under a number, and nothing else is on the map.
      const sought = listed.find((activity) => mixed.ids.includes(activity.id)).title;
      await search.fill(sought);
      const found = (await page.evaluate((q) => window.otsDemo.ask(`/activities?q=${encodeURIComponent(q)}`), sought)).activities.map((activity) => activity.id);
      await page.waitForFunction((before) => Number(/^(\d+) activit/.exec(document.querySelector('.listhead h1')?.textContent ?? '')?.[1]) < before, all.inView);
      await v.landed();
      const hits = await marksAgree(page, `with a search for "${sought}"`);
      check(hits.inView >= 1 && hits.ids.every((id) => found.includes(id)), `a search for "${sought}" finds ${found.length} activities in the world; the map marks ${hits.count}, some of them not among those`);
    } finally {
      await search.fill('');
      await page.keyboard.press('Escape');
      if ((await calmOnly.getAttribute('aria-pressed')) === 'true') await calmOnly.click();
    }
  });

  await step('groups: leaving the page while the map flies in to a number that was pressed leaves no error behind', page, async () => {
    await v.openMap();
    await showMap(page);
    const far = (await furthest(page)) + 1;
    const before = problems.length;
    // The flight takes half a second and more. The visitor is gone before it is over, sooner or later.
    for (const wait of [0, 60, 150, 320]) {
      await zoomTo(page, v, far);
      const number = numbersIn(await pinsOnMap(page))[0];
      check(number, 'expected a number in view from this far out');
      await page.mouse.click(number.x, number.y);
      await page.waitForTimeout(wait);
      await v.go('/wallet');
      await page.getByRole('heading', { level: 1, name: 'Wallet' }).waitFor();
      await page.waitForTimeout(700);
      await v.go('/');
      await pins(page).first().waitFor({ state: 'attached' });
      await showMap(page);
      await v.mapAtRest();
    }
    check(problems.length === before, `leaving the map during the flight in to a number: ${problems.slice(before).join(' | ')}`);
  });

  await step('groups: for a visitor who asked for less motion a pressed number jumps to its places, and for everyone else the map flies there', page, async () => {
    const press = async (p, pv) => {
      await zoomTo(p, pv, (await furthest(p)) + 1);
      const before = await marksAgree(p, 'before the press');
      const number = numbersIn(before)[0];
      check(number, 'expected a number in view from this far out');
      const moves = await watchFlatMoves(p);
      await p.mouse.click(number.x, number.y);
      await p.waitForTimeout(1500);
      const seen = await moves();
      await settled(p, pv);
      const after = await marksAgree(p, 'after the press');
      check(after.zoom >= before.zoom + 1 && number.ids.every((id) => after.idsInView.includes(id)), `the press on the ${number.written} should bring all of it closer, the map went from zoom ${before.zoom} to ${after.zoom}`);
      // How often the marks moved before the map had arrived, and how often in all.
      // And for how long the style sheet lets a mark change its size when it is pointed at, in milliseconds.
      const styled = await p.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.explore__map .pin-group__disc, .explore__map .pin')].flatMap((el) => getComputedStyle(el).transitionDuration.split(',').map((time) => parseFloat(time) * (time.trim().endsWith('ms') ? 1 : 1000)))));
      return { onTheWay: seen.filter((zoom) => zoom !== after.zoom).length, moves: seen.length, styled };
    };
    const calm = await freshWorld('reduced motion for the groups', { reducedMotion: 'reduce' });
    try {
      const still = await press(calm.page, calm.pv);
      check(still.onTheWay === 0 && still.moves >= 1 && still.moves <= 4, `with less motion asked for, the map should be at the places of a pressed number in one go: its marks moved ${still.moves} times, ${still.onTheWay} of them on the way`);
      check(still.styled <= 1, `with less motion asked for, a mark of the map changes its size over ${still.styled} ms when it is pointed at`);
    } finally {
      await calm.context.close();
    }
    await v.openMap();
    await showMap(page);
    const lively = await press(page, v);
    check(lively.onTheWay >= 8, `without that wish the map should fly in to a pressed number; its marks moved ${lively.onTheWay} times on the way`);
  });

  if (v.phone) {
    await step('groups: a finger gets more room: under it marks stand further apart, a number takes a tap on 40 pixels, and a tap flies in', page, async () => {
      const touch = await freshWorld('touch for the groups', { hasTouch: true });
      try {
        const [p, pv] = [touch.page, touch.pv];
        check(await p.evaluate(() => matchMedia('(pointer: coarse)').matches), 'this window should have a touch screen for a pointer');
        await zoomTo(p, pv, (await furthest(p)) + 1);
        let seen = await marksAgree(p, 'under a finger');
        const closeUp = async (where) => {
          const round = [...seen.pins.filter((pin) => pin.dot), ...seen.groups];
          // Two round marks keep 14 pixels between their rims under a finger, less what putting each on a whole pixel takes.
          const tight = round.filter((mark) => mark.next < 14 - 1.5);
          check(tight.length === 0, `${where} ${tight.length} round marks stand closer than a finger can tell apart: ${tight.slice(0, 3).map((mark) => `${mark.what} with the next ${mark.next.toFixed(1)} px away`).join('; ')}`);
          for (const mark of round) check(mark.pressable >= (mark.kind === 'group' ? 40 : 32), `${where} ${mark.what} takes a tap on ${mark.pressable} px only`);
        };
        await closeUp('from far out');
        const number = numbersIn(seen)[0];
        check(number, 'expected a number in view from this far out');
        await p.touchscreen.tap(number.x, number.y);
        await settled(p, pv);
        const before = seen;
        seen = await marksAgree(p, 'after the tap');
        const parts = [...seen.pins, ...seen.groups].filter((mark) => mark.ids.some((id) => number.ids.includes(id)));
        check(seen.zoom >= before.zoom + 1 && parts.length >= 2 && number.ids.every((id) => seen.idsInView.includes(id)), `a tap on the ${number.written} should fly in and part it; the map went from zoom ${before.zoom} to ${seen.zoom} and it is ${parts.length} marks`);
        await closeUp('after the tap');
        await fitsScreen(p, 'the map with its numbers');
      } finally {
        await touch.context.close();
      }
    });
  }
}

// ---- The static demo, once per screen size ---------------------------------

async function demoVisit(browser, size) {
  console.log(`Static demo at ${baseUrl}, ${size.name} ${size.viewport.width}x${size.viewport.height}`);
  const { context, page } = await openWindow(browser, size, size.name);
  const v = visitor(page, size, baseUrl, true);
  const stamp = Date.now().toString(36);
  let longPath = '';
  let samplePath = '';
  let boughtTitle = '';
  let yenPath = '';

  await step('the demo opens with the visitor logged in', page, async () => {
    await page.goto(`${baseUrl}?nointro`);
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.locator('.topbar__me').waitFor();
    check(await page.evaluate(() => typeof window.otsDemo?.skipTime === 'function'), 'the demo controls are missing');
  });

  // ---- The look ----

  // What the look was asked to be, whatever else changes: every fade runs from light on the left to dark on the
  // right, the triangles that carry it are small where it is bright and large where it is dark, and the O of the logo
  // is a dial whose colours run from the lightest at its lower left end to the deepest at its lower right end.
  await step('the look: the page is brighter and its triangles are smaller on the left than on the right, and the O of the logo is lighter at its lower left end', page, async () => {
    const { left, right, o } = await lookOf(page);
    const levels = (n) => Math.round(n);
    const share = (n) => `${Math.round(n * 100)} %`;
    check(left.lightness > right.lightness + 8, `the page behind everything should be brighter on the left: its left quarter has a lightness of ${levels(left.lightness)} of 255, its right quarter of ${levels(right.lightness)}`);
    check(right.covered > 0.3, `the triangles should be large where the page is dark, and they cover ${share(right.covered)} of its right quarter`);
    check(left.covered > 0.005, `the triangles should still show where the page is bright, and they cover ${share(left.covered)} of its left quarter`);
    check(right.covered > left.covered + 0.3, `the triangles should cover far less of the page on the left than on the right: they cover ${share(left.covered)} of its left quarter and ${share(right.covered)} of its right quarter`);
    check(o.left > o.right + 40, `the O of the logo should be lighter at its lower left end than at its lower right end: its lower left end has a lightness of ${levels(o.left)} of 255, its lower right end of ${levels(o.right)}`);
  });

  // ---- The host form ----

  await step('host form: nothing is wider than the screen', page, async () => {
    await v.go('/host');
    await page.getByLabel('Title', { exact: true }).waitFor();
    await fitsScreen(page, 'the host form');
    for (const card of await page.locator('.hostform__main .card').all()) await insideScreen(page, card, 'a card of the host form');
    await insideScreen(page, page.locator('.placesearch .search'), 'the address search field');
  });

  await step('host form: the spots field takes "25" after being emptied', page, async () => {
    await v.go('/host');
    const spots = page.locator('.stepper__input');
    await spots.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    check((await spots.inputValue()) === '', `an emptied field should stay empty while typing, but shows "${await spots.inputValue()}"`);
    await page.keyboard.type('25');
    check((await spots.inputValue()) === '25', `typing 25 into the emptied field gave "${await spots.inputValue()}"`);
    await page.locator('.summary .tag', { hasText: '25 spots' }).waitFor();
    // Left empty, the field goes back to the last number that counted, and the buttons carry on from there.
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    check((await spots.inputValue()) === '25', `leaving the field empty should bring back 25, got "${await spots.inputValue()}"`);
    await page.getByRole('button', { name: 'More spots' }).click();
    check((await spots.inputValue()) === '26', `one more than 25 should be 26, got "${await spots.inputValue()}"`);
  });

  await step('host form: the pin can be placed and nudged with the keyboard alone', page, async () => {
    await v.go('/host');
    const map = page.locator('.map-canvas--picker');
    await map.waitFor();
    check((await map.locator('.pin-dot').count()) === 0, 'a new form should start without a pin');
    await map.focus();
    await page.keyboard.press('Enter');
    await map.locator('.pin-dot').waitFor();
    check((await map.locator('.pin-dot').count()) === 1, 'Enter on the map should drop exactly one pin');
    check(/Enter drops the pin/.test(await keyHint(map)), `reached with the keyboard, the map should say which keys place the pin; it says ${await keyHint(map)}`);
    const pin = map.locator('.pin-anchor');
    await pin.focus();
    const before = await map.locator('.pin-dot').boundingBox();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    const after = await map.locator('.pin-dot').boundingBox();
    check(Math.abs(after.x - before.x - 24) <= 3 && Math.abs(after.y - before.y) <= 1, `three presses of the right arrow should move the pin 24 px to the right, it moved ${Math.round(after.x - before.x)} px`);
    check(await hasFocus(map.locator('.pin-anchor')), 'the pin should keep the keyboard after it was moved');
  });

  await step('host form: Enter in the address search looks the address up, Enter in the title sends the form', page, async () => {
    await v.go('/host');
    const sheet = page.getByRole('dialog', { name: 'Put it on the map' });
    const complaint = page.locator('.hostform').getByRole('alert');
    await page.getByLabel('Search for an address or place').fill('Nowhere Street');
    await page.getByLabel('Search for an address or place').press('Enter');
    await page.locator('.places', { hasText: 'No matches' }).waitFor();
    check((await sheet.count()) === 0 && (await complaint.count()) === 0, 'Enter in the address search sent the whole form');
    // The form checks its fields itself, so sending it with no title brings its own complaint.
    await page.getByLabel('Title', { exact: true }).press('Enter');
    await complaint.filter({ hasText: 'Give your activity a title.' }).waitFor();
    check((await sheet.count()) === 0, 'a form without a title got as far as the payment');
  });

  await step('host form: the price is in the money of the pin, and the form says so when the pin moves to another country', page, async () => {
    // The form may be on screen already, with the pin of the check before: it is left and opened again.
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await v.go('/host');
    const code = page.locator('.moneyinput span');
    const price = page.locator('.moneyinput input');
    const note = page.locator('#price-money');
    const complaint = page.locator('.hostform').getByRole('alert');
    const proceed = page.getByRole('button', { name: /^Continue/ });
    const shows = (currency) => page.waitForFunction((want) => document.querySelector('.moneyinput span')?.textContent === want, currency);
    const spaced = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();

    // What was in it comes back as a draft. This check starts from an empty form.
    await price.waitFor();
    const startOver = page.getByRole('button', { name: 'Start over' });
    if (await startOver.count()) await startOver.click();
    await page.waitForFunction(() => !document.querySelector('.map-canvas--picker .pin-dot'));

    // Before there is a pin: the app's own currency, and the form says that the pin will decide.
    check((await code.innerText()) === 'USD', `without a pin the price field should say USD, it says ${await code.innerText()}`);
    check(/Drop the pin and this follows it/.test(await note.innerText()), `without a pin the form should say that the money follows the pin, it says "${await note.innerText()}"`);
    check((await spaced(proceed)) === 'Continue · $1', `without a pin a listing should cost $1, the button says "${await spaced(proceed)}"`);

    // A pin in Switzerland: francs, for the price and for the listing fee.
    await v.pinAt('check zurich');
    await shows('CHF');
    await toastSaying(page, 'Your pin is in Switzerland: prices here are in Swiss francs.').waitFor();
    check((await spaced(note)) === 'Your pin is in Switzerland, so guests pay in Swiss francs.', `with the pin in Zürich the form says "${await spaced(note)}"`);
    check((await note.getAttribute('role')) === null, 'with no price typed yet there is nothing to warn about');
    check((await spaced(proceed)) === 'Continue · CHF 1', `in Zürich a listing should cost CHF 1, the button says "${await spaced(proceed)}"`);
    check((await spaced(page.getByRole('radio', { name: /^Featured/ }).locator('strong'))) === 'Featured · CHF 2', `the featured listing says "${await spaced(page.getByRole('radio', { name: /^Featured/ }).locator('strong'))}"`);
    await price.fill('12.5');
    const earned = await spaced(page.locator('.breakdown'));
    check(earned.includes('Each guest pays CHF 12.50') && earned.includes('You get per guest CHF 11.87'), `12.50 francs should pay the host CHF 11.87, the form says "${earned}"`);
    check((await spaced(page.locator('.summary .tag', { hasText: 'CHF' }))) === 'CHF 12.50', 'the preview should show the price in francs');

    // The pin moves to Japan while a price is typed: the form says that 12.5 is yen now, next to the price.
    await noToasts(page);
    await v.pinAt('check tokyo');
    await shows('JPY');
    await toastSaying(page, 'Your pin is in Japan: prices here are in Japanese yen.').waitFor();
    check((await note.getAttribute('role')) === 'status', 'a change of currency under a typed price should be announced next to it');
    check((await spaced(note)) === 'The price is now in Japanese yen, not Swiss francs: your pin is in Japan. Check the amount.', `after the move to Tokyo the form says "${await spaced(note)}"`);
    check((await spaced(proceed)) === 'Continue · ¥150', `in Tokyo a listing should cost ¥150, the button says "${await spaced(proceed)}"`);
    await insideScreen(page, note, 'the note about the currency');
    // There is no half yen: the form says so beside the field at once, not only when it is sent, and the preview does not call it free.
    const fix = page.locator('#price-fix');
    check((await fix.count()) === 1 && (await spaced(fix)) === '12.5 cannot be a price in Japanese yen. Type a whole number, like 1800.', `with 12.5 beside JPY the form should say at once what to type, it says "${(await fix.count()) ? await spaced(fix) : 'nothing'}"`);
    check((await price.getAttribute('aria-invalid')) === 'true' && (await price.getAttribute('aria-describedby')) === 'price-money price-fix', 'a price that cannot be yen should be marked as wrong, and described by what the form says about it');
    if (await fix.count()) await insideScreen(page, fix, 'what to type instead of 12.5');
    const previewed = (await page.locator('.summary .tag').allInnerTexts()).map((text) => text.trim());
    check(previewed.includes('Price?') && !previewed.includes('Free'), `with a price that cannot be read the preview should ask for it, its tags say ${previewed.join(', ')}`);

    // Yen have no smaller unit, and their own limits.
    await page.getByLabel('Title', { exact: true }).fill(`Priced in yen ${stamp}`);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    await proceed.click();
    await complaint.filter({ hasText: 'Enter the price as a whole number, like 1800.' }).waitFor();
    await price.fill('100');
    await proceed.click();
    await complaint.filter({ hasText: 'Make it free, or charge between ¥150 and ¥75,000.' }).waitFor();
    await price.fill('1800');
    // Typed again, the price has been looked at: the note goes back to saying where the pin is.
    check((await spaced(note)) === 'Your pin is in Japan, so guests pay in Japanese yen.' && (await note.getAttribute('role')) === null, `with the price typed again the form says "${await spaced(note)}"`);
    check((await price.getAttribute('aria-invalid')) === null && (await price.getAttribute('aria-describedby')) === 'price-money' && (await page.locator('#price-fix').count()) === 0, 'a price typed again in yen should no longer be marked as wrong');
    check((await spaced(page.locator('.breakdown'))).includes('You get per guest ¥1,710'), `1,800 yen should pay the host ¥1,710, the form says "${await spaced(page.locator('.breakdown'))}"`);

    // The listing fee is charged in yen, and the activity is on the map in yen.
    await proceed.click();
    const sheet = page.getByRole('dialog', { name: 'Put it on the map' });
    await sheet.getByRole('button', { name: 'Pay ¥150 & publish' }).waitFor();
    check((await spaced(sheet.locator('.order__total'))) === 'Total ¥150', `the payment sheet should total ¥150, it says "${await spaced(sheet.locator('.order__total'))}"`);
    await sheet.getByRole('button', { name: 'Pay ¥150 & publish' }).click();
    await page.getByRole('heading', { level: 1, name: `Priced in yen ${stamp}` }).waitFor();
    yenPath = v.here();
    // What a guest is asked for, down to the payment.
    await v.become('Maya');
    await v.go(yenPath);
    await page.locator('.joinbox').getByRole('button', { name: 'Join · ¥1,800', exact: true }).click();
    const spot = page.getByRole('dialog', { name: 'Get your spot' });
    await spot.getByRole('button', { name: 'Pay ¥1,800', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await spot.waitFor({ state: 'detached' });
    await v.become('Demo');

    // Opened again to edit, it is still in yen, written without decimals.
    await v.go(`${yenPath}/edit`);
    await price.waitFor();
    check((await price.inputValue()) === '1800' && (await code.innerText()) === 'JPY', `the edit form should open with 1800 JPY, it has "${await price.inputValue()}" ${await code.innerText()}`);
    // And the host has paid the fee in yen.
    await v.go('/wallet');
    await page.locator('.entries li', { hasText: 'Listing fee' }).first().waitFor();
    check((await spaced(page.locator('.entries li', { hasText: `Priced in yen ${stamp}` }).locator('.entries__amount'))) === '−¥150', 'the wallet should list the listing fee as −¥150');
  });

  await step('host form: a price typed in one money is never sent in another before the host has looked at it', page, async () => {
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await v.go('/host');
    const code = page.locator('.moneyinput span');
    const price = page.locator('.moneyinput input');
    const note = page.locator('#price-money');
    const changed = page.locator('.moneynote--changed');
    const complaint = page.locator('.hostform').getByRole('alert');
    const proceed = page.getByRole('button', { name: /^Continue/ });
    const sheet = page.getByRole('dialog', { name: 'Put it on the map' });
    const shows = (currency) => page.waitForFunction((want) => document.querySelector('.moneyinput span')?.textContent === want, currency);
    const spaced = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const title = `Carried over ${stamp}`;
    await price.waitFor();
    const startOver = page.getByRole('button', { name: 'Start over' });
    if (await startOver.count()) await startOver.click();
    await page.waitForFunction(() => !document.querySelector('.map-canvas--picker .pin-dot'));
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();

    // 200 francs, and then the pin goes to Japan. 200 is a price in yen too: about a hundredth of what was meant.
    await v.pinAt('check zurich');
    await shows('CHF');
    await price.fill('200');
    await v.pinAt('check tokyo');
    await shows('JPY');
    const keepIt = changed.getByRole('button', { name: 'Keep ¥200', exact: true });
    const whatNow = page.locator('#price-fix');
    await keepIt.waitFor();
    // One look tells what happened to the price and what to do: the number as it was typed, the money it was typed
    // for, and the two ways on. The field is described by all of it, and is not called wrong: 200 can be yen.
    check((await spaced(note)) === 'The price is now in Japanese yen, not Swiss francs: your pin is in Japan. Check the amount.', `after the move to Tokyo the form says "${await spaced(note)}"`);
    check((await spaced(whatNow)) === '200 was set in Swiss francs. Type the price in Japanese yen, or keep the number.', `under it the form should say what to do about the 200, it says "${await spaced(whatNow)}"`);
    check((await price.getAttribute('aria-describedby')) === 'price-money price-fix' && (await price.getAttribute('aria-invalid')) === null, 'the price field should be described by the note and by what to do, and not be marked as wrong');
    await insideScreen(page, changed, 'the note about the price that was typed in other money');
    await insideScreen(page, keepIt, 'the button that keeps the number');
    const noteBox = await changed.boundingBox();
    const keepBox = await keepIt.boundingBox();
    check(keepBox.x >= noteBox.x && keepBox.x + keepBox.width <= noteBox.x + noteBox.width + 0.5 && keepBox.height >= 32, `the button that keeps the number should lie inside the note and be big enough for a finger, it is ${Math.round(keepBox.width)} by ${Math.round(keepBox.height)} px`);
    await proceed.click();
    await complaint.filter({ hasText: 'The price was set in Swiss francs. Type it in Japanese yen, or press "Keep ¥200" under the price.' }).waitFor();
    check((await sheet.count()) === 0, 'a price typed in francs got as far as the payment in yen without having been looked at');

    // Free is free in any money: a price of nothing is not asked about, and neither is an empty one.
    await price.fill('0');
    check((await changed.count()) === 0, 'a price of 0 was typed: there is nothing to ask about');
    await v.pinAt('check zurich');
    await shows('CHF');
    await v.pinAt('check tokyo');
    await shows('JPY');
    check((await changed.count()) === 0 && (await spaced(note)) === 'Your pin is in Japan, so guests pay in Japanese yen.', `with a price of 0 the move to Japan should ask nothing, the form says "${await spaced(note)}"`);
    await v.pinAt('check zurich');
    await shows('CHF');
    await price.fill('200');
    await v.pinAt('check tokyo');
    await shows('JPY');
    await keepIt.waitFor();

    // Put away and brought back, the form still knows that the 200 were francs.
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await v.go('/host');
    await shows('JPY');
    check((await price.inputValue()) === '200', `the draft should come back with 200 in the price, it has "${await price.inputValue()}"`);
    await keepIt.waitFor();
    check((await spaced(note)) === 'The price is now in Japanese yen, not Swiss francs: your pin is in Japan. Check the amount.', `brought back, the form says "${await spaced(note)}"`);
    await proceed.click();
    await complaint.filter({ hasText: 'The price was set in Swiss francs.' }).waitFor();
    check((await sheet.count()) === 0, 'a draft with a price in francs went on to the payment in yen');

    // Back where francs are paid, 200 is what was typed: nothing to ask. In Japan once more, it is asked again.
    await noToasts(page);
    await v.pinAt('check zurich');
    await shows('CHF');
    await toastSaying(page, 'Your pin is in Switzerland: prices here are in Swiss francs.').waitFor();
    check((await changed.count()) === 0 && (await spaced(note)) === 'Your pin is in Switzerland, so guests pay in Swiss francs.', `back in Zürich the form says "${await spaced(note)}"`);
    await noToasts(page);
    await v.pinAt('check tokyo');
    await shows('JPY');
    await keepIt.waitFor();
    // One press says that the number stays, and the form goes on.
    await keepIt.click();
    await page.waitForFunction(() => !document.querySelector('.moneynote--changed'));
    check((await spaced(note)) === 'Your pin is in Japan, so guests pay in Japanese yen.' && (await complaint.count()) === 0, `with the number kept the form says "${await spaced(note)}"${(await complaint.count()) ? ' and still complains' : ''}`);
    await proceed.click();
    await sheet.getByRole('button', { name: 'Pay ¥150 & publish' }).waitFor();
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });

    // The pin is put somewhere else and the address service is slow to name it: the form still shows yen when the
    // host pays. The server finds francs there and takes nothing. The payment sheet must not stay open for another
    // try with the same number: it closes on the form, which says what happened and asks about the price.
    if (await page.getByRole('button', { name: 'Use my current location' }).count()) {
      let named = () => {};
      namingWaits = new Promise((resolve) => (named = resolve));
      try {
        await context.setGeolocation({ latitude: 47.3662, longitude: 8.5417 });
        const asked = page.waitForRequest(/nominatim\.openstreetmap\.org\/reverse/);
        await page.getByRole('button', { name: 'Use my current location' }).click();
        await asked;
        check((await code.innerText()) === 'JPY', 'while the new pin has no name yet the form should still show the money it had');
        await proceed.click();
        await sheet.getByRole('button', { name: 'Pay ¥150 & publish' }).click();
        await sheet.waitFor({ state: 'detached' });
        await complaint.filter({ hasText: 'This place pays in Swiss francs (CHF), not Japanese yen (JPY). Check the price, then send it again.' }).waitFor();
        check(/\/host$/.test(v.here()), `refused for its money, the form should stay where it is, the address is "${v.here()}"`);
      } finally {
        named();
        namingWaits = null;
        await context.setGeolocation(NOWHERE);
      }
      // Named at last, the pin is in Switzerland, and the form asks about the 200 that were yen.
      await shows('CHF');
      await changed.getByRole('button', { name: 'Keep CHF 200', exact: true }).waitFor();
      check((await spaced(note)) === 'The price is now in Swiss francs, not Japanese yen: your pin is in Switzerland. Check the amount.', `after the refusal the form says "${await spaced(note)}"`);
      await proceed.click();
      await complaint.filter({ hasText: 'The price was set in Japanese yen. Type it in Swiss francs, or press "Keep CHF 200" under the price.' }).waitFor();
      check((await sheet.count()) === 0, 'after the refusal the same number went on to the payment in francs');
      // Typed again in francs, it goes through, and the fee was taken once, in francs.
      await price.fill('12.50');
      await proceed.click();
      await sheet.getByRole('button', { name: 'Pay CHF 1 & publish' }).click();
      await page.getByRole('heading', { level: 1, name: title }).waitFor();
      await v.go(`${v.here()}/edit`);
      await shows('CHF');
      check((await price.inputValue()) === '12.50', `the activity should cost CHF 12.50, its form opens with "${await price.inputValue()}" ${await code.innerText()}`);
      // A saved price is held back the same way when its pin is moved abroad: nothing is saved until it has been set in yen.
      await v.pinAt('check tokyo');
      await shows('JPY');
      check((await spaced(page.locator('#price-fix'))) === '12.50 cannot be a price in Japanese yen. Type a whole number, like 1800.', `with the pin of a saved activity moved to Japan the form says "${await spaced(page.locator('#price-fix'))}"`);
      await page.getByRole('button', { name: 'Save changes' }).click();
      await complaint.filter({ hasText: 'Enter the price as a whole number, like 1800.' }).waitFor();
      await price.fill('12');
      check((await changed.count()) === 0, 'with the price typed again in yen there is nothing left to ask');
      await price.fill('12.50');
      await v.pinAt('check zurich');
      await shows('CHF');
      await price.fill('200');
      await v.pinAt('check tokyo');
      await shows('JPY');
      check((await spaced(page.locator('#price-fix'))) === '200 was set in Swiss francs. Type the price in Japanese yen, or keep the number.', `with CHF 200 on an edit moved to Japan the form says "${await spaced(page.locator('#price-fix'))}"`);
      await page.getByRole('button', { name: 'Save changes' }).click();
      await complaint.filter({ hasText: 'The price was set in Swiss francs. Type it in Japanese yen, or press "Keep ¥200" under the price.' }).waitFor();
      check(/\/edit$/.test(v.here()), `an edit with a price in other money was sent: the address is "${v.here()}"`);
      await v.go('/wallet');
      await page.locator('.entries li', { hasText: 'Listing fee' }).first().waitFor();
      const fees = await page.locator('.entries li', { hasText: title }).locator('.entries__amount').allInnerTexts();
      check(fees.length === 1 && fees[0].replace(/\s+/g, ' ').trim() === '−CHF 1', `the listing fee should have been taken once, as −CHF 1; the wallet lists ${JSON.stringify(fees)}`);
    } else {
      await startOver.click();
    }
  });

  // ---- The map and its list ----

  // Jumps between cities are made on the map; on a phone the list is behind it, and its cards can be read all the same.
  const showMap = async () => {
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
  };
  const showList = async () => {
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'map') await page.locator('.viewtoggle').click();
  };
  const pricesInList = async () => (await page.locator('.explore__list .acard .price').allTextContents()).map((text) => text.trim());
  const pricesOnPins = async () => (await page.locator('.explore__map .pin__price').allTextContents()).map((text) => text.trim());

  await step('money: every demo city is priced in its own money, on the cards and on the pins alike', page, async () => {
    await v.openMap();
    await showMap();
    const WRITTEN = { 'new-york': /^\$\d+(\.\d\d)?$/, zurich: /^CHF\s\d+(\.\d\d)?$/, berlin: /^€\d+(\.\d\d)?$/, london: /^£\d+(\.\d\d)?$/ };
    for (const [city, written] of Object.entries(WRITTEN)) {
      await v.jumpTo(city);
      const onCards = (await pricesInList()).filter((text) => text !== 'Free');
      check(onCards.length >= 5, `${city}: expected the list to hold the priced samples of the city, it holds ${onCards.length}`);
      check(onCards.every((text) => written.test(text)), `${city}: every price in the list should be written like ${written}, the list has ${onCards.filter((text) => !written.test(text)).join(', ')}`);
      const onPins = (await pricesOnPins()).filter((text) => text !== 'Free');
      check(onPins.length >= 5 && onPins.every((text) => written.test(text)), `${city}: every pin should be written like ${written}, the map has ${onPins.filter((text) => !written.test(text)).join(', ') || 'too few pins'}`);
    }
    // The party that costs 12 dollars in New York costs 12 francs here, all the way to the payment.
    await v.jumpTo('zurich');
    await showList();
    await page.locator('.explore__list .acard').filter({ has: page.locator('.price', { hasText: /^CHF\s12$/ }) }).first().click();
    await page.locator('.joinbox').getByRole('button', { name: /^Join · CHF\s12$/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    await sheet.getByRole('button', { name: /^Pay CHF\s12$/ }).waitFor();
    check(/^Total\s*CHF\s12$/.test((await sheet.locator('.order__total').innerText()).trim()), `the payment sheet should total CHF 12, it says "${await sheet.locator('.order__total').innerText()}"`);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
  });

  await step('money: the price filter is in the money of the place the map is looking at, and samples dropped abroad cost local money', page, async () => {
    const filters = page.getByRole('dialog', { name: 'Filters' });
    const openFilters = async () => {
      await page.getByRole('button', { name: /^Filters/ }).click();
      await filters.waitFor();
    };
    const closeFilters = async () => {
      await filters.getByRole('button', { name: /^Show / }).click();
      await filters.waitFor({ state: 'detached' });
    };
    const upTo = (amount) => amountOfEach.filter((text) => text === 'Free' || amountOf(text) <= amount);
    let amountOfEach = [];

    // Over Zürich the limit is an amount of francs: twenty to begin with, ten after ten steps down.
    await v.openMap();
    await showMap();
    await v.jumpTo('zurich');
    amountOfEach = await pricesInList();
    await openFilters();
    await filters.getByRole('button', { name: /^Up to/ }).click();
    await filters.getByRole('button', { name: /^Up to CHF\s20$/ }).waitFor();
    await filters.getByLabel('Highest price').focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
    await filters.getByRole('button', { name: /^Up to CHF\s10$/ }).waitFor();
    await closeFilters();
    await v.landed();
    const cheap = await pricesInList();
    check(cheap.length > 0 && cheap.length < amountOfEach.length, `"Up to CHF 10" should leave some of Zürich's ${amountOfEach.length} activities and not all, it leaves ${cheap.length}`);
    check(cheap.every((text) => text === 'Free' || (/^CHF\s/.test(text) && amountOf(text) <= 10)), `"Up to CHF 10" let through ${cheap.join(', ')}`);
    check(upTo(10).length === cheap.length, `of Zürich's prices (${amountOfEach.join(', ')}) the filter should keep every one up to CHF 10, it kept ${cheap.join(', ')}`);

    // The same filter over New York is an amount of dollars.
    await v.jumpTo('new-york');
    await openFilters();
    await filters.getByRole('button', { name: 'Up to $10', exact: true }).waitFor();
    await filters.getByRole('button', { name: 'Any price' }).click();
    await closeFilters();

    // Somewhere in Japan it is an amount of yen, and so is everything that gets dropped there. The visitor is said
    // to be in Kanazawa and asks the map to go there. A browser remembers for a minute where it last was, and the page
    // settles for that: it is loaded anew before and after, so that no other check gets this one's place or it theirs.
    const afresh = async () => {
      await page.reload();
      await page.locator('.topbar__me').waitFor();
      await v.openMap();
    };
    await afresh();
    await showMap();
    await context.setGeolocation(KANAZAWA);
    try {
      await page.getByRole('button', { name: 'Go to my location' }).click();
      await v.mapAtRest();
      // The empty map offers to drop the samples here.
      await showList();
      const drop = page.getByRole('button', { name: 'Drop sample activities here' });
      await drop.or(page.locator('.explore__list .acard').first()).first().waitFor();
      if (await drop.count()) await drop.first().click();
      await page.locator('.explore__list .acard .price', { hasText: '¥' }).first().waitFor();
      await v.mapAtRest();
      amountOfEach = await pricesInList();
      const onPins = await pricesOnPins();
      const inYen = (text) => text === 'Free' || (/^¥[\d,]+$/.test(text) && amountOf(text) % 50 === 0);
      check(amountOfEach.every(inYen) && onPins.every(inYen), `around Kanazawa every price should be a round amount of yen, the list has ${amountOfEach.join(', ')} and the map ${onPins.join(', ')}`);
      check(onPins.some((text) => amountOf(text) >= 450), `the samples around Kanazawa should cost hundreds of yen, the map has ${onPins.join(', ')}`);

      await openFilters();
      await filters.getByRole('button', { name: /^Up to/ }).click();
      await filters.getByRole('button', { name: 'Up to ¥3,000', exact: true }).waitFor();
      await filters.getByLabel('Highest price').focus();
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
      await filters.getByRole('button', { name: 'Up to ¥1,500', exact: true }).waitFor();
      await closeFilters();
      await v.mapAtRest();
      const upToThat = await pricesInList();
      check(upToThat.every((text) => text === 'Free' || amountOf(text) <= 1500), `"Up to ¥1,500" let through ${upToThat.join(', ')}`);
      check(upToThat.length === upTo(1500).length, `of the prices around Kanazawa (${amountOfEach.join(', ')}) the filter should keep every one up to ¥1,500, it kept ${upToThat.join(', ')}`);
      const pinsUpToThat = await pricesOnPins();
      check(pinsUpToThat.length < onPins.length && pinsUpToThat.every((text) => text === 'Free' || amountOf(text) <= 1500), `with "Up to ¥1,500" the map should lose its dearer pins, it has ${pinsUpToThat.join(', ')} of ${onPins.join(', ')}`);
    } finally {
      await context.setGeolocation(NOWHERE);
      // Loaded anew, the map has no filter and no memory of Kanazawa.
      await afresh();
    }
  });

  await step('money: on the globe the price filter is in the app\'s own money and says so, and a price in other money falls on the right side of it by the table', page, async () => {
    const filters = page.getByRole('dialog', { name: 'Filters' });
    const said = filters.locator('#price-in');
    const picker = page.locator('.citypick select');
    const BY_TABLE = "Prices in other money are compared by OTS's own table, not by the day's exchange rate.";
    const spaced = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const openFilters = async () => {
      await page.getByRole('button', { name: /^Filters/ }).click();
      await filters.waitFor();
    };
    const closeFilters = async () => {
      await filters.getByRole('button', { name: /^Show / }).click();
      await filters.waitFor({ state: 'detached' });
    };
    /** What the sheet says the limit is, and which money it says that is. */
    const limitSaid = async () => {
      await openFilters();
      const answer = [await spaced(filters.getByRole('button', { name: /^Up to/ })), await spaced(said)];
      check((await filters.getByLabel('Highest price').getAttribute('aria-describedby')) === 'price-in', 'the slider of the highest price should be described by the line that says which money it is in');
      await fitsScreen(page, 'the filter sheet with a price limit');
      await closeFilters();
      return answer;
    };
    /** The globe at rest with the list of the world for this many activities beside it, and the activities it marks. */
    const worldOf = async (count) => {
      await page.waitForFunction(({ source, want }) => Number(new RegExp(source).exec(document.querySelector('.listhead h1')?.textContent ?? '')?.[1]) === want, { source: WORLD_HEADING.source, want: count }, { timeout: 15_000 }).catch(() => {});
      const view = await globeAtRest(page);
      return { heading: await page.locator('.listhead h1').textContent(), ids: view.marks.flatMap((mark) => mark.ids).sort((a, b) => a - b) };
    };
    try {
      // Over Zürich the limit is an amount of francs, and the sheet says why.
      await v.openMap();
      await showMap();
      await v.jumpTo('zurich');
      await openFilters();
      await filters.getByRole('button', { name: /^Up to/ }).click();
      await filters.getByRole('button', { name: /^Up to CHF\s20$/ }).waitFor();
      check((await spaced(said)) === `In Swiss francs, the money of the place the map is looking at. ${BY_TABLE}`, `over Zürich the sheet says of its price limit: "${await spaced(said)}"`);
      await closeFilters();
      await v.landed();

      // The globe looks at no one place. Whatever the flat map showed last, the limit is in the app's own money there.
      const world = (await page.evaluate(() => window.otsDemo.ask('/activities'))).activities;
      const within = (usdCents) => world.filter((a) => a.priceCents <= highestWithin(usdCents, 'USD', a.currency));
      const idsOf = (activities) => activities.map((a) => a.id).sort((a, b) => a - b);
      const monies = (activities) => new Set(activities.filter((a) => a.priceCents > 0).map((a) => a.currency)).size;
      await picker.selectOption(WHOLE_WORLD);
      let shown = await worldOf(within(2000).length);
      check(JSON.stringify(await limitSaid()) === JSON.stringify(['Up to $20', `In US dollars while the map shows the whole world. ${BY_TABLE}`]), `on the globe, come from Zürich, the sheet says ${JSON.stringify(await limitSaid())}`);
      check(JSON.stringify(shown.ids) === JSON.stringify(idsOf(within(2000))), `with "Up to $20" the globe should mark the ${within(2000).length} of the world's ${world.length} activities that cost up to 20 dollars by the table; it marks ${shown.ids.length} ("${shown.heading}")`);

      // Turned to the other side of the world it is the same limit in the same money.
      await page.locator('.explore__map .globe').focus();
      for (let turns = 0; turns < 8; turns++) await page.keyboard.press('Shift+ArrowRight');
      await globeAtRest(page);
      check((await limitSaid())[0] === 'Up to $20', `turning the globe changed the limit to "${(await limitSaid())[0]}"`);

      // Ten dollars: what is dearer by the table goes, in whatever money it is priced, and what is not stays.
      await openFilters();
      await filters.getByLabel('Highest price').focus();
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
      await filters.getByRole('button', { name: 'Up to $10', exact: true }).waitFor();
      await closeFilters();
      const cheap = within(1000);
      const dear = world.filter((a) => !cheap.includes(a));
      shown = await worldOf(cheap.length);
      check(monies(cheap) >= 3 && monies(dear) >= 3, `the world should have prices on both sides of ten dollars in several monies: ${monies(cheap)} up to it, ${monies(dear)} above`);
      check(JSON.stringify(shown.ids) === JSON.stringify(idsOf(cheap)), `with "Up to $10" the globe should mark the ${cheap.length} of the world's ${world.length} activities that cost up to 10 dollars by the table; it marks ${shown.ids.length} ("${shown.heading}")`);
      const wrongSide = dear.filter((a) => shown.ids.includes(a.id));
      check(wrongSide.length === 0, `"Up to $10" let through ${wrongSide.slice(0, 5).map((a) => `${a.priceCents} ${a.currency}`).join(', ')}`);

      // Down on the flat map again it is the money of the place once more.
      await picker.selectOption('zurich');
      await flatAtRest(page);
      await v.landed();
      await openFilters();
      await filters.getByRole('button', { name: /^Up to CHF\s10$/ }).waitFor();
      check((await spaced(said)) === `In Swiss francs, the money of the place the map is looking at. ${BY_TABLE}`, `back over Zürich the sheet says of its price limit: "${await spaced(said)}"`);
      await closeFilters();
    } finally {
      // Loaded anew, the map has no filter and is no globe: no other check gets this one's.
      await page.reload();
      await page.locator('.topbar__me').waitFor();
      await v.openMap();
    }
  });

  await step('money: the longest amount stands whole in the join box, and a long price under the title of its card, on the narrowest phones too', page, async () => {
    // The dearest an activity can be where a dollar is a million rials, down to the last hundredth: eighteen characters.
    const LONGEST = 'IRR 499,999,999.50';
    const marked = `price ${stamp}`;
    const box = (locator) => locator.evaluate((el) => (({ left, right, top, bottom, width }) => ({ left, right, top, bottom, width }))(el.getBoundingClientRect()));
    const dear = await v.hostAt('check tehran', { title: `Long ${marked} in the park by the gate`, price: '499999999.50', currency: 'IRR' });
    await v.host({ title: `Short ${marked}`, price: '5' });
    const screens = v.phone ? [size.viewport, { width: 360, height: 740 }, { width: 320, height: 640 }] : [size.viewport];
    try {
      // Somebody who could join looks at it: the host has no price above the box.
      await v.become('Maya');
      for (const screen of screens) {
        const at = `at ${screen.width} px`;
        await page.setViewportSize(screen);
        await v.go(dear);
        const joinbox = page.locator('.joinbox');
        const amount = joinbox.locator('.joinbox__price strong');
        await amount.waitFor();
        check((await amount.innerText()).replace(/\s/g, ' ') === LONGEST, `the join box should cost ${LONGEST}, it says "${await amount.innerText()}"`);
        await onOneLine(amount, `${at} the price of the join box`);
        const around = await box(joinbox);
        const number = await box(amount);
        const each = await box(joinbox.locator('.joinbox__price span'));
        check(number.left >= around.left && number.right <= around.right - 12, `${at} the price runs out of its box: it ends at ${Math.round(number.right)} px, the box at ${Math.round(around.right)}`);
        check(each.left >= number.right || each.top >= number.bottom - 4, `${at} "per person" lies on the price`);
        check(each.left >= around.left && each.right <= around.right - 12, `${at} "per person" runs out of the box`);
        await fitsScreen(page, `${at} the page of an activity with a long price`);

        // Its card in a list: found by its name in the list of the world, with a cheap one beside it.
        await v.go('/');
        await page.getByLabel('Search activities').fill(marked);
        await page.locator('.citypick select').selectOption(WHOLE_WORLD);
        await page.waitForFunction((source) => new RegExp(source).exec(document.querySelector('.listhead h1')?.textContent ?? '')?.[1] === '2', WORLD_HEADING.source);
        await showList();
        const cardOf = (title) => page.locator('.explore__list .acard', { hasText: `${title} ${marked}` });
        const long = { title: await box(cardOf('Long').locator('h3')), price: await box(cardOf('Long').locator('.price')), body: await box(cardOf('Long').locator('.acard__body')) };
        await onOneLine(cardOf('Long').locator('.price'), `${at} the long price on its card`);
        check(long.title.width >= Math.min(150, long.body.width) - 1, `${at} the long price leaves the title of its card ${Math.round(long.title.width)} px of ${Math.round(long.body.width)}`);
        check(long.price.left >= long.body.left - 1 && long.price.right <= long.body.right + 1, `${at} the long price runs out of its card`);
        check(long.price.top >= long.title.bottom - 1 || long.price.left >= long.title.right, `${at} the long price lies on the title of its card`);
        // A short price stays where prices are: beside the title, at the right edge.
        const short = { title: await box(cardOf('Short').locator('h3')), price: await box(cardOf('Short').locator('.price')), body: await box(cardOf('Short').locator('.acard__body')) };
        check(Math.abs(short.price.top - short.title.top) < 6 && short.price.left >= short.title.right && Math.abs(short.price.right - short.body.right) < 2, `${at} a price of $5 should stand beside its title at the right edge of the card, it stands at ${Math.round(short.price.left)}, ${Math.round(short.price.top)} and the title at ${Math.round(short.title.left)}, ${Math.round(short.title.top)}`);
        await fitsScreen(page, `${at} the list with a long price`);
        // The map comes to rest before this screen is left: no flight is cut off half-way.
        await page.getByLabel('Search activities').fill('');
        await globeAtRest(page);
      }
    } finally {
      await page.setViewportSize(size.viewport);
      await v.become('Demo');
      // The static demo saves a moment after a change; a reload before that would find Maya still logged in, and the
      // checks after this one would look at her own activities as their host.
      await page.waitForTimeout(1200);
      // Loaded anew, the map has no search and is no globe: no other check gets this one's.
      await page.reload();
      await page.locator('.topbar__me').waitFor();
      await v.openMap();
    }
  });

  await step('map: a jump to each demo city shows all of its activities, as pins or under a number, clear of the bars, the buttons and the edge', page, async () => {
    await v.openMap();
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
    // The last entry of the picker is the whole world, which is no city: the globe has checks of its own further down.
    const cities = (await page.locator('.citypick select option:not([disabled])').evaluateAll((options) => options.map((option) => ({ id: option.value, name: option.textContent })))).filter((city) => city.id !== WHOLE_WORLD);
    check(cities.length >= 2, 'expected several demo cities to jump between');
    try {
      for (const screen of [size.viewport, ...MORE_SCREENS[size.name]]) {
        await page.setViewportSize(screen);
        const on = `on a ${screen.width}x${screen.height} screen`;
        // The map is over the first city: that one comes last, so that every jump is a jump.
        for (const city of [...cities.slice(1), cities[0]]) {
          await v.jumpTo(city.id);
          const seen = await pinsOnMap(page);
          const listed = Number(/(\d+) activit/.exec(await page.locator('.listhead h1').textContent())?.[1]);
          // Every activity is under exactly one mark: a pin or a dot of its own, or a number it shares with its neighbours.
          check(seen.count >= SAMPLES_PER_CITY && new Set(seen.ids).size === seen.count, `after the jump to ${city.name} ${on} the marks of the map stand for ${seen.count} activities, ${new Set(seen.ids).size} different ones`);
          check(listed === seen.count && seen.inView === seen.count, `after the jump to ${city.name} ${on} (zoom ${seen.zoom}) the list counts ${listed} in view and the marks in view stand for ${seen.inView}, of ${seen.count} activities`);
          check(seen.hidden.length === 0, `after the jump to ${city.name} ${on} (zoom ${seen.zoom}): ${seen.hidden.join('; ')}`);
        }
      }
    } finally {
      await page.setViewportSize(size.viewport);
    }
  });

  await step('map: no mark lies on another, and every activity keeps a pin, a dot or a place under a number that can be pressed and is announced', page, async () => {
    await v.openMap();
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
    // Every city on offer. "The whole world" is on the same list but is no city: it shows the globe, which has its own checks.
    const cities = (await page.locator('.citypick select option:not([disabled])').evaluateAll((options) => options.map((option) => ({ id: option.value, name: option.textContent })))).filter((city) => city.id !== WHOLE_WORLD);
    check(cities.length >= 2, 'expected several demo cities to jump between');
    let dots = 0;
    for (const city of [...cities.slice(1), cities[0]]) {
      await v.jumpTo(city.id);
      // A pin under the pointer is drawn larger and in full: keep the pointer off the map.
      await page.mouse.move(1, 1);
      const seen = await pinsOnMap(page);
      check(seen.count >= SAMPLES_PER_CITY && new Set(seen.ids).size === seen.count, `after the jump to ${city.name} the marks of the map stand for ${seen.count} activities, ${new Set(seen.ids).size} different ones`);
      check(seen.stacked.length === 0, `in ${city.name} (zoom ${seen.zoom}) marks lie on each other: ${seen.stacked.join('; ')}`);
      check(seen.hidden.length === 0, `in ${city.name} (zoom ${seen.zoom}): ${seen.hidden.join('; ')}`);
      check(seen.taken.length === 0, `in ${city.name} (zoom ${seen.zoom}) a press on the middle of a dot or a number goes to something else: ${seen.taken.join('; ')}`);
      for (const pin of seen.pins) {
        check(pin.role === 'button' && pin.tabIndex === 0, `the pin of "${pin.title}" cannot be reached with the keyboard`);
        check(pin.name && pin.name.startsWith(`${pin.title}, `) && pin.name.length > pin.title.length + 2, `the pin of "${pin.title}" should be announced by its title and its price, dot or not; it is announced as "${pin.name}"`);
        // A dot takes a press on 24 pixels across at least. No dot has to make do with less: places that would leave it less share a number instead.
        if (pin.dot) check(pin.pressable >= 24, `the dot of "${pin.title}" takes a press on ${pin.pressable} px only, with the next mark ${Math.round(pin.next)} px away`);
      }
      for (const group of seen.groups) wellMade(group, `in ${city.name}`);
      dots += seen.pins.filter((pin) => pin.dot).length;
    }
    // Some of these cities are too dense for all of their prices on any screen. Without a single dot this check has seen nothing of them.
    check(dots > 0, 'expected some pins to stand as dots in the denser cities');
  });

  await step('map: a dot is a price pin again when pointed at, reached with the keyboard or pressed, and when zooming in makes room', page, async () => {
    await v.openMap();
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
    // Berlin is dense enough for dots on every screen.
    await v.jumpTo('berlin');
    await page.mouse.move(1, 1);
    const before = await pinsOnMap(page);
    const dot = before.pins.find((pin) => pin.dot && pin.own);
    check(dot, 'expected a pin that stands as a dot in Berlin');
    const anchor = page.locator(`.explore__map .leaflet-marker-icon.pin-anchor[data-id="${dot.id}"]`);
    const isDot = () => anchor.evaluate((el) => el.classList.contains('is-mini'));
    const priceShows = () => anchor.locator('.pin').evaluate((el) => getComputedStyle(el).visibility === 'visible');
    // Who stands as a dot and who shares a number, by what they are and not by where on the screen they stand.
    const dotsNow = async () => {
      const seen = await pinsOnMap(page);
      return [...seen.pins.filter((pin) => pin.dot).map((pin) => pin.title).sort(), ...seen.groups.map((group) => `(${[...group.ids].sort((a, b) => a - b).join(' ')})`).sort()].join(' | ');
    };
    check(!(await priceShows()), `the price of "${dot.title}" shows although it stands as a dot`);

    await page.mouse.move(dot.x, dot.y);
    check(await priceShows(), 'pointing at a dot should bring its price');
    await page.mouse.move(1, 1);
    check(!(await priceShows()), 'the price stayed after the pointer had left the dot');

    // Any key first: the browser shows what the keyboard is on only to somebody who is using the keyboard.
    await page.keyboard.press('Shift');
    await anchor.focus();
    check(await priceShows(), 'a dot the keyboard is on should show its price');
    const ring = await anchor.locator('.pin').evaluate((el) => getComputedStyle(el).outlineStyle);
    check(ring === 'solid', `a pin the keyboard is on should have a ring around it, its outline is "${ring}"`);
    await page.keyboard.press('Enter');
    await page.locator('.preview .acard', { hasText: dot.title }).waitFor();
    check(!(await isDot()) && (await priceShows()), 'the selected pin still stands as a dot');
    const around = await pinsOnMap(page);
    check(around.stacked.length === 0, `with "${dot.title}" selected, other marks lie on each other: ${around.stacked.join('; ')}`);
    check(around.pins.some((pin) => pin.selected && pin.id === dot.id), `"${dot.title}" was selected and has no pin of its own`);
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.waitForFunction((el) => el.classList.contains('is-mini'), await anchor.elementHandle());

    await page.mouse.click(dot.x, dot.y);
    await page.locator('.preview .acard', { hasText: dot.title }).waitFor();
    check(!(await isDot()), 'a dot that was pressed still stands as a dot');
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.waitForFunction((el) => el.classList.contains('is-mini'), await anchor.elementHandle());
    await page.mouse.move(1, 1);

    // Sliding the map changes nothing about who is a dot: not on the way, and not once it has come to rest.
    const settled = await dotsNow();
    const area = await page.locator('.explore__map .map-canvas').boundingBox();
    const from = { x: area.x + area.width / 2, y: area.y + area.height * 0.6 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let moved = 8; moved <= 40; moved += 8) {
      await page.mouse.move(from.x + moved, from.y - moved / 2);
      check((await dotsNow()) === settled, 'pins turned into dots or back, or the groups changed, while the map was being moved');
    }
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.mouse.move(1, 1);
    await v.mapAtRest();
    check((await dotsNow()) === settled, 'pins turned into dots or back, or the groups changed, after the map was moved a little');

    // One step closer there is twice the room between the pins.
    await page.locator('.explore__map .map-canvas').focus();
    await page.keyboard.press('Equal');
    await page.waitForFunction((zoom) => {
      const found = /scale\(([-+\d.e]+)\)/.exec(document.querySelector('.explore__map .leaflet-proxy')?.style.transform ?? '');
      return found && Math.abs(Math.log2(Number(found[1])) + 1 - zoom) < 0.01;
    }, before.zoom + 1);
    await v.mapAtRest();
    const closer = await pinsOnMap(page);
    // An activity shows its price when it has a pin of its own that is no dot. The others stand as dots or under
    // a number; closer up some of the numbers fall apart into dots, so the dots alone are not what to count.
    const priced = (seen) => new Set(seen.pins.filter((pin) => !pin.dot).map((pin) => pin.id));
    const still = before.ids.filter((id) => closer.ids.includes(id));
    const wasWithout = still.filter((id) => !priced(before).has(id));
    const grown = wasWithout.filter((id) => priced(closer).has(id));
    const nowWithout = still.filter((id) => !priced(closer).has(id));
    check(grown.length > 0, `one zoom step closer (zoom ${closer.zoom}) none of the ${wasWithout.length} activities without a price on show has its price back`);
    check(nowWithout.length < wasWithout.length, `one zoom step closer (zoom ${closer.zoom}) ${nowWithout.length} activities stand without their price, where ${wasWithout.length} did from further away`);
    check(closer.stacked.length === 0, `one zoom step closer (zoom ${closer.zoom}) marks lie on each other: ${closer.stacked.join('; ')}`);
  });

  await step('map: on every kind of pin the price and the icon stand out from what is behind them, and so does the number of a group', page, async () => {
    await v.openMap();
    const weak = await page.evaluate(() => {
      const colours = (text) => [...text.matchAll(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/g)].filter((found) => found[4] === undefined || Number(found[4]) > 0).map((found) => found.slice(1, 4).map(Number));
      const light = ([r, g, b]) => [r, g, b].map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const between = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
      // The least contrast of one colour against a surface, which may be a fade from one colour to another.
      const least = (colour, surface) => Math.min(...surface.map((behind) => between(colour, behind)));
      const surfaceOf = (style) => (style.backgroundImage !== 'none' ? colours(style.backgroundImage) : colours(style.backgroundColor));
      // A pin of an activity that stands by itself: a round mark with a number has no price to look at.
      const anchor = document.querySelector('.explore__map .leaflet-marker-icon.pin-anchor');
      const label = anchor.querySelector('.pin');
      const mini = anchor.querySelector('.pin-mini');
      const kept = [anchor.className, label.className, mini?.className];
      const found = [];
      try {
        for (const vibe of ['calm', 'lively', 'active']) {
          for (const kind of ['', 'is-featured', 'is-full', 'is-featured is-full', 'is-approx', 'is-live']) {
            for (const selected of [false, true]) {
              const what = `${selected ? 'selected ' : ''}${vibe} pin${kind ? ` (${kind.replace(/is-/g, '')})` : ''}`;
              anchor.classList.remove('is-mini', 'is-hover');
              anchor.classList.toggle('is-selected', selected);
              label.className = `pin pin--${vibe} ${kind}`;
              const behind = surfaceOf(getComputedStyle(label));
              const price = least(colours(getComputedStyle(label.querySelector('.pin__price')).color)[0], behind);
              const icon = least(colours(getComputedStyle(label.querySelector('.pin__icon')).color)[0], behind);
              if (price < 4.5) found.push(`the price of a ${what} has ${price.toFixed(1)}:1`);
              if (icon < 3) found.push(`the icon of a ${what} has ${icon.toFixed(1)}:1`);
            }
            if (!mini) continue;
            // As a dot, a pin is a disc with a ring around it: the two have to differ, whatever part of the map is behind them.
            anchor.classList.remove('is-selected');
            anchor.classList.add('is-mini');
            mini.className = `pin-mini pin--${vibe} ${kind}`;
            const disc = getComputedStyle(mini, '::before');
            const dot = least(colours(disc.borderTopColor)[0], surfaceOf(disc));
            if (dot < 3) found.push(`the dot of a ${vibe} pin${kind ? ` (${kind.replace(/is-/g, '')})` : ''} has ${dot.toFixed(1)}:1 between disc and ring`);
          }
        }
      } finally {
        [anchor.className, label.className] = kept;
        if (mini) mini.className = kept[2];
      }
      // The round mark of a group, drawn here as the map draws it: its number on its disc, and each colour its ring can have beside that disc.
      const group = document.createElement('div');
      group.className = 'pin-group';
      group.innerHTML = '<span class="pin-group__disc" style="--ring: conic-gradient(var(--calm) 0deg 120deg, var(--lively) 120deg 240deg, var(--active) 240deg 360deg)"><b>12</b></span>';
      anchor.parentElement.append(group);
      try {
        for (const kind of ['', 'has-featured']) {
          group.className = `pin-group ${kind}`;
          const number = getComputedStyle(group.querySelector('b'));
          const what = `a group${kind ? ' with something featured in it' : ''}`;
          const written = least(colours(number.color)[0], surfaceOf(number));
          if (written < 4.5) found.push(`the number of ${what} has ${written.toFixed(1)}:1`);
          // The browser names each colour of the ring where its share begins and where it ends.
          const ring = [...new Map(colours(getComputedStyle(group.querySelector('.pin-group__disc')).backgroundImage).map((colour) => [colour.join(' '), colour])).values()];
          if (ring.length !== 3) found.push(`the ring of ${what} should have the three colours of the vibes, it has ${ring.length}`);
          // The ring is told from the disc inside it and from the white line around it.
          for (const colour of ring) if (Math.max(least(colour, surfaceOf(number)), between(colour, [255, 255, 255])) < 3) found.push(`a colour of the ring of ${what} has less than 3:1 beside its disc and beside the white around it`);
        }
      } finally {
        group.remove();
      }
      return found;
    });
    check(weak.length === 0, `too little contrast (a price or a number needs 4.5:1, an icon, a dot or a ring 3:1): ${weak.join('; ')}`);
  });

  if (!v.phone) {
    // On the wide screen only: there a city still fits on the map after it has lost a third of its width.
    await step('map: a jump in the same breath as a change of the size of the map still shows every activity', page, async () => {
      await v.openMap();
      try {
        await page.evaluate(() => {
          // All in one go: the map is asked to jump before it has heard of its new size.
          const map = document.querySelector('.explore__map');
          const box = map.getBoundingClientRect();
          map.style.maxWidth = `${Math.round(box.width * 0.7)}px`;
          map.style.maxHeight = `${Math.round(box.height * 0.8)}px`;
          const jump = document.querySelector('.citypick select');
          jump.value = 'berlin';
          jump.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await v.landed();
        const seen = await pinsOnMap(page);
        check(seen.count >= SAMPLES_PER_CITY && seen.inView === seen.count, `after the jump to Berlin the marks of the smaller map stand for ${seen.count} activities, ${seen.inView} of them in view`);
        check(seen.hidden.length === 0, `after a jump to Berlin on a map that had just become smaller (zoom ${seen.zoom}): ${seen.hidden.join('; ')}`);
      } finally {
        await page.evaluate(() => {
          const map = document.querySelector('.explore__map');
          map.style.maxWidth = '';
          map.style.maxHeight = '';
        });
        await v.mapAtRest();
      }
    });
  }

  if (v.phone) {
    await step('map: where the bars leave no room at all, a jump shows the city from afar and not from close up', page, async () => {
      await v.openMap();
      try {
        await page.setViewportSize(NO_ROOM);
        await v.jumpTo('berlin');
        const seen = await pinsOnMap(page);
        // With no room for the pins the best there is to show is the most of the city: the furthest zoom that still has its streets.
        check(seen.zoom === 12, `with no room on the map the jump to Berlin ended on zoom ${seen.zoom}`);
      } finally {
        await page.setViewportSize(size.viewport);
      }
    });
  }

  await step('map: only what is near is loaded, and "Take me there" still finds the rest', page, async () => {
    await v.openMap();
    // What is loaded, counted by what the marks stand for: several activities may share one.
    const near = (await pinsOnMap(page)).count;
    // The visitor's "own location" is the middle of the ocean here.
    await page.getByRole('button', { name: 'Go to my location' }).click();
    const empty = page.locator('.explore__list .empty', { hasText: 'Nothing in this part of the map' });
    await empty.waitFor({ state: 'attached' });
    const elsewhere = Number(/(\d+) activit/.exec(await empty.textContent())?.[1]);
    check(elsewhere >= 20, `far from everything the list should count what is elsewhere, it says ${elsewhere}`);
    check(near >= 5 && near < elsewhere, `the map opened with marks for ${near} activities while there are ${elsewhere} in the world: it should load the ones around it only`);
    // With activities all over the world, "elsewhere" is a long way off in every direction: the list says how far the nearest are.
    const line = (await empty.locator('p').first().textContent()).trim();
    check(/^\d+ activities elsewhere, the nearest [\d,]+ km from here\.$/.test(line), `the list should say how far the nearest activities are, it says "${line}"`);
    check(Number(/nearest ([\d,]+) km/.exec(line)?.[1].replace(/,/g, '')) >= 1000, `the middle of the South Pacific is a long way from everything, the list says "${line}"`);
    if (v.phone) await page.locator('.viewtoggle').click();
    await empty.getByRole('button', { name: 'Take me there' }).click();
    await page.locator('.explore__list .acard').first().waitFor({ state: 'attached' });
    // "There" is the nearest place with something on, from close up: not a map of the whole world with everything on it.
    await v.mapAtRest();
    const cards = await page.locator('.explore__list .acard').count();
    const seen = await pinsOnMap(page);
    check(seen.zoom >= 10, `"Take me there" should end close to the nearest activities, it ended on zoom ${seen.zoom} with marks for ${seen.count} activities`);
    check(seen.inView === cards, `after "Take me there" the list has ${cards} activities and the marks in view stand for ${seen.inView}`);
    check(cards >= 1 && cards <= 21 && cards < elsewhere, `"Take me there" should show the activities of one place, the list has ${cards} of ${elsewhere}`);
  });

  await groupSteps(browser, page, v, size, stamp);

  await globeSteps(browser, page, v, size);

  // The buttons that zoom are on the laptop's map; on a phone two fingers zoom, and the map is taken down the same way.
  if (!v.phone) await step('map: leaving the page in the middle of a zoom, or just after the window changed its size, leaves no error behind', page, async () => {
    // Loaded anew, the map is the flat one with its buttons, whatever the checks before this one left up.
    await v.go('/');
    await page.reload();
    await page.locator('.topbar__me').waitFor();
    await page.locator('.explore__map .leaflet-marker-icon').first().waitFor({ state: 'attached' });
    const before = problems.length;
    // The map animates a zoom for a quarter of a second. The visitor is gone before it is over.
    for (const wait of [0, 60, 140]) {
      await v.go('/');
      await page.locator('.explore__map .leaflet-control-zoom-in').waitFor();
      await page.waitForTimeout(400);
      await page.locator('.explore__map .leaflet-control-zoom-in').click();
      await page.waitForTimeout(wait);
      await v.go('/wallet');
      await page.getByRole('heading', { level: 1, name: 'Wallet' }).waitFor();
      await page.waitForTimeout(500);
    }
    check(problems.length === before, `leaving the map during a zoom: ${problems.slice(before).join(' | ')}`);
    // The same for a window that changed its size: the map tells whoever listens a fifth of a second later.
    for (const wait of [0, 40, 120]) {
      await v.go('/');
      await page.locator('.explore__map .leaflet-marker-icon').first().waitFor({ state: 'attached' });
      await page.waitForTimeout(400);
      await page.setViewportSize({ width: size.viewport.width - 60, height: size.viewport.height - 40 });
      await page.waitForTimeout(wait);
      await v.go('/wallet');
      await page.getByRole('heading', { level: 1, name: 'Wallet' }).waitFor();
      await page.waitForTimeout(600);
      await page.setViewportSize(size.viewport);
    }
    check(problems.length === before, `leaving the map just after the window changed its size: ${problems.slice(before).join(' | ')}`);
    await v.go('/');
    // Loaded anew, the map is where every other check expects it.
    await page.reload();
    await page.locator('.topbar__me').waitFor();
  });

  if (!v.phone) {
    await step('top bar: on a small laptop or a tablet on its side every link stays on one line and nothing is pushed out of the bar', page, async () => {
      try {
        for (const width of [861, 900, 960, 1024, 1081]) {
          const at = `at ${width} px`;
          await page.setViewportSize({ width, height: 700 });
          await v.go('/tickets');
          await page.locator('.topnav a').first().waitFor();
          const seen = await page.evaluate(() => {
            const box = (el) => (({ left, right, top, bottom }) => ({ left, right, top, bottom }))(el.getBoundingClientRect());
            // The lines its words stand on: a picture beside the words is not a line of its own.
            const lines = (el) => {
              const rects = [];
              const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.textContent.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                rects.push(...[...range.getClientRects()].filter((r) => r.width > 0));
              }
              rects.sort((a, b) => a.top - b.top);
              return rects.filter((r, i) => i === 0 || r.top - rects[i - 1].top > 0.6 * r.height).length;
            };
            const shown = (el) => getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
            const parts = [document.querySelector('.topbar .brand'), ...document.querySelectorAll('.topnav a'), ...document.querySelectorAll('.topbar__right > *')].filter(shown);
            return {
              bar: box(document.querySelector('.topbar')),
              parts: parts.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent).trim().replace(/\s+/g, ' '), lines: lines(el), ...box(el) })),
            };
          });
          const names = seen.parts.map((part) => part.name);
          for (const wanted of ['Explore', 'My tickets', 'Hosting', 'Wallet', 'Demo guide']) check(names.includes(wanted), `${at} the top bar has no "${wanted}": ${names.join(', ')}`);
          check(names.some((name) => /^Host( an activity)?$/.test(name)), `${at} the top bar has no way to host an activity: ${names.join(', ')}`);
          for (const part of seen.parts) {
            check(part.lines <= 1, `${at} "${part.name}" in the top bar is broken over ${part.lines} lines`);
            check(part.left >= seen.bar.left + 8 && part.right <= seen.bar.right - 8, `${at} "${part.name}" runs out of the top bar (${Math.round(part.left)} to ${Math.round(part.right)} of ${Math.round(seen.bar.right)} px)`);
          }
          seen.parts.forEach((part, i) => {
            const next = seen.parts[i + 1];
            if (next) check(next.left >= part.right - 0.5, `${at} "${next.name}" lies on "${part.name}" in the top bar`);
          });
          await fitsScreen(page, `${at} the page under the top bar`);
        }
      } finally {
        await page.setViewportSize(size.viewport);
        await v.go('/');
      }
    });
  }

  await step('filters: the sheet promises the number of activities the list then shows', page, async () => {
    await v.openMap();
    // Move the map so that the city is cut by its edge: part of what is loaded is then out of sight, and the
    // number in view differs from the number loaded. Only then can the sheet be caught counting the wrong one.
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
    const area = await page.locator('.explore__map .map-canvas').boundingBox();
    const from = { x: area.x + area.width * 0.75, y: area.y + area.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - area.width * 0.5, from.y, { steps: 12 });
    // A pause before letting go, so the map stops where it was put instead of gliding on.
    await page.waitForTimeout(200);
    await page.mouse.up();
    await v.mapAtRest();
    await page.getByRole('button', { name: /^Filters/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    await sheet.getByRole('button', { name: 'Next 7 days' }).click();
    await page.waitForTimeout(1000);
    const promised = Number(/Show (\d+)/.exec(await sheet.getByRole('button', { name: /^Show / }).textContent())?.[1]);
    await sheet.getByRole('button', { name: /^Show / }).click();
    await sheet.waitFor({ state: 'detached' });
    const shown = Number(/(\d+) activit/.exec(await page.locator('.listhead h1').textContent())?.[1]);
    const marks = await pinsOnMap(page);
    const loaded = marks.count;
    check(promised === shown && shown > 0, `the sheet said "Show ${promised}" and the list then showed ${shown}`);
    check(marks.inView === shown, `the list shows ${shown} activities and the marks in view stand for ${marks.inView}`);
    check(loaded > shown, `this check needs activities just outside the view to tell the two numbers apart, but ${loaded} are loaded and ${shown} are in view`);
    // On a phone "Clear filters" is in the list, behind the map.
    if (v.phone) await page.locator('.viewtoggle').click();
    await page.getByRole('button', { name: 'Clear filters' }).first().click();
  });

  // ---- Dialogs ----

  await step('activity page: after scrolling down, the Pay button can be pressed', page, async () => {
    samplePath = await v.openSample();
    boughtTitle = await page.locator('.detail__head h1').innerText();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /^Join · / }).click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    const pay = sheet.getByRole('button', { name: /^Pay / });
    await pay.waitFor();
    await page.waitForTimeout(300);
    const box = await pay.boundingBox();
    const at = (x, y) => page.evaluate(([px, py]) => { const el = document.elementFromPoint(px, py); return el?.closest('.modal') ? 'the dialog' : el?.closest('.modal-backdrop') ? 'the dimmed layer' : (el?.className || el?.tagName || 'nothing').toString().split(' ')[0]; }, [x, y]);
    const onButton = await at(box.x + box.width / 4, box.y + box.height / 2);
    check(onButton === 'the dialog', `the left part of the Pay button is covered by "${onButton}"`);
    const onTopBar = await at(size.viewport.width / 2, 20);
    check(onTopBar !== 'topbar' && !/^brand|^topnav|^demo-chip|^btn/.test(onTopBar), `the top bar is still on top of the open sheet (found "${onTopBar}")`);
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2);
    await page.locator('.ticketcode').waitFor();
  });

  await step('dialogs keep the keyboard: payment sheet', page, async () => {
    // Another one than the activity just paid for, which has a ticket now and no Join button.
    await v.openSample([boughtTitle]);
    const join = page.getByRole('button', { name: /^Join · / });
    await join.click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    await sheet.waitFor();
    await keepsTheKeyboard(page, sheet, join, 'payment sheet');
  });

  await step('dialogs keep the keyboard: photos', page, async () => {
    const photo = page.locator('.hero__photo');
    await photo.click();
    const viewer = page.getByRole('dialog', { name: 'Photos' });
    await viewer.waitFor();
    await keepsTheKeyboard(page, viewer, photo, 'photo viewer');
  });

  await step('dialogs keep the keyboard: filters and the demo guide', page, async () => {
    await v.openMap();
    const filters = page.getByRole('button', { name: /^Filters/ });
    await filters.click();
    await page.getByRole('dialog', { name: 'Filters' }).waitFor();
    await keepsTheKeyboard(page, page.getByRole('dialog', { name: 'Filters' }), filters, 'filters');
    const chip = page.getByRole('button', { name: 'Demo guide' });
    await chip.click();
    await page.getByRole('dialog', { name: 'Demo guide' }).waitFor();
    await keepsTheKeyboard(page, page.getByRole('dialog', { name: 'Demo guide' }), chip, 'demo guide');
  });

  await step('dialogs: a press beside one closes it, and focus goes back to what opened it', page, async () => {
    await v.openMap();
    for (const [name, opener] of [['Filters', page.getByRole('button', { name: /^Filters/ })], ['Demo guide', page.getByRole('button', { name: 'Demo guide' })]]) {
      await opener.click();
      const dialog = page.getByRole('dialog', { name });
      await dialog.waitFor();
      await pressBeside(page, name);
      await dialog.waitFor({ state: 'detached' });
      // The browser moves focus as its own answer to a press, after the page has had its say. Give it the time.
      await page.waitForTimeout(100);
      check(await hasFocus(opener), `${name}: closed by a press beside it, focus is on ${await page.evaluate(() => document.activeElement?.tagName)} instead of the button that opened it`);
    }
  });

  await step('an address that cannot be loaded shows an error, not the screen before it', page, async () => {
    await v.go(samplePath);
    const title = await page.locator('.detail__head h1').textContent();
    await v.go('/a/999999');
    await page.getByRole('heading', { name: "That didn't load" }).waitFor();
    check((await page.getByRole('heading', { level: 1, name: title }).count()) === 0, 'the activity that was open before is still on screen');
    // Trying again does nothing for an activity that is not there: the error offers a way on, under the same name as every other one.
    check((await page.locator('.empty').getByRole('link', { name: 'Back to the map' }).count()) === 1, 'an activity that does not exist leaves the visitor with "Try again" and no way on');
    await page.locator('.empty').getByRole('link', { name: 'Back to the map' }).click();
    await page.locator('.explore').waitFor();
  });

  // ---- Long words ----

  await step('long words: the publish sheet, the activity page and the list on the map fit the screen', page, async () => {
    const sheet = await v.fillHostForm({ title: LONG_TITLE });
    await insideScreen(page, sheet, 'the payment sheet');
    await insideScreen(page, sheet.locator('.order li').first().locator('span').last(), 'the price in the payment sheet');
    await onOneLine(sheet.locator('.order li').first().locator('span').last(), 'the price in the payment sheet');
    await insideScreen(page, sheet.getByRole('button', { name: 'Close' }), 'the close button of the payment sheet');
    await sheet.getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: LONG_TITLE }).waitFor();
    longPath = v.here();
    await fitsScreen(page, 'the activity page');
    await v.openList();
    const card = page.locator('.explore__list .acard', { hasText: LONG_TITLE });
    await card.waitFor();
    const list = page.locator('.explore__list');
    const wider = await list.evaluate((el) => el.scrollWidth - el.clientWidth);
    check(wider <= 1, `the list on the map is ${wider} px wider than its column`);
    for (const price of await list.locator('.acard .price').all()) await insideScreen(page, price, 'a price in the list');
    await onOneLine(card.locator('.price'), 'the price beside the long title');
    await fitsScreen(page, 'the map screen');
  });

  await step('long words: hosting, the door list and a profile with a link in the bio fit the screen', page, async () => {
    check(longPath, 'needs the activity with the long title');
    await v.go('/hosting');
    await page.locator('.hostrow', { hasText: LONG_TITLE }).waitFor();
    await fitsScreen(page, 'the hosting page');
    await v.go(`${longPath}/door`);
    await page.getByRole('heading', { level: 1, name: LONG_TITLE }).waitFor();
    await fitsScreen(page, 'the door list');
    await v.go('/profile');
    await page.getByLabel(/^Bio/).fill(LONG_LINK);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toastSaying(page, 'Profile saved.').waitFor();
    await page.getByRole('link', { name: 'View public profile' }).click();
    await page.getByText(LONG_LINK).waitFor();
    await fitsScreen(page, 'the public profile');
  });

  // ---- Editing ----

  await step('host form: moving the pin leaves a hand-written address alone', page, async () => {
    check(longPath, 'needs the activity hosted earlier');
    await v.go(`${longPath}/edit`);
    const address = page.getByLabel('Address or meeting point');
    await address.waitFor();
    const written = await address.inputValue();
    check(written === '12 Check Street, 4th floor', `the form should open with the saved address, got "${written}"`);
    const pin = await page.locator('.map-canvas--picker .pin-dot').boundingBox();
    await page.locator('.map-canvas--picker').click({ position: { x: 60, y: 60 } });
    // Time enough for the address service (stubbed here) to answer, if it was asked.
    await page.waitForTimeout(700);
    const moved = await page.locator('.map-canvas--picker .pin-dot').boundingBox();
    check(Math.abs(moved.x - pin.x) + Math.abs(moved.y - pin.y) > 20, 'the pin did not move');
    check((await address.inputValue()) === written, `moving the pin replaced the address with "${await address.inputValue()}"`);
  });

  await step('"Host an activity" opened from the edit screen is an empty form', page, async () => {
    check(longPath, 'needs the activity hosted earlier');
    await v.go(`${longPath}/edit`);
    await page.getByRole('heading', { name: 'Edit your activity' }).waitFor();
    await (v.phone ? page.locator('.tabbar').getByRole('link', { name: 'Host' }) : page.locator('.topbar').getByRole('link', { name: /Host an activity/ })).click();
    await page.getByRole('heading', { name: 'Host an activity' }).waitFor();
    check((await page.getByLabel('Title', { exact: true }).inputValue()) === '', 'the new form still carries the title of the activity that was being edited');
    check((await page.getByLabel('Address or meeting point').inputValue()) === '', 'the new form still carries the address of the activity that was being edited');
    check((await page.locator('.map-canvas--picker .pin-dot').count()) === 0, 'the new form still carries the pin of the activity that was being edited');
    check((await page.getByText('Guests have already joined').count()) === 0, 'the new form says guests have already joined');
    await page.getByRole('button', { name: 'Continue · $1' }).waitFor();
  });

  await step('dialogs keep the keyboard: cancelling an activity', page, async () => {
    check(longPath, 'needs the activity hosted earlier');
    await v.go(longPath);
    const cancel = page.getByRole('button', { name: 'Cancel this activity' });
    await cancel.click();
    const dialog = page.getByRole('dialog', { name: 'Cancel this activity?' });
    await dialog.waitFor();
    await keepsTheKeyboard(page, dialog, cancel, 'cancel confirmation');
  });

  await step('host form: where guests have joined and the place is fixed, the map does not offer to drop a pin', page, async () => {
    // Maya's sample activities have guests, so their time and place can no longer be changed.
    await v.become('Maya');
    await v.go('/hosting');
    await page.locator('.hostrow:not(.is-past)', { hasText: /[1-9]\d*\/\d+ going/ }).first().getByRole('link', { name: /^Edit / }).click();
    await page.getByText('Guests have already joined').waitFor();
    const map = page.locator('.map-canvas--picker');
    // Walk to the map with Tab, as a keyboard user would.
    await page.getByLabel(/^Description/).focus();
    for (let i = 0; i < 80 && !(await hasFocus(map)); i++) await page.keyboard.press('Tab');
    check(await hasFocus(map), 'Tab never reached the map');
    check((await keyHint(map)) === 'none', `the place is fixed, yet the map says ${await keyHint(map)}`);
    await page.waitForTimeout(300);
    const pin = await map.locator('.pin-dot').boundingBox();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    const still = await map.locator('.pin-dot').boundingBox();
    check(Math.abs(still.x - pin.x) + Math.abs(still.y - pin.y) < 1, 'Enter moved the pin of an activity whose place is fixed');
  });

  await step('forms: Enter in a field sends the form once; in a text area, or with the button disabled, it sends nothing', page, async () => {
    // Still Maya. A ticket checked in twice would be answered with "was already checked in".
    await page.getByRole('button', { name: 'Demo guide' }).click();
    await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Open her door list/ }).click();
    const guest = page.locator('.door li').first();
    await guest.waitFor();
    if (await guest.evaluate((row) => row.classList.contains('is-in'))) await guest.locator('.checkbtn').click();
    await guest.locator('.checkbtn[aria-pressed=false]').waitFor();
    const code = /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(await guest.locator('.door__who .muted').innerText())?.[0];
    check(code, 'the door list shows no ticket code to type');
    const field = page.getByLabel('Ticket code');
    await field.press('Enter');
    await field.fill(code);
    await field.press('Enter');
    await toastSaying(page, ' is checked in.').waitFor();
    await guest.locator('.checkbtn[aria-pressed=true]').waitFor();
    await page.waitForTimeout(300);
    check((await toastSaying(page, 'was already checked in').count()) === 0, 'one press of Enter checked the ticket in twice');
    const refused = await page.locator('.toast--error').allInnerTexts();
    check(refused.length === 0, `Enter in the empty field sent the form, which was answered with "${refused[0]}"`);

    await v.go('/profile');
    const name = page.getByLabel('Name shown to others');
    const bio = page.getByLabel(/^Bio/);
    const saved = toastSaying(page, 'Profile saved.');
    await name.waitFor();
    await saved.waitFor({ state: 'detached' });
    // Nothing has changed yet, so "Save" is switched off.
    await name.press('Enter');
    await bio.fill('Hosts on rooftops');
    await bio.press('Enter');
    await page.waitForTimeout(300);
    check((await saved.count()) === 0, 'Enter saved the profile although "Save" was switched off, or from inside the text area');
    check((await bio.inputValue()) === 'Hosts on rooftops\n', `Enter in the text area should start a new line, the bio reads ${JSON.stringify(await bio.inputValue())}`);
    await name.press('Enter');
    await saved.waitFor();
  });

  // ---- As a guest who has not verified her ID ----

  await step('long words: the payment sheet of a guest fits the screen', page, async () => {
    check(longPath, 'needs the activity with the long title');
    await v.become('Lia');
    await v.go(longPath);
    await page.getByRole('button', { name: /^Join · / }).click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    await sheet.waitFor();
    await insideScreen(page, sheet, 'the payment sheet');
    await insideScreen(page, sheet.locator('.order__total span').last(), 'the total in the payment sheet');
    await onOneLine(sheet.locator('.order li').first().locator('span').last(), 'the price in the payment sheet');
    await insideScreen(page, sheet.getByRole('button', { name: 'Close' }), 'the close button of the payment sheet');
    await insideScreen(page, sheet.getByRole('button', { name: /^Pay / }), 'the Pay button');
    await page.keyboard.press('Escape');
  });

  await step('group lobby: fits the screen, says its link stays in this browser, and words a group of one properly', page, async () => {
    check(longPath, 'needs the activity with the long title');
    await v.go(longPath);
    check((await page.locator('.pagebar').getByRole('button', { name: 'Share' }).count()) === 0, 'the demo offers to share an activity that only exists in this browser');
    await page.getByRole('button', { name: /Party up with friends/ }).click();
    const invite = page.locator('.invite');
    await invite.waitFor();
    await fitsScreen(page, 'the group lobby');
    check(/opens only here/.test(await invite.textContent()), 'the lobby should say that the invite link opens in this browser only');
    check(!/Send them this link/.test(await invite.textContent()), 'the lobby still says to send the link to friends');
    check((await invite.getByRole('button', { name: 'Share' }).count()) === 0, 'the lobby offers to share a link that only works in this browser');
    check((await invite.getByLabel('Invite link').inputValue()).includes('#/g/'), 'the invite link should still be shown, to open in another tab');
    const fine = await page.locator('.lobby__action .fineprint').textContent();
    check(/Everyone in the group gets a spot, or nobody does/.test(fine) && !/All 1 of you/.test(fine), `a group of one reads "${fine}"`);
  });

  await step('group lobby: the invite link is said to be copied only when it was', page, async () => {
    const copy = page.locator('.invite').getByRole('button', { name: 'Copy' });
    await copy.waitFor();
    // A browser that refuses the clipboard: nothing was copied, so nothing may say so.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('refused')) } }));
    await copy.click();
    await toastSaying(page, "Couldn't copy the link").waitFor();
    check((await toastSaying(page, 'Invite link copied.').count()) === 0, '"Invite link copied." was announced although nothing was copied');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => Promise.resolve(void (window.copied = text)) } }));
    await copy.click();
    await toastSaying(page, 'Invite link copied.').waitFor();
    check((await page.evaluate(() => window.copied)) === (await page.locator('.invite').getByLabel('Invite link').inputValue()), 'what was copied is not the invite link on screen');
    // Give the browser its own clipboard back for the checks that follow.
    await page.evaluate(() => void delete navigator.clipboard);
  });

  await step('group lobby: a wrong link shows an error with a way out, and "Try again" does not reload the page', page, async () => {
    const title = await page.locator('.lobby__activity h1').textContent();
    await v.go('/g/NOPE1234');
    await page.getByText('That group link is not valid.').waitFor();
    check((await page.getByText(title).count()) === 0, 'the group that was open before is still on screen');
    await page.getByRole('link', { name: 'Back to the map' }).waitFor();
    await page.evaluate(() => void (window.stillTheSamePage = true));
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByText('That group link is not valid.').waitFor();
    check(await page.evaluate(() => window.stillTheSamePage === true), '"Try again" loaded the whole page anew');
  });

  await step('dialogs keep the keyboard: the ID check opens on its first field', page, async () => {
    await v.go('/profile');
    const verify = page.getByRole('button', { name: 'Verify my ID' });
    await verify.click();
    const dialog = page.getByRole('dialog', { name: 'Verify your ID' });
    await dialog.waitFor();
    check(await hasFocus(dialog.getByLabel('Full legal name')), 'the name field asks for focus when the ID check opens, and did not get it');
    await keepsTheKeyboard(page, dialog, verify, 'ID check');
  });

  // ---- A finished group, seen from outside ----

  await step('group lobby: someone outside a finished group is not told they are in', page, async () => {
    await v.become('Demo');
    await page.getByRole('button', { name: 'Demo guide' }).click();
    await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Start a group/ }).click();
    await page.locator('.members li').nth(2).waitFor();
    await page.getByRole('button', { name: /I'll pay for everyone/ }).click();
    await page.getByRole('dialog', { name: 'Pay for the group' }).getByRole('button', { name: /^Pay / }).click();
    await page.getByRole('heading', { name: "You're all in" }).waitFor();
    const lobby = v.here();
    // Demo is rightly told so; let that message pass before somebody else looks.
    await toastSaying(page, "You're all in!").waitFor({ state: 'detached' });
    await v.become('Tim');
    await v.go(lobby);
    await page.getByRole('heading', { name: 'This group is complete' }).waitFor();
    check((await page.getByText("You're all in").count()) === 0, 'a visitor without a ticket is told "You\'re all in"');
    await page.getByRole('link', { name: 'See the activity' }).waitFor();
  });

  // ---- The demo guide's shortcuts, for a visitor who has already been around ----
  //
  // Each shortcut is taken as a persona, and by now the visitor has been that persona: they hold tickets, are in
  // groups and host activities. A shortcut that sends them where one of those turns them away is of no use.

  const guide = page.getByRole('dialog', { name: 'Demo guide' });
  const firstShortcut = guide.locator('.try').first().getByRole('button');
  const titles = page.locator('.detail__head h1, .lobby__activity h1');

  /**
   * Press one of the guide's shortcuts and wait for the screen it leads to. A shortcut that has somewhere to go
   * closes the guide; one that is turned away leaves it open under an error. And it has to lead somewhere: back
   * on the screen the visitor came from, they are shown what they have already done.
   */
  async function shortcut(button) {
    await page.locator('.toast--error').first().waitFor({ state: 'detached' });
    const from = v.here();
    const shown = (await titles.count()) ? await titles.first().innerText() : '';
    if (!(await guide.isVisible())) await page.getByRole('button', { name: 'Demo guide' }).click();
    await (typeof button === 'string' || button instanceof RegExp ? guide.getByRole('button', { name: button }) : button).click();
    await Promise.race([guide.waitFor({ state: 'detached' }), page.locator('.toast--error').first().waitFor()]);
    const refusal = await page.locator('.toast--error').allInnerTexts();
    check(refusal.length === 0, `the shortcut was turned away: "${refusal[0]}"`);
    check(v.here() !== from, `the shortcut led back to ${shown ? `"${shown}"` : 'the screen the visitor was on'}`);
    // The activity that was on screen stays there for a moment. Let it go before anything is read off the new screen.
    if (shown) await page.waitForFunction((old) => ![...document.querySelectorAll('.detail__head h1, .lobby__activity h1')].some((h) => h.textContent === old), shown);
  }

  /** The lobby a shortcut led to: which activity, and that the visitor and two friends are in it. */
  async function lobbyOfThree() {
    await page.locator('.members li').nth(2).waitFor();
    const people = await page.locator('.members li').count();
    check(people === 3, `the guide's group should be the visitor and two friends, it has ${people} people`);
    return titles.first().innerText();
  }

  /** The activity a shortcut led to, where this visitor must still be able to get a ticket. */
  async function stillToJoin() {
    await page.locator('.joinbox').waitFor();
    const name = await titles.first().innerText();
    check((await page.locator('.ticketcode').count()) === 0, `the shortcut opened "${name}", where the visitor already has a ticket`);
    check((await page.locator('.joinbox').getByText("You're hosting this").count()) === 0, `the shortcut opened "${name}", which the visitor hosts`);
    const join = page.getByRole('button', { name: /^Join · / });
    check((await join.count()) === 1 && (await join.isEnabled()), `the shortcut opened "${name}", where the visitor cannot join`);
    return name;
  }

  async function buyTicket() {
    await page.getByRole('button', { name: /^Join · / }).click();
    await page.getByRole('dialog', { name: 'Get your spot' }).getByRole('button', { name: /^Pay / }).click();
    await page.locator('.ticketcode').waitFor();
  }

  await step('demo guide: "Start a group" goes somewhere else once the visitor has a ticket where it went before', page, async () => {
    await v.become('Demo');
    await shortcut(/Start a group/);
    const first = await lobbyOfThree();
    // The visitor thinks again: no group, a ticket of their own.
    await page.getByRole('button', { name: 'Dissolve the group' }).click();
    await page.locator('.joinbox').waitFor();
    await buyTicket();
    await shortcut(/Start a group/);
    const second = await lobbyOfThree();
    check(second !== first, `the guide started a group for "${second}" again, where the visitor has a ticket`);
  });

  await step('demo guide: "Start a group" starts a new one while the spots of the last group are held', page, async () => {
    await shortcut(/Start a group/);
    const held = await lobbyOfThree();
    await page.getByRole('button', { name: /Everyone pays their own/ }).click();
    await page.locator('.holdclock').waitFor();
    // A group under a hold takes nobody in, so the two friends cannot be brought to it once more.
    await shortcut(/Start a group/);
    const next = await lobbyOfThree();
    check(next !== held, `the guide went back to the group for "${next}", whose spots are being held`);
  });

  await step('demo guide: "Join an activity" names one the visitor can still join, and another once they have', page, async () => {
    await page.getByRole('button', { name: 'Demo guide' }).click();
    // The button names the activity once the guide has looked at the map as this visitor.
    await firstShortcut.filter({ hasText: '“' }).waitFor();
    const named = (await firstShortcut.innerText()).replace(/^.*“(.*)”.*$/s, '$1');
    await shortcut(firstShortcut);
    const first = await stillToJoin();
    check(first === named, `the button said "${named}" and opened "${first}"`);
    await buyTicket();
    await page.getByRole('button', { name: 'Demo guide' }).click();
    await firstShortcut.filter({ hasText: '“' }).waitFor();
    check(!(await firstShortcut.innerText()).includes(`“${first}”`), `the button still names "${first}", where the visitor has a ticket now`);
    await shortcut(firstShortcut);
    await stillToJoin();
  });

  await step('demo guide: a persona the visitor has renamed is not sent to join what they host', page, async () => {
    check(longPath, 'needs the activity Demo hosted earlier');
    const rename = async (name) => {
      await v.go('/profile');
      await page.getByLabel('Name shown to others').fill(name);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.locator('h1.pagetitle', { hasText: name }).waitFor();
    };
    await rename('Alex');
    try {
      // What Demo hosts starts sooner than any sample with room, so it is the first the guide comes to.
      await shortcut(firstShortcut);
      await stillToJoin();
    } finally {
      // The checks after this one look for Demo by name.
      await rename('Demo');
    }
  });

  await step('demo guide: the 18+ door stays shut for the teenager, and the 16+ shortcut finds a door he has not been through', page, async () => {
    await shortcut(/Try an 18\+ activity/);
    await page.locator('.joinbox').getByText(/This one is for ages \d+ and up/).waitFor();
    // Turned away, he is not told how to bring friends or how to get a refund: the one thing the box offers is the way on.
    const box = page.locator('.joinbox');
    check((await box.getByRole('button', { name: /Party up with friends/ }).count()) === 0, 'the box that turns the teenager away still shows "Party up with friends"');
    check((await box.locator('.fineprint').count()) === 0, `the box that turns the teenager away still explains what does not concern him: "${(await box.locator('.fineprint').allInnerTexts()).join(' ')}"`);
    check((await box.getByRole('link', { name: 'Find something else' }).count()) === 1, 'the box that turns the teenager away should offer "Find something else"');
    await shortcut(/Try a 16\+ one/);
    await stillToJoin();
    await buyTicket();
    // Pressed again, it must not lead back to the door he has just been through.
    await shortcut(/Try a 16\+ one/);
    await stillToJoin();
  });

  // ---- Logging in ----

  await step('a failed login leaves no error on the sign-up form', page, async () => {
    await v.go('/profile');
    await page.getByRole('button', { name: 'Log out' }).click();
    await v.go('/login');
    await page.getByLabel('E-mail').fill('nobody@example.com');
    await page.getByLabel(/^Password/).fill('not the password');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Wrong e-mail or password.' }).waitFor();
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.getByRole('heading', { name: 'Join OTS' }).waitFor();
    check((await page.getByRole('alert').count()) === 0, 'the sign-up form opens with the error of the failed login');
  });

  await step('forms: a field that is empty or malformed is pointed out by the browser, and nothing is sent', page, async () => {
    await v.go('/signup');
    const email = page.getByLabel('E-mail');
    await page.getByLabel('What should people call you?').fill('Nora Nomail');
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByLabel(/or older/).check();
    await page.evaluate(() => {
      window.pointedOut = [];
      document.addEventListener('invalid', (event) => window.pointedOut.push(event.target.type), true);
    });
    const create = page.getByRole('button', { name: 'Create my account' });
    await create.click();
    check(await email.evaluate((field) => field === document.activeElement && field.validity.valueMissing), 'the empty e-mail field should get the focus and the browser\'s message');
    await email.fill('not an address');
    await create.click();
    check(await email.evaluate((field) => field === document.activeElement && field.validity.typeMismatch), 'the malformed e-mail should get the focus and the browser\'s message');
    const pointedOut = await page.evaluate(() => window.pointedOut.join(','));
    check(pointedOut === 'email,email', `the browser should have pointed at the e-mail field twice, it pointed at "${pointedOut}"`);
    await page.waitForTimeout(300);
    check((await page.getByRole('alert').count()) === 0 && (await page.locator('.topbar__me').count()) === 0, 'the form was sent although the browser found a field wrong');
  });

  await step('two-step login: the password comes first, the recovery codes stay until their own button, "copied" only when copied', page, async () => {
    await v.go('/signup');
    await page.getByLabel('What should people call you?').fill('Tess Tester');
    await page.getByLabel('E-mail').fill(`tess-${stamp}@example.com`);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByLabel(/or older/).check();
    await page.getByRole('button', { name: 'Create my account' }).click();
    await page.locator('.topbar__me').waitFor();
    await v.go('/profile');
    const turnOn = page.getByRole('button', { name: 'Turn on' });
    await turnOn.click();
    const setup = page.getByRole('dialog', { name: 'Turn on two-step login' });
    const password = setup.getByLabel('Password');
    await password.waitFor();
    check(await hasFocus(password), 'the password field asks for focus when the dialog opens, and did not get it');
    check((await setup.locator('code.secret').count()) === 0, 'the key for the authenticator app is shown before the password was given');
    await password.fill(PASSWORD);
    await setup.getByRole('button', { name: 'Continue' }).click();
    const key = await setup.locator('code.secret').innerText();
    // Typed by hand, it is read group by group: a group of four on two lines reads as two.
    const groups = key.trim().split(/\s+/);
    check(groups.length >= 4 && groups.every((group) => group.length <= 4), `the key should be shown in groups of four, it is "${key}"`);
    for (const group of new Set(groups)) check((await linesOfPhrase(setup.locator('code.secret'), group)) === 1, `the group "${group}" of the key "${key}" is split over two lines`);
    await insideScreen(page, setup.locator('code.secret'), 'the key for the authenticator app');
    await setup.getByLabel('The 6-digit code the app shows').fill(authenticatorCode(key));
    await setup.getByRole('button', { name: 'Turn on' }).click();
    const codes = page.getByRole('dialog', { name: 'Save your recovery codes' });
    await codes.locator('.recovery li').first().waitFor();
    // Shown this once: neither Escape nor a press beside the dialog may take them away.
    await page.keyboard.press('Escape');
    await page.mouse.click(4, 4);
    await page.waitForTimeout(300);
    check((await codes.locator('.recovery li').count()) === 8, 'Escape or a press beside the dialog closed the recovery codes');
    // Nor may such a press take the keyboard out of a dialog that stays.
    await page.keyboard.press('Tab');
    check(await codes.evaluate((dialog) => dialog.contains(document.activeElement)), 'Tab did not bring the keyboard into the recovery codes');
    await page.mouse.click(4, 4);
    await page.waitForTimeout(100);
    check(await codes.evaluate((dialog) => dialog.contains(document.activeElement)), 'a press beside the recovery codes took the keyboard out of the dialog');
    check((await codes.getByRole('button', { name: 'Close' }).count()) === 0, 'the recovery codes dialog has a close button besides "I\'ve saved them"');
    // A browser that refuses the clipboard: nothing was copied, so nothing may say so.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('refused')) } }));
    await codes.getByRole('button', { name: 'Copy' }).click();
    await toastSaying(page, "Couldn't copy").waitFor();
    check((await toastSaying(page, 'Recovery codes copied.').count()) === 0, '"Recovery codes copied." was announced although nothing was copied');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => Promise.resolve(void (window.copied = text)) } }));
    await codes.getByRole('button', { name: 'Copy' }).click();
    await toastSaying(page, 'Recovery codes copied.').waitFor();
    check((await page.evaluate(() => window.copied.split('\n').length)) === 8, 'the copy should hold all eight codes');
    await codes.getByRole('button', { name: "I've saved them" }).click();
    await codes.waitFor({ state: 'detached' });
  });

  await step('demo guide: "Host an activity" leaves a visitor with an account of their own who they are', page, async () => {
    const whoseProfile = async () => {
      await v.go('/profile');
      // The screen being left has a title of its own: read the one in the head of the profile.
      return page.locator('.profilehead h1.pagetitle').innerText();
    };
    check((await whoseProfile()) === 'Tess Tester', 'needs the account that was signed up in the check before this one');
    await shortcut(/Host an activity/);
    await page.getByLabel('Title', { exact: true }).waitFor();
    const now = await whoseProfile();
    check(now === 'Tess Tester', `Tess Tester pressed "Host an activity" in the guide and is ${now} now`);
  });

  // ---- Checks that move the demo's clock come last ----

  await step('wallet: money earned in two countries is two sets of figures, never one sum, and each is paid out by itself', page, async () => {
    const spaced = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const figure = (currency, label) => page.locator(`.moneyset[data-currency=${currency}] .stat`, { hasText: label }).locator('.stat__value');
    const sell = async (at) => {
      await v.go(`${at}/door`);
      await page.getByRole('button', { name: 'Add sample guests' }).first().click();
      await toastSaying(page, '3 sample guests bought tickets.').waitFor();
      await noToasts(page);
    };

    // Whoever is logged in has earned nothing so far: one set of zeros, with no currency named above it.
    await v.go('/wallet');
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    await page.locator('.stat', { hasText: 'Pending' }).first().waitFor();
    check((await page.locator('.moneyset').count()) === 0 && (await page.locator('.stats').count()) === 1, 'this check needs an account that has earned nothing yet: one set of figures');

    // Three guests at 10 dollars in New York, three at 1,800 yen in Tokyo. OTS keeps 5% of each.
    const dollars = await v.host({ title: `Earning dollars ${stamp}`, price: '10' });
    const yen = await v.hostAt('check tokyo', { title: `Earning yen ${stamp}`, price: '1800', currency: 'JPY' });
    await sell(dollars);
    await sell(yen);

    await v.go('/wallet');
    await page.locator('.moneyset').first().waitFor();
    check((await page.locator('.moneyset').count()) === 2, `dollars and yen should be two sets of figures, the wallet has ${await page.locator('.moneyset').count()}`);
    check((await spaced(page.locator('.moneyset[data-currency=USD] .moneyset__title'))) === 'US dollars USD' && (await spaced(page.locator('.moneyset[data-currency=JPY] .moneyset__title'))) === 'Japanese yen JPY', 'each set should stand under the name of its currency');
    check((await figure('USD', 'Pending').innerText()) === '$28.50' && (await figure('JPY', 'Pending').innerText()) === '¥5,130', `pending should be $28.50 and ¥5,130, it is ${await figure('USD', 'Pending').innerText()} and ${await figure('JPY', 'Pending').innerText()}`);
    check((await figure('USD', 'Ready to pay out').innerText()) === '$0' && (await figure('JPY', 'Ready to pay out').innerText()) === '¥0', 'nothing should be payable before the activities end');
    check((await page.getByRole('button', { name: /^Pay out/ }).count()) === 1 && (await page.getByRole('button', { name: /^Pay out/ }).isDisabled()), 'with nothing ready there should be one "Pay out" button, switched off');
    await fitsScreen(page, 'the wallet with two currencies');

    // The hosting page names both amounts, one below the other.
    await v.go('/hosting');
    const earnedSoFar = page.locator('.stat', { hasText: 'Earned so far' }).locator('.amounts span');
    await earnedSoFar.first().waitFor();
    check(JSON.stringify((await earnedSoFar.allInnerTexts()).sort()) === JSON.stringify(['$28.50', '¥5,130'].sort()), `"Earned so far" should name $28.50 and ¥5,130, it names ${(await earnedSoFar.allInnerTexts()).join(' and ')}`);
    check((await spaced(page.locator('.hostrow', { hasText: `Earning yen ${stamp}` }).locator('.hostrow__nums'))).includes('¥5,130 earned'), 'the row of the Tokyo activity should say ¥5,130 earned');
    await fitsScreen(page, 'the hosting page with two currencies');

    // A day and a bit later both are over, and each currency has a button of its own.
    await page.evaluate(() => window.otsDemo.skipTime(30));
    await v.go('/wallet');
    await page.getByRole('button', { name: 'Pay out ¥5,130' }).waitFor();
    await page.getByRole('button', { name: 'Pay out $28.50' }).waitFor();
    check((await page.locator('.payout__buttons .btn').count()) === 2, 'there should be one "Pay out" button for each currency');
    await insideScreen(page, page.locator('.payout__buttons'), 'the two "Pay out" buttons');
    await page.getByRole('button', { name: 'Pay out ¥5,130' }).click();
    await toastSaying(page, '¥5,130 is on its way to your bank.').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.moneyset[data-currency=JPY] .stat')].some((stat) => stat.querySelector('.stat__label')?.textContent === 'Paid out' && stat.querySelector('.stat__value')?.textContent === '¥5,130'));
    check((await figure('JPY', 'Ready to pay out').innerText()) === '¥0', 'the yen have been paid out');
    check((await figure('USD', 'Ready to pay out').innerText()) === '$28.50' && (await figure('USD', 'Paid out').innerText()) === '$0', 'paying out the yen must leave the dollars where they are');
    check((await page.getByRole('button', { name: /^Pay out/ }).count()) === 1, 'with the yen gone, one "Pay out" button is left');
    await page.getByRole('button', { name: 'Pay out $28.50' }).click();
    await toastSaying(page, '$28.50 is on its way to your bank.').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.entries li')].filter((entry) => entry.textContent.includes('Payout')).length === 2);
    const paidOut = await page.locator('.entries li', { hasText: 'Payout' }).locator('.entries__amount').allInnerTexts();
    check(JSON.stringify(paidOut.map((text) => text.replace(/\s+/g, '')).sort()) === JSON.stringify(['−$28.50', '−¥5,130'].sort()), `the two payouts should be listed as −$28.50 and −¥5,130, the wallet lists ${paidOut.join(' and ')}`);

    // What OTS itself made of it is counted per currency too: 5% of three tickets at 1,800 yen is 270 yen, to the yen.
    await v.become('Demo');
    await v.go('/admin');
    await page.getByRole('heading', { name: 'Platform revenue' }).waitFor();
    // By its label alone: the hint of one figure names two of the others.
    const made = (currency, label) => page.locator(`.moneyset[data-currency=${currency}] .stat`).filter({ has: page.locator('.stat__label', { hasText: label }) });
    const cut = made('JPY', /^Commission/);
    await cut.waitFor();
    check((await cut.locator('.stat__value').innerText()) === '¥270' && (await spaced(cut.locator('.stat__hint'))) === 'on ¥5,400 of ticket sales', `the commission in yen should be ¥270 on ¥5,400 of ticket sales, the page says ${await spaced(cut)}`);
    check((await spaced(made('JPY', /^Listing fees$/).locator('.stat__hint'))) === '¥150 standard · ¥300 featured', 'the yen figures should name what a listing costs in yen');
    check(/^\$[\d,.]+$/.test(await made('USD', /^Commission/).locator('.stat__value').innerText()), 'the commission in dollars should stand in a set of its own');
    const toHosts = await spaced(page.locator('.stat').filter({ has: page.locator('.stat__label', { hasText: /^Tickets sold$/ }) }).locator('.stat__hint'));
    check(toHosts.includes('¥5,130') && /\$[\d,.]+/.test(toHosts) && toHosts.endsWith('paid out to hosts'), `what went out to hosts should be named in yen and in dollars, the page says "${toHosts}"`);
    await fitsScreen(page, 'the admin page with two currencies');
  });

  await step('an activity that is already under way can still be edited', page, async () => {
    const started = await v.host({ title: `Under way ${stamp}` });
    // It was set to start within the next hour and a half and to last two hours.
    await page.evaluate(() => window.otsDemo.skipTime(2));
    await v.go(`${started}/edit`);
    await page.getByLabel(/^Description/).fill('Bring a friend.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await toastSaying(page, 'Changes saved.').waitFor();
    await page.getByText('Bring a friend.').waitFor();
  });

  await step('a session that ended behind the app leads to the login screen, and from there back', page, async () => {
    await v.go('/hosting');
    await page.getByRole('heading', { name: 'Hosting' }).waitFor();
    // Every session is good for 30 days; five weeks later this one is gone, and the app has not been told.
    await page.evaluate(() => window.otsDemo.skipTime(24 * 36));
    await v.menu('Wallet').click();
    await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
    check(v.here() === '/login?next=%2Fwallet', `the login screen should remember where the visitor was going, the address is "${v.here()}"`);
    await page.getByRole('button', { name: 'Log in as Demo' }).click();
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    check(v.here() === '/wallet', `after logging in the visitor should be back on the wallet, the address is "${v.here()}"`);
  });

  await step('looking at the tab again notices that somebody logged out elsewhere', page, async () => {
    await page.evaluate(() => window.otsDemo.skipTime(24 * 36));
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  });

  // Five weeks on, every session has run out (see above).
  const fiveWeeksPass = () => page.evaluate(() => window.otsDemo.skipTime(24 * 36));

  await step('host form: what was typed is back after the session ended and the visitor logged in again, until it is sent or thrown away', page, async () => {
    await page.getByRole('button', { name: 'Log in as Demo' }).click();
    await page.locator('.topbar__me').waitFor();
    await hostFormKeepsWhatWasTyped(page, v, stamp, fiveWeeksPass, false);
  });

  await step('profile: what was typed is back after the session ended and the visitor logged in again, until it is saved or discarded', page, async () => {
    await profileKeepsWhatWasTyped(page, v, fiveWeeksPass);
  });

  await step('demo guide: "Open her door list" says so when the host has nothing coming up', page, async () => {
    await shortcut(/Open her door list/);
    check(/\/door$/.test(v.here()), `"Open her door list" should lead to a door list, the address is "${v.here()}"`);
    // She calls everything off.
    for (;;) {
      await v.go('/hosting');
      await page.locator('.hostrow').first().waitFor();
      const upcoming = page.locator('.hostrow:not(.is-past) .hostrow__title');
      if ((await upcoming.count()) === 0) break;
      await upcoming.first().click();
      await page.getByRole('button', { name: 'Cancel this activity' }).click();
      const sure = page.getByRole('dialog', { name: 'Cancel this activity?' });
      await sure.getByRole('button', { name: 'Cancel activity' }).click();
      await sure.waitFor({ state: 'detached' });
    }
    await v.go('/');
    await shortcut(/Open her door list/);
    await toastSaying(page, 'has nothing coming up right now').waitFor();
    await page.getByRole('heading', { name: 'Hosting' }).waitFor();
  });

  await step('demo guide: a long activity name wraps inside the shortcut that names it', page, async () => {
    // The first shortcut names whatever the visitor can join next, so sooner or later it names something long.
    const title = 'Board games, craft beer and far too many snacks, all evening long';
    await v.become('Maya');
    await v.host({ title });
    await v.become('Demo');
    let named = false;
    for (let tries = 0; tries < 12 && !named; tries++) {
      await page.getByRole('button', { name: 'Demo guide' }).click();
      await firstShortcut.filter({ hasText: '“' }).waitFor();
      const label = (await firstShortcut.innerText()).trim();
      named = label.includes(title);
      await firstShortcut.scrollIntoViewIfNeeded();
      const wider = await guide.locator('.modal__body').evaluate((el) => el.scrollWidth - el.clientWidth);
      check(wider <= 1, `the shortcut "${label}" makes the guide ${wider} px wider than its dialog`);
      await insideScreen(page, firstShortcut, `the shortcut "${label}"`);
      if (named) break;
      // Something else comes first. The visitor goes there, and the guide moves on to the next one.
      await shortcut(firstShortcut);
      await stillToJoin();
      await buyTicket();
    }
    check(named, 'the guide never named the activity with the long name, so nothing was checked');
    await page.keyboard.press('Escape');
    await guide.waitFor({ state: 'detached' });
  });

  await pageSteps(page, v, size, stamp);

  await context.close();
}

// ---- Waiting: the sign that something loads, and a connection that is slow or gone --------------------------

/** What the demo is made to pretend about its connection: 'good', 'slow' (every answer takes two and a half seconds) or 'none'. */
const pretend = (page, connection) => page.evaluate((to) => window.otsDemo.setConnection(to), connection);
/** The notice about the connection that floats over the page, where the app's messages come up. */
const connectionNotice = (page) => page.locator('.toasts .connection');
/** The wait that stands in for a page that is still loading. */
const pageWait = (page) => page.locator('.page-loading.waiting');

/**
 * Count from now on how far things on the page are moved about by something else arriving: the browser's own
 * measure of it, where 0 means nothing moved. Answers with how to read the sum so far; its `what` names what moved.
 */
async function watchShifts(page) {
  await page.evaluate(() => {
    const box = (rect) => `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
    const count = (entries) => {
      for (const entry of entries) {
        // The pile of the app's messages is a box with nothing of its own to see, held by its foot: it grows
        // upwards when a message comes, and the browser counts that as the box having moved. What is in it
        // (a message, the notice) counts like everything else on the page.
        if (entry.sources.length > 0 && entry.sources.every(({ node }) => node?.nodeType === 1 && node.classList.contains('toasts'))) continue;
        window.__shifted += entry.value;
        for (const { node, previousRect, currentRect } of entry.sources) {
          const el = node?.nodeType === 1 ? node : node?.parentElement;
          window.__shiftedWhat.push(`${el ? `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}` : 'something gone since'} from ${box(previousRect)} to ${box(currentRect)}`);
        }
      }
    };
    window.__shifted = 0;
    window.__shiftedWhat = [];
    window.__shiftWatch?.disconnect();
    window.__shiftWatch = new PerformanceObserver((list) => count(list.getEntries()));
    window.__shiftWatch.observe({ type: 'layout-shift' });
    window.__shiftCount = () => count(window.__shiftWatch.takeRecords());
  });
  // Two frames on, so that what the last change moved has been measured.
  const settled = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(window.__shiftCount())))));
  const read = async () => {
    await settled();
    return page.evaluate(() => window.__shifted);
  };
  read.what = () => page.evaluate(() => window.__shiftedWhat.join('; ') || 'nothing');
  return read;
}

/**
 * The mark of the logo on the page, and every loading dial on it. A mark is told by how it is drawn: the shapes
 * that lie straight in a drawing before anything that has a class of its own (the letters of the logo, nothing
 * of a dial), each with its outline and what it is painted with. The names of the paints differ from one drawing
 * to the next, so only their kind is kept.
 *
 * Of each dial: whether its mark is drawn as the logo draws its own, shape for shape and paint for paint, what
 * else is drawn in it, the names of what it defines (its paints and the shape its shade is cut to), the names it
 * asks for, and whether each name it defines is the only one of that name on the page.
 */
const marksOnPage = (page) =>
  page.evaluate((markOfTheLogo) => {
    const markOf = (svg) => {
      const shapes = [];
      for (const shape of svg.querySelectorAll(':scope > path')) {
        if (shape.getAttribute('class')) break;
        shapes.push([shape.getAttribute('d'), shape.style.fill.replace(/#ots-[A-Za-z0-9]+-/, '#'), shape.getAttribute('fill'), shape.getAttribute('stroke'), shape.getAttribute('stroke-opacity'), shape.getAttribute('stroke-width')].join(' | '));
      }
      return shapes;
    };
    // The first screen of all has no logo on it to compare with: there the mark is the one the top bar drew earlier.
    const logo = document.querySelector('svg.logo');
    const mark = logo ? markOf(logo) : markOfTheLogo;
    const dials = [...document.querySelectorAll('.dial')].map((dial) => {
      const svg = dial.querySelector('svg');
      const defined = [...svg.querySelectorAll('[id]')].map((el) => el.id);
      const asked = [...svg.querySelectorAll('*')].flatMap((el) => [el.getAttribute('mask'), el.getAttribute('clip-path'), el.style.fill, el.style.stroke].map((value) => /url\(["']?#([^"')]+)/.exec(value ?? '')?.[1]).filter(Boolean));
      const status = dial.closest('[role=status]');
      const mine = markOf(svg);
      return {
        where: dial.closest('button, .waiting, .connection')?.className ?? dial.parentElement.className,
        isTheMark: Boolean(mark) && mark.length >= 3 && mine.length === mark.length && mine.every((shape, i) => shape === mark[i]),
        // Whatever else is drawn in it is a definition or the shade: nothing is added to the mark.
        added: [...svg.children].filter((el) => !['defs', 'path'].includes(el.tagName) && !el.querySelector('.dial__shade')).map((el) => el.tagName),
        shades: svg.querySelectorAll('.dial__shade').length,
        defined,
        asksForItsOwn: asked.length > 0 && asked.every((name) => defined.includes(name)),
        sharedNames: defined.filter((name) => document.querySelectorAll(`[id="${name}"]`).length !== 1),
        // A button has a height of its own and does not grow for its dial: a dial too large for it would hang out of it.
        outOfItsButton: (() => {
          const button = dial.closest('button');
          if (!button) return null;
          const mine = dial.getBoundingClientRect();
          const its = button.getBoundingClientRect();
          return mine.left < its.left - 0.5 || mine.right > its.right + 0.5 || mine.top < its.top - 0.5 || mine.bottom > its.bottom + 0.5 ? `${Math.round(mine.width)} x ${Math.round(mine.height)} px in a button of ${Math.round(its.width)} x ${Math.round(its.height)} px` : null;
        })(),
        hidden: dial.getAttribute('aria-hidden') === 'true',
        // What a screen reader is given in its place: the words of the status it stands in.
        said: status ? (status.getAttribute('aria-label') ?? status.textContent.trim()) : null,
      };
    });
    return { mark, dials };
  }, markOfTheLogo);
// How the logo of the top bar draws its mark, as the first window of these checks found it.
let markOfTheLogo = null;

/** Hold every dial on the page against what a loading sign has to be. `places` names what should be showing one. */
async function theseAreDials(page, places) {
  const { dials } = await marksOnPage(page);
  const otherSigns = await page.locator('svg[class*="lucide-loader"]').count();
  check(otherSigns === 0, `${places}: ${otherSigns} loading sign(s) on the page are the old turning circle, not the dial`);
  check(dials.length > 0, `${places}: no loading dial is on the page`);
  for (const dial of dials) {
    check(dial.isTheMark, `${places}: the loading sign in "${dial.where}" is not the mark of the logo, shape for shape and paint for paint`);
    check(dial.added.length === 0 && dial.shades === 1, `${places}: the dial in "${dial.where}" should be the mark under one shade and nothing else; it has ${dial.shades} shade(s) and also: ${dial.added.join(', ') || 'nothing'}`);
    check(dial.asksForItsOwn, `${places}: the dial in "${dial.where}" asks for paints it does not define itself`);
    check(dial.sharedNames.length === 0, `${places}: the dial in "${dial.where}" shares the names ${dial.sharedNames.join(', ')} with something else on the page`);
    check(!dial.outOfItsButton, `${places}: the dial in "${dial.where}" hangs out of its button: ${dial.outOfItsButton}`);
    check(dial.hidden && dial.said, `${places}: the dial in "${dial.where}" should be hidden from screen readers and stand in a status that says what is happening; hidden: ${dial.hidden}, said: "${dial.said}"`);
  }
  return dials;
}

/**
 * How far the dial is lit just now (where the shade over the rest of it ends), what is animated in the dial, and
 * how long the shortest of those animations takes for one run, in milliseconds.
 */
const dialMotion = (dial) =>
  dial.evaluate((el) => {
    const animations = el.getAnimations({ subtree: true });
    return {
      lit: getComputedStyle(el.querySelector('.dial__shade')).strokeDashoffset,
      animated: [...new Set(animations.flatMap((animation) => animation.effect.getKeyframes().flatMap((frame) => Object.keys(frame).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)))))],
      quickest: Math.min(...animations.map((animation) => Number(animation.effect.getComputedTiming().duration))),
    };
  });

async function waitingVisit(browser, size) {
  console.log(`Waiting, static demo at ${baseUrl}, ${size.name} ${size.viewport.width}x${size.viewport.height}`);
  const { context, page } = await openWindow(browser, size, `${size.name}, waiting`);
  const v = visitor(page, size, baseUrl, true);
  const bio = page.getByLabel(/^Bio/);
  // Not by its name: while it is at work the button is called "Loading Save".
  const save = page.locator('button.btn--primary').filter({ hasText: /^\s*Save\s*$/ });
  /** Put the bio back as it was found, if it is not. */
  async function bioAsBefore(before) {
    await pretend(page, 'good');
    await noToasts(page);
    await bio.fill(before);
    if (await save.isDisabled()) return;
    await save.click();
    await toastSaying(page, 'Profile saved.').waitFor();
    await noToasts(page);
  }

  /** A screen that asks the server nothing by itself, loaded and at rest: what is slow after this is what the check does. */
  async function quietProfile() {
    await pretend(page, 'good');
    await v.go('/tickets');
    await page.getByRole('heading', { level: 1, name: 'My tickets' }).waitFor();
    await v.go('/profile');
    await bio.waitFor();
    await noToasts(page);
    await connectionNotice(page).waitFor({ state: 'detached' });
  }

  await step('the demo opens for the checks of waiting', page, async () => {
    await page.goto(`${baseUrl}?nointro`);
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.locator('.topbar__me').waitFor();
    check(await page.evaluate(() => typeof window.otsDemo?.setConnection === 'function' && window.otsDemo.connection() === 'good'), 'the demo cannot pretend that its connection is slow or gone');
    markOfTheLogo = (await marksOnPage(page)).mark;
    check(markOfTheLogo?.length >= 3, `the logo of the top bar has no mark to hold the loading sign against: ${markOfTheLogo?.length ?? 0} shape(s)`);
  });

  await step('waiting: every sign that something loads is the dial of the logo, with paints of its own, said in words to a screen reader', page, async () => {
    try {
      // A page that loads.
      await quietProfile();
      await pretend(page, 'slow');
      await v.go('/wallet');
      await pageWait(page).locator('.dial').waitFor();
      await theseAreDials(page, 'a page that loads');
      // It moves: the light does not stand where it stood. And one thing only is moved, the end of the shade's dash.
      const seen = new Set();
      const moved = new Set();
      for (let i = 0; i < 6; i++) {
        const motion = await dialMotion(pageWait(page).locator('.dial'));
        seen.add(motion.lit);
        for (const property of motion.animated) moved.add(property);
        await page.waitForTimeout(120);
      }
      check(seen.size > 1, `the dial of a page that loads should be at work, its light stood at ${[...seen].join(', ')} all the time`);
      check([...moved].join() === 'strokeDashoffset', `the dial at work should move one thing, where the dash of its shade ends; animated: ${[...moved].join(', ') || 'nothing'}`);
      await page.getByRole('heading', { level: 1, name: 'Wallet' }).waitFor();

      // A button at work, and the notice that comes up beside it: two dials at once.
      await quietProfile();
      const before = await bio.inputValue();
      await bio.fill(`${before} `.trimStart() + 'x');
      await pretend(page, 'slow');
      await save.click();
      await save.locator('.spinner[role=status] .dial').waitFor();
      await connectionNotice(page).locator('.dial').waitFor();
      const two = await theseAreDials(page, 'a button at work');
      check(two.length === 2, `a button at work under the notice should make two dials, there are ${two.length}`);
      await toastSaying(page, 'Profile saved.').waitFor();
      await bioAsBefore(before);

      // A picture on its way up, and a payment under way.
      await v.go('/host');
      const picture = await page.screenshot();
      await pretend(page, 'slow');
      await page.locator('.photogrid input[type=file]').setInputFiles({ name: 'venue.png', mimeType: 'image/png', buffer: picture });
      await page.locator('.photogrid .spinner[aria-label="Uploading"] .dial').waitFor();
      await theseAreDials(page, 'a picture on its way up');
      await page.locator('.photogrid__item img, .photogrid img').first().waitFor();
      await pretend(page, 'good');
      await v.openSample();
      await page.getByRole('button', { name: /^Join · / }).click();
      const sheet = page.getByRole('dialog', { name: 'Get your spot' });
      await sheet.waitFor();
      await pretend(page, 'slow');
      await sheet.getByRole('button', { name: /^Pay / }).click();
      await sheet.locator('.spinner[aria-label="Processing"] .dial').waitFor();
      await theseAreDials(page, 'a payment under way');
      await page.locator('.ticketcode').waitFor();
    } finally {
      await pretend(page, 'good');
    }
  });

  await step('waiting: on a slow connection a page that loads says so after a second, under its dial, and nothing is moved by it', page, async () => {
    try {
      await quietProfile();
      await pretend(page, 'slow');
      const shifted = await watchShifts(page);
      // Watched from inside the page, frame by frame: when the dial is there, when the words are, and whether the dial was moved by them.
      const seen = await page.evaluate(
        () =>
          new Promise((done) => {
            const started = performance.now();
            const top = (el) => Math.round(el.getBoundingClientRect().top * 10) / 10;
            const found = { dialAfter: null, dialAt: null, wordsAfter: null, dialAtWords: null, calmBefore: null, floated: false };
            window.location.hash = '/tickets';
            const look = () => {
              const now = performance.now() - started;
              const wait = document.querySelector('.page-loading.waiting');
              const dial = wait?.querySelector('.dial');
              const words = wait?.querySelector('.waiting__words');
              if (document.querySelector('.toasts .connection')) found.floated = true;
              if (dial && found.dialAfter === null) Object.assign(found, { dialAfter: now, dialAt: top(dial), calmBefore: words?.textContent ?? null });
              if (words && /connection is slow/.test(words.textContent)) return done({ ...found, wordsAfter: now, dialAtWords: top(dial), words: words.textContent, wordsLineHeight: words.getBoundingClientRect().height });
              if (now > 6000) return done(found);
              requestAnimationFrame(look);
            };
            look();
          }),
      );
      check(seen.dialAfter !== null && seen.dialAfter < 600, `the dial should be there as soon as the page is asked for, it came after ${seen.dialAfter === null ? 'never' : `${Math.round(seen.dialAfter)} ms`}`);
      check(seen.calmBefore === 'Loading…', `before the second is over the wait should say no more than "Loading…" to a screen reader, it said "${seen.calmBefore}"`);
      check(seen.wordsAfter !== null, 'a page that took two and a half seconds never said that the connection is slow');
      // Not before the second is over; and well before the answer, which takes two and a half, even on a machine that is busy with other things.
      check(seen.wordsAfter >= 950 && seen.wordsAfter <= 2000, `"slow" should be said about a second into the wait, it was said after ${Math.round(seen.wordsAfter)} ms`);
      check(seen.words === 'Still loading. The connection is slow.', `the wait said "${seen.words}"`);
      check(seen.dialAt === seen.dialAtWords, `the words moved the dial: it stood ${seen.dialAt} px from the top and then ${seen.dialAtWords} px`);
      check(!seen.floated, 'the page said that the connection is slow under its own dial, and the notice over the page said it a second time');
      const whileWaiting = await shifted();
      check(whileWaiting === 0, `the notice of a slow connection moved what was on the page: the browser measured a shift of ${whileWaiting} (${await shifted.what()})`);
      // The answer comes, and the wait and its words go with it.
      await page.getByRole('heading', { level: 1, name: 'My tickets' }).waitFor();
      check((await pageWait(page).count()) === 0 && (await connectionNotice(page).count()) === 0, 'the answer came and the page still says it is waiting');
      const inAll = await shifted();
      check(inAll < 0.01, `the page arriving moved what was on screen: the browser measured a shift of ${inAll} (${await shifted.what()})`);
      console.log(`        measured: dial after ${Math.round(seen.dialAfter)} ms, "slow" after ${Math.round(seen.wordsAfter)} ms, layout shift ${whileWaiting} while waiting and ${inAll} in all`);
      // The measure can tell: something put in above the page is a shift, and it is counted.
      await page.evaluate(() => {
        const block = document.createElement('div');
        block.style.height = '120px';
        block.id = 'shift-probe';
        document.querySelector('.main, main').prepend(block);
      });
      const probed = await shifted();
      await page.evaluate(() => document.getElementById('shift-probe').remove());
      check(probed > 0.01, `the measure of what moves is blind: 120 px put in above the page counted as a shift of ${probed}`);
    } finally {
      await pretend(page, 'good');
    }
  });

  await step('waiting: a button that is slow to answer shows the dial at once and the notice after a second, and nothing is moved by either', page, async () => {
    await quietProfile();
    const before = await bio.inputValue();
    try {
      await bio.fill('Typed on a slow connection');
      const place = async () => JSON.stringify(await Promise.all([bio, save, page.getByLabel('Name shown to others')].map((part) => part.boundingBox())));
      const placeBefore = await place();
      await pretend(page, 'slow');
      const shifted = await watchShifts(page);
      await page.evaluate(() => {
        window.__pressed = null;
        document.addEventListener('click', () => (window.__pressed = performance.now()), { capture: true, once: true });
      });
      await save.click();
      const seen = await page.evaluate(
        () =>
          new Promise((done) => {
            const found = { dialAfter: null, noticeAfter: null, words: null, live: false, withDial: false };
            const look = () => {
              const now = performance.now() - window.__pressed;
              const button = [...document.querySelectorAll('button.btn--primary')].find((b) => b.textContent.trim() === 'Save');
              if (found.dialAfter === null && button?.querySelector('.spinner[role=status] .dial')) found.dialAfter = now;
              const notice = document.querySelector('.toasts .connection');
              if (notice) return done({ ...found, noticeAfter: now, words: notice.textContent, live: Boolean(notice.closest('[aria-live]')), withDial: Boolean(notice.querySelector('.dial')), busy: button?.disabled });
              if (now > 6000) return done(found);
              requestAnimationFrame(look);
            };
            look();
          }),
      );
      check(seen.dialAfter !== null && seen.dialAfter < 600, `the button should show the dial as soon as it is pressed, it came after ${seen.dialAfter === null ? 'never' : `${Math.round(seen.dialAfter)} ms`}`);
      check(seen.noticeAfter !== null, 'an answer that took two and a half seconds was never said to be slow');
      check(seen.noticeAfter >= 950 && seen.noticeAfter <= 2000, `"slow" should be said about a second after the press, it was said after ${Math.round(seen.noticeAfter)} ms`);
      check(seen.words === 'Still sending. The connection is slow.', `the notice said "${seen.words}"`);
      check(seen.live && seen.withDial, `the notice should carry the dial and be read out when it comes; with the dial: ${seen.withDial}, read out: ${seen.live}`);
      check(seen.busy, 'the button can be pressed a second time while the first press is still on its way');
      check((await place()) === placeBefore, 'the fields or the button moved when the notice came');
      await insideScreen(page, connectionNotice(page), 'the notice of a slow connection');
      await fitsScreen(page, 'the profile with the notice of a slow connection');
      check((await bio.inputValue()) === 'Typed on a slow connection', `what was typed changed while it was sent: "${await bio.inputValue()}"`);
      await toastSaying(page, 'Profile saved.').waitFor();
      await connectionNotice(page).waitFor({ state: 'detached' });
      const inAll = await shifted();
      check(inAll === 0, `the notice coming and going moved what was on the page: the browser measured a shift of ${inAll} (${await shifted.what()})`);
      check((await place()) === placeBefore, 'the fields or the button moved when the notice went');
      console.log(`        measured: dial after ${Math.round(seen.dialAfter)} ms, notice after ${Math.round(seen.noticeAfter)} ms, layout shift ${inAll}`);
    } finally {
      await bioAsBefore(before);
    }
  });

  await step('waiting: with no connection the app says so, what was typed stays, what was sent is said not to have gone through, and it does once the connection is back', page, async () => {
    await quietProfile();
    const before = await bio.inputValue();
    const notice = connectionNotice(page);
    try {
      await bio.fill('Typed with no connection');
      const shifted = await watchShifts(page);
      await pretend(page, 'none');
      await notice.waitFor();
      check((await notice.locator('span').last().textContent()) === 'No connection. OTS will try again by itself.', `the notice said "${await notice.textContent()}"`);
      check(await notice.evaluate((el) => Boolean(el.closest('[aria-live]')) && Boolean(el.querySelector('.dial'))), 'the notice of no connection should carry the dial and be read out when it comes');
      await insideScreen(page, notice, 'the notice of no connection');
      await fitsScreen(page, 'the profile with the notice of no connection');
      // Something is sent all the same. It fails, says in plain words that it did not go through, and loses nothing.
      await save.click();
      await toastSaying(page, 'No connection, so that did not go through. Try again when the connection is back.').waitFor();
      check((await bio.inputValue()) === 'Typed with no connection', `what was typed is gone after the save failed: the field holds "${await bio.inputValue()}"`);
      check(await save.isEnabled(), 'after a save that did not go through the button cannot be pressed again');
      // "Try again" with still no connection: asked at once, and the notice stays.
      await notice.getByRole('button', { name: 'Try again' }).click();
      await page.waitForTimeout(400);
      check((await notice.count()) === 1 && (await bio.inputValue()) === 'Typed with no connection', '"Try again" without a connection took the notice or the typed text away');
      check((await shifted()) === 0, `the notice of no connection moved what was on the page: the browser measured a shift of ${await shifted()} (${await shifted.what()})`);
      // The connection comes back. Nobody presses anything: the app finds out, says so, and what was typed can be sent.
      await pretend(page, 'good');
      await toastSaying(page, 'Connected again.').waitFor();
      await notice.waitFor({ state: 'detached' });
      check((await bio.inputValue()) === 'Typed with no connection', `what was typed is gone after the connection came back: the field holds "${await bio.inputValue()}"`);
      await save.click();
      await toastSaying(page, 'Profile saved.').waitFor();
      check((await page.evaluate(() => window.otsDemo.ask('/me'))).user.bio === 'Typed with no connection', 'what was typed did not arrive once the connection was back');
    } finally {
      await bioAsBefore(before);
    }
  });

  await step('waiting: a page asked for with no connection waits under the dial, offers "Try again", and loads by itself when the connection is back', page, async () => {
    try {
      await quietProfile();
      await pretend(page, 'none');
      await v.go('/wallet');
      const wait = pageWait(page);
      await wait.locator('.dial').waitFor();
      await wait.getByText('No connection. OTS will try again by itself.').waitFor();
      const again = wait.getByRole('button', { name: 'Try again' });
      await again.waitFor();
      // Said once, where the wait is; and a page that cannot load is not a page that failed.
      check((await connectionNotice(page).count()) === 0, 'the page said that there is no connection under its own dial, and the notice over the page said it a second time');
      const gaveUp = await page.locator('.empty').allTextContents();
      check(gaveUp.length === 0, `a page asked for with no connection gave up: "${gaveUp.join(' ')}"`);
      await theseAreDials(page, 'a page that waits for the connection');
      await insideScreen(page, wait.locator('.waiting__words'), 'the words of the wait');
      await fitsScreen(page, 'the page that waits for the connection');
      const dialAt = JSON.stringify(await wait.locator('.dial').boundingBox());
      await again.click();
      await page.waitForTimeout(400);
      check((await wait.count()) === 1, '"Try again" without a connection took the wait away');
      check(JSON.stringify(await wait.locator('.dial').boundingBox()) === dialAt, '"Try again" moved the dial');
      // Nobody presses anything now.
      await pretend(page, 'good');
      await page.getByRole('heading', { level: 1, name: 'Wallet' }).waitFor();
      check((await wait.count()) === 0, 'the page loaded and still says it is waiting');
      await toastSaying(page, 'Connected again.').waitFor();
    } finally {
      await pretend(page, 'good');
    }
  });

  await step('waiting: a lobby says "slow" for what the visitor asks of it, and never for the looks it takes by itself every few seconds', page, async () => {
    const notice = connectionNotice(page);
    try {
      await quietProfile();
      await page.getByRole('button', { name: 'Demo guide' }).click();
      await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Start a group/ }).click();
      await page.locator('.members li').nth(2).waitFor();
      await noToasts(page);
      await pretend(page, 'slow');
      // The lobby asks for its group every two and a half seconds, and now every answer takes as long. Seven seconds are three of them.
      const shown = await page.evaluate(
        () =>
          new Promise((done) => {
            const started = performance.now();
            let frames = 0;
            let words = null;
            const look = () => {
              const on = document.querySelector('.toasts .connection');
              if (on) {
                frames++;
                words = on.textContent;
              }
              if (performance.now() - started > 7000) return done({ frames, words });
              requestAnimationFrame(look);
            };
            look();
          }),
      );
      check(shown.frames === 0, `nobody asked the lobby for anything, and for ${shown.frames} frames of seven seconds it said "${shown.words}"`);
      // Something the visitor does ask for is still said to be slow, with the dial on what was pressed.
      const dissolve = page.getByRole('button', { name: /Dissolve the group/ });
      const sizeBefore = JSON.stringify(await dissolve.evaluate((el) => [el.offsetWidth, el.offsetHeight]));
      await dissolve.click();
      await dissolve.locator('.spinner[role=status] .dial').waitFor();
      check(JSON.stringify(await dissolve.evaluate((el) => [el.offsetWidth, el.offsetHeight])) === sizeBefore, 'the button grew or shrank when its dial came');
      await notice.waitFor();
      check((await notice.locator('span').last().textContent()) === 'Still sending. The connection is slow.', `while the group was being dissolved the notice said "${await notice.textContent()}"`);
      await page.locator('.joinbox').waitFor();
      await notice.waitFor({ state: 'detached' });
    } finally {
      await pretend(page, 'good');
    }
  });

  await step('waiting: the map says "slow" for what the visitor asks of it, and never for the look it takes by itself now and then', page, async () => {
    // While it is open the map asks again every 45 seconds, to keep spots and hours fresh. In a window of its own
    // that look comes every two seconds, and each one is counted.
    const own = await openWindow(browser, size, `${size.name}, the map's own looks`);
    const notice = connectionNotice(own.page);
    try {
      await own.page.addInitScript(() => {
        const every = window.setInterval.bind(window);
        window.otsOwnLooks = 0;
        window.setInterval = (run, ms, ...rest) =>
          ms === 45_000
            ? every(() => {
                window.otsOwnLooks += 1;
                run(...rest);
              }, 2000)
            : every(run, ms, ...rest);
      });
      await own.page.goto(`${baseUrl}?nointro`);
      await pins(own.page).first().waitFor({ state: 'attached', timeout: 30_000 });
      await own.page.locator('.topbar__me').waitFor();
      await noToasts(own.page);
      await pretend(own.page, 'slow');
      // Every answer now takes two and a half seconds. Nine seconds are four looks of the map's own.
      const shown = await own.page.evaluate(
        () =>
          new Promise((done) => {
            const started = performance.now();
            const before = window.otsOwnLooks;
            let frames = 0;
            let words = null;
            const look = () => {
              const on = document.querySelector('.toasts .connection');
              if (on) {
                frames++;
                words = on.textContent;
              }
              if (performance.now() - started > 9000) return done({ frames, words, looks: window.otsOwnLooks - before });
              requestAnimationFrame(look);
            };
            look();
          }),
      );
      check(shown.looks >= 3, `in nine seconds the map looked ${shown.looks} times by itself, so this check has shown nothing`);
      check(shown.frames === 0, `nobody asked the map for anything, and for ${shown.frames} frames of nine seconds it said "${shown.words}"`);
      // A search is something the visitor asks for, and waits for.
      await own.page.getByPlaceholder('Search activities').fill('tennis');
      await notice.waitFor();
      check((await notice.locator('span').last().textContent()) === 'Still loading. The connection is slow.', `while the map was searching the notice said "${await notice.textContent()}"`);
      await pretend(own.page, 'good');
      await notice.waitFor({ state: 'detached' });
    } finally {
      await own.context.close();
    }
  });

  await step('waiting: a check-in at the door that did not get through says so, offers "Try again", and is sent by itself when the connection is back', page, async () => {
    const card = page.locator('.checkinresult');
    const again = card.getByRole('button', { name: /Try again$/ });
    try {
      await quietProfile();
      await pretend(page, 'none');
      // No such ticket: what matters here is whether the question reaches the server at all.
      await v.go('/checkin/NOSUCHTICKET');
      await card.getByRole('heading', { level: 1, name: 'Not checked in yet' }).waitFor();
      const said = await card.locator('p.muted').textContent();
      check(said === 'No connection, so that did not go through. Try again when the connection is back.', `a check-in without a connection said "${said}"`);
      await again.waitFor();
      check((await card.getByText('Only the host can check a ticket in').count()) === 0, 'a check-in that never reached the server blames the ticket');
      await insideScreen(page, again, '"Try again" of the check-in');
      await fitsScreen(page, 'the check-in that did not get through');
      // Pressed with still no connection: it is tried, the screen stays as it is, and the button can be pressed again.
      const placed = JSON.stringify(await again.boundingBox());
      await again.click();
      await page.waitForTimeout(400);
      check((await card.getByRole('heading', { level: 1, name: 'Not checked in yet' }).count()) === 1 && (await again.isEnabled()), '"Try again" without a connection took the screen away, or left its button dead');
      check(JSON.stringify(await again.boundingBox()) === placed, '"Try again" moved when it was pressed');
      // The connection is back and nobody presses anything. The server is asked, and answers what it knows: there is no such ticket.
      await pretend(page, 'good');
      await card.getByRole('heading', { level: 1, name: 'Not checked in', exact: true }).waitFor();
      const answer = await card.locator('p.muted').textContent();
      check(!/connection/i.test(answer) && answer.length > 0, `with the connection back the check-in still says "${answer}"`);
      check((await again.count()) === 0, 'the server answered that there is no such ticket, and the page still offers to try again');
    } finally {
      await pretend(page, 'good');
    }
  });

  await step('waiting: the demo guide has a switch for a slow connection and one for none, marked as a simulation, one of them at a time', page, async () => {
    const guide = page.getByRole('dialog', { name: 'Demo guide' });
    const pretended = () => page.evaluate(() => window.otsDemo.connection());
    try {
      await quietProfile();
      await page.getByRole('button', { name: 'Demo guide' }).click();
      await guide.getByRole('heading', { name: 'A bad connection, simulated' }).waitFor();
      const part = guide.locator('.guide__section', { hasText: 'A bad connection, simulated' });
      check(/pretend/.test(await part.locator('.fineprint').textContent()), 'the two switches are not said to be a pretence');
      const slow = guide.getByRole('switch', { name: /^Slow connection/ });
      const none = guide.getByRole('switch', { name: /^No connection/ });
      check(!(await slow.isChecked()) && !(await none.isChecked()), 'a switch is on before anybody touched it');
      await slow.check();
      check((await pretended()) === 'slow', `"Slow connection" switched on gives the demo a connection that is "${await pretended()}"`);
      await none.check();
      check((await pretended()) === 'none' && !(await slow.isChecked()), `"No connection" switched on gives a connection that is "${await pretended()}", and "Slow connection" is ${(await slow.isChecked()) ? 'still on' : 'off'}`);
      // By the keyboard: the switch is reached and turned with the space bar.
      await none.focus();
      await page.keyboard.press('Space');
      check((await pretended()) === 'good' && !(await none.isChecked()), `the space bar on "No connection" leaves a connection that is "${await pretended()}"`);
      for (const one of await part.locator('.simulate').all()) await insideScreen(page, one, 'a switch of the simulated connection');
      const wider = await guide.locator('.modal__body').evaluate((el) => el.scrollWidth - el.clientWidth);
      check(wider <= 1, `the switches make the guide ${wider} px wider than its dialog`);
      // The switch is the demo's, not the dialog's: closed and opened again, the guide shows it as it was left.
      await slow.check();
      await page.keyboard.press('Escape');
      await guide.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Demo guide' }).click();
      check(await slow.isChecked(), 'the guide forgot that "Slow connection" is on when it was closed');
      await slow.uncheck();
      check((await pretended()) === 'good', `"Slow connection" switched off leaves a connection that is "${await pretended()}"`);
    } finally {
      await pretend(page, 'good');
      await page.keyboard.press('Escape');
      await guide.waitFor({ state: 'detached' });
    }
  });

  await step('waiting: the demo started without a connection, or on a slow one, waits on its first screen and opens by itself', page, async () => {
    const other = await context.newPage();
    other.on('pageerror', (err) => problems.push(`${size.name}, waiting at the start: page error: ${err.message}`));
    other.on('console', (message) => message.type() === 'error' && problems.push(`${size.name}, waiting at the start: console error: ${message.text()}`));
    try {
      await other.goto(`${baseUrl}?nointro&connection=none`);
      const splash = other.locator('.splash.waiting');
      await splash.locator('.dial').waitFor({ timeout: 30_000 });
      await splash.getByText('No connection. OTS will try again by itself.').waitFor();
      await splash.getByRole('button', { name: 'Try again' }).waitFor();
      check(!/couldn.t start/.test(await other.locator('body').innerText()), 'started without a connection, the app says it could not start instead of waiting');
      await insideScreen(other, splash.locator('.waiting__words'), 'the words of the first screen');
      await theseAreDials(other, 'the first screen');
      await other.evaluate(() => window.otsDemo.setConnection('good'));
      await pins(other).first().waitFor({ state: 'attached', timeout: 30_000 });
      check((await other.locator('.splash').count()) === 0, 'the app opened and its first screen is still there');

      await other.goto(`${baseUrl}?nointro&connection=slow`);
      await splash.getByText('Still loading. The connection is slow.').waitFor({ timeout: 30_000 });
      await pins(other).first().waitFor({ state: 'attached', timeout: 60_000 });
    } finally {
      await other.close();
    }
  });

  await context.close();

  // With "reduce motion" asked for, in a window of its own.
  const calm = await openWindow(browser, size, `${size.name}, waiting with reduced motion`, { reducedMotion: 'reduce' });
  await step('waiting: with reduced motion the dial does not move, and the wait is said in words', calm.page, async () => {
    const still = calm.page;
    const w = visitor(still, size, baseUrl, true);
    await still.goto(`${baseUrl}?nointro`);
    await pins(still).first().waitFor({ state: 'attached', timeout: 30_000 });
    await w.go('/profile');
    await still.getByLabel(/^Bio/).waitFor();
    try {
      await pretend(still, 'slow');
      await w.go('/tickets');
      const wait = pageWait(still);
      const dial = wait.locator('.dial');
      await dial.waitFor();
      // The words that are for screen readers alone while the dial moves are on the screen now.
      const said = wait.locator('.waiting__words');
      const calmWords = await said.evaluate((el) => ({ text: el.textContent, width: el.firstElementChild?.getBoundingClientRect().width ?? el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
      check(calmWords.text === 'Loading…' && calmWords.width > 30 && calmWords.height > 10, `with reduced motion the wait should say "Loading…" for everybody to read, it shows "${calmWords.text}" in ${Math.round(calmWords.width)} x ${Math.round(calmWords.height)} px`);
      const seen = [];
      for (let i = 0; i < 10; i++) {
        seen.push(await dialMotion(dial));
        await still.waitForTimeout(140);
      }
      const places = [...new Set(seen.map((one) => one.lit))];
      check(places.length === 1 && places[0] === '0px', `with reduced motion the dial should stand whole and still under a shade that lies over all of it, the end of the shade stood at ${places.join(', ')}`);
      const animated = [...new Set(seen.flatMap((one) => one.animated))];
      check(animated.every((property) => property === 'opacity'), `with reduced motion nothing of the dial may move, and this is animated: ${animated.join(', ')}`);
      // What is left is slow: the shade comes and goes in a second and a half or more, not a flicker.
      const quickest = Math.min(...seen.map((one) => one.quickest));
      check(quickest >= 1500, `with reduced motion the dial may change its light slowly at most; one change takes ${quickest} ms`);
      await still.getByText('Still loading. The connection is slow.').waitFor();
      await still.getByRole('heading', { level: 1, name: 'My tickets' }).waitFor();
    } finally {
      await pretend(still, 'good');
    }
  });
  await calm.context.close();

  // The map's own tiles, in a window whose tile server does as it is told. A tile that fails is an error in the
  // browser's own log, and here it is meant to; anything else in that log still counts.
  const tiled = await openWindow(browser, size, `${size.name}, waiting for the map`, { realServer: true });
  let tiles = 'slow';
  await tiled.context.route(/\/\/tile\.openstreetmap\.org\//, async (route) => {
    if (tiles === 'gone') return route.abort().catch(() => {});
    if (tiles === 'slow') await new Promise((done) => setTimeout(done, 2500));
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: BLANK_TILE }).catch(() => {});
  });
  tiled.page.on('console', (message) => message.type() === 'error' && !/Failed to load resource/.test(message.text()) && problems.push(`${size.name}, waiting for the map: console error: ${message.text()}`));
  await step('waiting: map tiles that are slow or cannot be had are said on the map, with the dial, and "Try again" brings the street map back', tiled.page, async () => {
    const map = tiled.page;
    const note = map.locator('.explore__map .mapnote .connection');
    const credit = map.locator('.explore__map .leaflet-control-attribution');
    /** The note lies on the map, clear of everything else that lies on it. */
    const clearOfTheRest = async (when) => {
      await insideScreen(map, note, `the map's notice ${when}`);
      const overlaps = await map.evaluate(() => {
        const box = (el) => el.getBoundingClientRect();
        const mine = box(document.querySelector('.explore__map .mapnote .connection'));
        const inMap = box(document.querySelector('.explore__map'));
        const hit = [...document.querySelectorAll('.explore__map .citypick, .explore__map .mapbtn, .viewtoggle, .explore__map .leaflet-control-attribution, .explore__map .leaflet-control-zoom, .explore__panel > *, .tabbar')]
          .filter((el) => box(el).width > 0 && !(box(el).right <= mine.left || box(el).left >= mine.right || box(el).bottom <= mine.top || box(el).top >= mine.bottom))
          // On a phone the panel with the list lies over the whole map and lets it show through: only what it shows counts.
          .filter((el) => getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).pointerEvents !== 'none' && Number(getComputedStyle(el).opacity) > 0)
          .map((el) => el.className || el.tagName);
        const outside = mine.left < inMap.left || mine.right > inMap.right || mine.top < inMap.top || mine.bottom > inMap.bottom;
        return { hit, outside };
      });
      check(!overlaps.outside, `the map's notice ${when} reaches outside the map`);
      check(overlaps.hit.length === 0, `the map's notice ${when} lies over: ${overlaps.hit.join(', ')}`);
    };

    await map.goto(`${baseUrl}?nointro`);
    await pins(map).first().waitFor({ state: 'attached', timeout: 30_000 });
    await note.waitFor();
    check((await note.textContent()) === 'Still loading the map. The connection is slow.', `with slow tiles the map said "${await note.textContent()}"`);
    check(await note.evaluate((el) => Boolean(el.closest('[role=status]')) && Boolean(el.querySelector('.dial:not(.dial--resting)'))), 'the notice of slow tiles should carry the dial at work and be read out when it comes');
    await theseAreDials(map, 'a map that loads slowly');
    await clearOfTheRest('for slow tiles');
    // The tiles arrive, and the notice goes with them.
    await note.waitFor({ state: 'detached' });
    check(!/Offline map/.test(await credit.textContent()), `slow tiles were given up for the offline map: "${await credit.textContent()}"`);

    // The tile server cannot be reached: the offline map takes over, and says so.
    tiles = 'gone';
    await map.locator('.explore__map .leaflet-container').evaluate((el) => {
      const box = el.getBoundingClientRect();
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
    });
    await map.locator('.explore__map .mapnote', { hasText: 'Offline map.' }).waitFor();
    check((await note.locator('span').last().textContent()) === "Offline map. The street map can't be reached.", `with no tiles to be had the map said "${await note.textContent()}"`);
    check(/Offline map/.test(await credit.textContent()), `the offline map stands in and its credit line reads "${await credit.textContent()}"`);
    const again = note.getByRole('button', { name: 'Try again' });
    await again.waitFor();
    await clearOfTheRest('for the offline map');
    // Asked for with the tile server still out of reach, the street map is tried and the offline map stays.
    await again.click();
    await again.waitFor();
    check(/Offline map/.test(await credit.textContent()), 'a try that failed took the offline map away');
    // And with the tile server back, the same press brings the street map and takes the notice away.
    tiles = 'good';
    await again.click();
    await note.waitFor({ state: 'detached' });
    check(!/Offline map/.test(await credit.textContent()), `the street map is back and its credit line still reads "${await credit.textContent()}"`);
  });

  // The address search of the host form asks a service of its own as well. In the same window: a request that
  // fails is an error in the browser's own log here too, and is meant to.
  await step('waiting: an address search that cannot be reached, or is turned away, says so, and not that it found nothing', tiled.page, async () => {
    const form = tiled.page;
    let service = 'gone';
    const stoodIn = async (route) => {
      if (service === 'gone') return route.abort().catch(() => {});
      if (service === 'turned away') return route.fulfill({ status: 429, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'Too many requests' }).catch(() => {});
      return route.fallback();
    };
    await form.route(/\/\/nominatim\.openstreetmap\.org\/search/, stoodIn);
    try {
      // From a demo of its own, with tiles that come at once: this is about the address service alone.
      tiles = 'good';
      await form.goto(`${baseUrl}?nointro`);
      await pins(form).first().waitFor({ state: 'attached', timeout: 30_000 });
      await visitor(form, size, baseUrl, true).go('/host');
      const field = form.getByLabel('Search for an address or place');
      const said = form.locator('.places li');
      for (const how of ['gone', 'turned away']) {
        service = how;
        await field.fill('Nowhere Street');
        await field.press('Enter');
        await said.filter({ hasText: "Can't reach the address search right now. Try again, or drop the pin by hand." }).waitFor();
        check((await form.locator('.places', { hasText: 'No matches' }).count()) === 0, `with the address service ${how} the form says that nothing was found`);
        await insideScreen(form, said.first(), 'what the address search says');
        check((await field.inputValue()) === 'Nowhere Street', `what was searched for is gone from the field: "${await field.inputValue()}"`);
      }
      // The service answers again, and the same search is told what it really found: nothing.
      service = 'good';
      await field.press('Enter');
      await form.locator('.places', { hasText: 'No matches' }).waitFor();
      check((await said.filter({ hasText: "Can't reach" }).count()) === 0, 'the address service answered and the form still says that it cannot be reached');
    } finally {
      await form.unroute(/\/\/nominatim\.openstreetmap\.org\/search/, stoodIn);
    }
  });
  await tiled.context.close();
}

// ---- Times: the hour of the place, read on another clock ---------------------

// The clocks the visitor's browser is put on: one that never changes and is London's in winter, one in the middle of
// Europe that two of the demo cities keep, and one on the other side of the date from Asia.
const READERS = ['UTC', 'Europe/Zurich', 'America/Los_Angeles'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const LOCAL_TIME = 'local time';
/** Some browsers put a narrow space before "PM", and a line of a card is several pieces. What is compared are the words. */
const words = (text) => (text ?? '').replace(/[\u202f\u00a0\s]+/g, ' ').trim();

/*
 * What a screen ought to say about a time is worked out here by hand, from the moment and from how far a clock is
 * ahead of UTC, and not with the app's own code (src/lib/format.ts, shared/clock.ts): a check that used it would
 * agree with any mistake in it. Only the clock of a time zone is asked of somebody else: that of the reader's of the
 * machine the check runs on, and the clocks a country keeps of the browser the visitor has, which may know the
 * time zones of the world from another year than this machine does.
 */

/** How far the clock of a time zone is ahead of UTC at a moment, in minutes. */
function clockOfZone(timeZone, at) {
  const read = {};
  for (const part of new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at)) read[part.type] = Number(part.value);
  return Math.round((Date.UTC(read.year, read.month - 1, read.day, read.hour % 24, read.minute) - Math.floor(at / MINUTE_MS) * MINUTE_MS) / MINUTE_MS);
}

/** The moment the clock of a time zone shows a date and an hour, given as if they were UTC. */
function momentInZone(timeZone, wall) {
  const guess = wall - clockOfZone(timeZone, wall) * MINUTE_MS;
  return wall - clockOfZone(timeZone, guess) * MINUTE_MS;
}

/**
 * Runs in the page: the clocks kept in the country of each activity at its start, in minutes ahead of UTC. One for
 * most countries, six for the United States, none where the browser has no list of the country's time zones or
 * the activity is out at sea.
 */
function clocksOfCountriesInPage(list) {
  return list.map(({ country, startsAt }) => {
    let zones = [];
    try {
      const locale = new Intl.Locale(`und-${country}`);
      zones = (typeof locale.getTimeZones === 'function' ? locale.getTimeZones() : locale.timeZones) ?? [];
    } catch {
      /* no country, or none the browser knows */
    }
    const at = Date.parse(startsAt);
    const clocks = zones.map((timeZone) => {
      const read = {};
      for (const part of new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at)) read[part.type] = Number(part.value);
      return Math.round((Date.UTC(read.year, read.month - 1, read.day, read.hour % 24, read.minute) - Math.floor(at / 60_000) * 60_000) / 60_000);
    });
    return [...new Set(clocks)].sort((a, b) => a - b);
  });
}

/** What a clock that is `ahead` minutes ahead of UTC shows at a moment: the count of its day, "Tue, Dec 29" and "7:00 PM". */
function shownOn(ahead, at) {
  const wall = new Date(at + ahead * MINUTE_MS);
  const hour = wall.getUTCHours();
  return {
    day: Math.floor((at + ahead * MINUTE_MS) / DAY_MS),
    date: `${WEEKDAYS[wall.getUTCDay()]}, ${MONTHS[wall.getUTCMonth()]} ${wall.getUTCDate()}`,
    time: `${hour % 12 || 12}:${String(wall.getUTCMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`,
  };
}

/** "Today", "Tomorrow", "Yesterday" or the date: the day of a moment on a clock, for somebody who looks at that clock now. */
function dayCalled(aheadThen, at, aheadNow, now) {
  const then = shownOn(aheadThen, at);
  const days = then.day - shownOn(aheadNow, now).day;
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : then.date;
}

/**
 * What the screens ought to say about an activity to a reader whose browser is in a time zone. `clock` is the clock
 * of the place at the start where it is known (minutes ahead of UTC), and null where it is not. Where it shows
 * another hour than the reader's own clock does at the start, day and hour are those of the place and are marked;
 * otherwise they are the reader's own and nothing is added.
 */
function timesToRead({ startsAt, endsAt }, clock, zone, now) {
  const [start, end] = [Date.parse(startsAt), Date.parse(endsAt)];
  const own = clockOfZone(zone, start);
  const there = clock !== null && clock !== undefined && clock !== own;
  const mark = there ? ` ${LOCAL_TIME}` : '';
  const begins = shownOn(there ? clock : own, start);
  const ends = shownOn(there ? clock : clockOfZone(zone, end), end);
  const ownDay = dayCalled(own, start, clockOfZone(zone, now), now);
  const day = there ? dayCalled(clock, start, clock, now) : ownDay;
  return {
    there,
    day,
    /** The day the reader's own calendar would have called it. */
    ownDay,
    /** A card of a list, for a start that is more than three hours away. */
    card: `${day} ${begins.time}${mark}`,
    /** The activity page and a ticket. */
    when: `${day} · ${begins.time} – ${ends.time}${mark}`,
    /** Where a sentence names the start. */
    full: `${begins.date}, ${begins.time}${mark}`,
    /** Any other moment on the clock the start is written on, such as the end of free cancellation. */
    fullAt: (iso) => {
      const at = Date.parse(iso);
      const shown = shownOn(there ? clock : clockOfZone(zone, at), at);
      return `${shown.date}, ${shown.time}${mark}`;
    },
  };
}

/** The screens of the demo in a browser that keeps the clock of one time zone, at one size. Every window is a demo of its own, with a world of its own. */
async function timesVisit(browser, size, zone) {
  if (ONLY && !ONLY.startsWith('times') && !'times'.startsWith(ONLY)) return;
  console.log(`Static demo at ${baseUrl}, ${size.name} ${size.viewport.width}x${size.viewport.height}, on the clock of ${zone}`);
  const { context, page } = await openWindow(browser, size, `${size.name} in ${zone}`, { timezoneId: zone, locale: 'en-US' });
  const v = visitor(page, size, baseUrl, true);
  const picker = page.locator('.citypick select');
  const search = page.getByLabel('Search activities');
  /** What the server inside the page says. */
  const ask = (path) => page.evaluate((p) => window.otsDemo.ask(p), path);
  const pageNow = () => page.evaluate(() => Date.now());
  /** Every activity on the map, the cities the demo is at home in, and the two kinds of sample told apart by where they are. */
  let all = [];
  let cities = [];
  const nearACity = (a, km) => cities.some((city) => kmBetween(a, city) < km);
  const ofTheWorld = () => all.filter((a) => !nearACity(a, 60));
  const ofTheCities = () => all.filter((a) => nearACity(a, 30));
  /** Something a visitor can simply pay for, far enough ahead that its card says the hour and not "in 40 min". */
  const canBeBought = (a, now) => a.status === 'active' && a.priceCents > 0 && a.security === 'open' && a.minAge === null && a.spotsLeft >= 2 && Date.parse(a.startsAt) > now + 4 * 3_600_000;
  const stillAhead = (a, now) => a.status === 'active' && Date.parse(a.startsAt) > now + 4 * 3_600_000;
  /** The one clock of the country an activity is in at its start, as the browser knows it (see the first step). Null for a country with several, or none it knows. */
  const oneClockOf = (a) => (a.clocks.length === 1 ? a.clocks[0] : null);

  const emptySearch = async () => {
    await v.go('/');
    await search.fill('');
  };
  /** The card of an activity in the list of the whole world, found by searching for its title. Leaves the search filled in. */
  async function cardInTheWorld(a) {
    await emptySearch();
    await v.openMap();
    await search.fill(a.title);
    const found = (await ask(`/activities?q=${encodeURIComponent(a.title)}`)).activities;
    check(found.some((other) => other.id === a.id), `the search for "${a.title}" does not find it`);
    await picker.selectOption(WHOLE_WORLD);
    await page.waitForFunction((n) => new RegExp(`^${n} activit(?:y|ies) around the world$`).test(document.querySelector('.listhead h1')?.textContent ?? ''), found.length);
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'map') await page.locator('.viewtoggle').click();
    const card = page.locator(`.explore__list a.acard[href$="/a/${a.id}"]`);
    await card.waitFor();
    return card;
  }
  /** What a card says about when: the line without the distance or the place that follows it. */
  const whenOnCard = async (card) => words(await card.locator('.acard__when > span:not(.live-dot):not(.acard__dist)').innerText());
  /** What the activity page says under "When", without the countdown beneath it. */
  const whenOnPage = async () => words(await page.locator('.facts dd').first().evaluate((dd) => dd.firstChild?.textContent));
  const whenOnTicket = async (title) => words(await page.locator('.ticket', { has: page.locator('.ticket__title', { hasText: title }) }).locator('.ticket__fact').first().innerText());

  /**
   * From the activity page to the ticket: the page, the sheet the spot is paid on, and the ticket say `told`. The
   * sheet names the hour once more where it is that of the place (`sentence`), and says nothing about it otherwise.
   */
  async function pageSheetAndTicket(a, told, what) {
    await page.locator('.joinbox').waitFor();
    await page.getByRole('heading', { level: 1, name: a.title }).waitFor();
    const onPage = await whenOnPage();
    check(onPage === told.when, `${what}: the activity page should say "${told.when}", it says "${onPage}"`);
    const detail = (await ask(`/activities/${a.id}`)).activity;
    if (Date.parse(detail.refundableUntil) > (await pageNow()) + 5 * MINUTE_MS) {
      const until = `Free cancellation until ${told.fullAt(detail.refundableUntil)}.`;
      const fineprint = words((await page.locator('.joinbox .fineprint').allInnerTexts()).join(' '));
      check(fineprint.includes(until), `${what}: the activity page should say "${until}", it says "${fineprint}"`);
    }
    await fitsScreen(page, `${what}: the activity page`);
    await page.getByRole('button', { name: /^Join · / }).click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    await sheet.getByRole('button', { name: /^Pay / }).waitFor();
    const note = sheet.locator('.sheet-note .clocknote');
    if (told.there) {
      const sentence = `It starts ${told.full}. That is the time at the place, not on your own clock.`;
      const said = words((await note.allInnerTexts()).join(' '));
      check(said === sentence, `${what}: the payment sheet should say "${sentence}", it says "${said}"`);
      await insideScreen(page, note, `${what}: what the payment sheet says about the hour`);
    } else {
      check((await note.count()) === 0 && !(await sheet.innerText()).includes(LOCAL_TIME), `${what}: the payment sheet should say nothing about clocks, it says "${words(await sheet.innerText())}"`);
    }
    await sheet.getByRole('button', { name: /^Pay / }).click();
    await page.locator('.ticketcode').waitFor();
    await v.go('/tickets');
    await page.locator('.ticket__title', { hasText: a.title }).first().waitFor();
    const onTicket = await whenOnTicket(a.title);
    check(onTicket === told.when, `${what}: the ticket should say "${told.when}", it says "${onTicket}"`);
    await fitsScreen(page, `${what}: the tickets`);
  }

  await step(`times: a demo opens in a browser on the clock of ${zone}`, page, async () => {
    await page.goto(`${baseUrl}?nointro`);
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.locator('.topbar__me').waitFor();
    const keeps = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    check(keeps === zone, `the browser should keep the clock of ${zone}, it keeps that of ${keeps}`);
    cities = (await ask('/config')).demoCities;
    all = (await ask('/activities')).activities;
    const kept = await page.evaluate(clocksOfCountriesInPage, all.map(({ country, startsAt }) => ({ country, startsAt })));
    all.forEach((a, i) => (a.clocks = kept[i]));
    check(cities.length >= 1 && ofTheWorld().length >= 100 && ofTheCities().length >= SAMPLES_PER_CITY, `the demo has ${cities.length} cities, ${ofTheCities().length} activities in them and ${ofTheWorld().length} in the rest of the world`);
    // The clock an activity of the world carries is the clock on the wall there. Asked of the machine for every country that keeps one clock.
    const oneClock = ofTheWorld().filter((a) => oneClockOf(a) !== null);
    check(oneClock.length >= 50, `only ${oneClock.length} activities of the world are in a country with one clock`);
    for (const a of oneClock) check(a.utcOffsetMinutes === oneClockOf(a), `"${a.title}" (${a.country}) starts ${a.startsAt} and carries a clock ${a.utcOffsetMinutes} minutes from UTC; the one clock of its country is ${oneClockOf(a)} minutes from it then`);
    // In a country with several the clock carried is one of them.
    for (const a of ofTheWorld().filter((other) => other.clocks.length > 1)) {
      check(a.clocks.includes(a.utcOffsetMinutes), `"${a.title}" (${a.country}) carries a clock ${a.utcOffsetMinutes} minutes from UTC, the country keeps ${a.clocks.join(', ')}`);
    }
  });

  await step(`times: a card, the activity page, the payment sheet and the ticket of an activity far away say the hour there, marked as local time (${zone})`, page, async () => {
    const now = await pageNow();
    // Three hours or more between the two clocks, and the more the better.
    const apart = (a) => Math.abs(a.utcOffsetMinutes - clockOfZone(zone, Date.parse(a.startsAt)));
    const far = ofTheWorld()
      .filter((a) => oneClockOf(a) !== null && canBeBought(a, now) && apart(a) >= 180)
      .sort((a, b) => apart(b) - apart(a) || a.id - b.id)[0];
    check(far, `nothing of the world that can be bought is three hours or more from the clock of ${zone}`);
    const told = timesToRead(far, oneClockOf(far), zone, now);
    const what = `"${far.title}" (${far.country}, ${far.utcOffsetMinutes} minutes from UTC, starts ${far.startsAt})`;
    check(told.there && told.card.endsWith(LOCAL_TIME), `${what} should be read on the clock of its place`);
    try {
      const card = await cardInTheWorld(far);
      const onCard = await whenOnCard(card);
      check(onCard === told.card, `${what}: its card should say "${told.card}", it says "${onCard}"`);
      await insideScreen(page, card, `${what}: its card`);
      await fitsScreen(page, 'the list of the world');
      await card.click();
      await pageSheetAndTicket(far, told, what);
    } finally {
      await emptySearch();
    }
  });

  await step(`times: the same screens for an activity in a demo city read as they always did (${zone})`, page, async () => {
    const now = await pageNow();
    // The samples of the four cities are planted on the visitor's own clock. Not one of them is on another for its visitor.
    for (const a of ofTheCities()) {
      const own = clockOfZone(zone, Date.parse(a.startsAt));
      check(a.utcOffsetMinutes === null || a.utcOffsetMinutes === own, `"${a.title}" (${a.country}) carries a clock ${a.utcOffsetMinutes} minutes from UTC, the visitor's is ${own} minutes from it`);
    }
    await v.openList();
    const shown = await page.locator('.explore__list a.acard').evaluateAll((cards) => cards.map((card) => ({ id: Number(/\/a\/(\d+)$/.exec(card.getAttribute('href'))?.[1]), when: card.querySelector('.acard__when')?.innerText ?? '' })));
    check(shown.length >= 5, `the list of the home city shows ${shown.length} cards`);
    const marked = shown.filter((card) => card.when.includes(LOCAL_TIME));
    check(marked.length === 0, `${marked.length} cards of the home city are marked as the time of another place: "${words(marked[0]?.when)}"`);
    const near = shown.map((card) => all.find((a) => a.id === card.id)).find((a) => a && nearACity(a, 30) && canBeBought(a, now));
    check(near, `none of the ${shown.length} cards of the home city can be bought`);
    // The reader's own clock, whatever was written down with the sample.
    const told = timesToRead(near, null, zone, now);
    const what = `"${near.title}" in a demo city (starts ${near.startsAt})`;
    const card = page.locator(`.explore__list a.acard[href$="/a/${near.id}"]`);
    const onCard = await whenOnCard(card);
    check(onCard === told.card, `${what}: its card should say "${told.card}", it says "${onCard}"`);
    await card.click();
    await pageSheetAndTicket(near, told, what);
  });

  await step(`times: Today and Tomorrow follow the calendar of the place across the date line (${zone})`, page, async () => {
    const now = await pageNow();
    // Activities the place calls by another day than the reader's own calendar would. First those of today and tomorrow there.
    const told = (a) => timesToRead(a, a.utcOffsetMinutes, zone, now);
    const named = (a) => ['Today', 'Tomorrow'].includes(told(a).day);
    const other = ofTheWorld()
      .filter((a) => a.utcOffsetMinutes !== null && stillAhead(a, now) && told(a).there && told(a).day !== told(a).ownDay)
      .sort((a, b) => Number(named(b)) - Number(named(a)) || a.id - b.id);
    check(other.length >= 1, `of ${ofTheWorld().length} activities of the world not one is on another day of the calendar there than on the clock of ${zone}`);
    // One that is a day ahead of the reader and one that is a day behind, where the world has both.
    const ahead = (a) => a.utcOffsetMinutes > clockOfZone(zone, Date.parse(a.startsAt));
    const looked = [other.find(ahead), other.find((a) => !ahead(a))].filter(Boolean);
    try {
      for (const a of looked) {
        const says = told(a);
        const what = `"${a.title}" (${a.country}, ${a.utcOffsetMinutes} minutes from UTC, starts ${a.startsAt}; "${says.ownDay}" on the reader's own calendar)`;
        const card = await cardInTheWorld(a);
        const onCard = await whenOnCard(card);
        check(onCard === says.card, `${what}: its card should say "${says.card}", it says "${onCard}"`);
        await card.click();
        await page.getByRole('heading', { level: 1, name: a.title }).waitFor();
        const onPage = await whenOnPage();
        check(onPage === says.when, `${what}: the activity page should say "${says.when}", it says "${onPage}"`);
      }
    } finally {
      await emptySearch();
    }
  });

  await step(`times: the host form says whose clock its times are on, and the page of what was posted says the same (${zone})`, page, async () => {
    const title = `On the clock of the pin ${size.name}`;
    /** The start the form has in its fields, typed on the host's own clock, and the end that follows from how long it lasts. */
    const typed = async () => {
      const [date, time, minutes] = [await page.locator('input[type="date"]').inputValue(), await page.locator('input[type="time"]').inputValue(), Number(await page.locator('label.field', { hasText: 'Lasts' }).locator('select').inputValue())];
      const start = momentInZone(zone, Date.parse(`${date}T${time}:00.000Z`));
      return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + minutes * MINUTE_MS).toISOString() };
    };
    const preview = async () => words(await page.locator('.summary__preview .muted').first().innerText());
    /** What the form says about clocks just now: nothing, most of the time. */
    const note = async () => words((await page.locator('.clocknote').allInnerTexts()).join(' '));
    await v.go('/host');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    // Without a pin, and with one in the middle of nowhere, there is nothing to say.
    check((await note()) === '', `before there is a pin the form says "${await note()}" about clocks`);

    // A pin in Zürich: Switzerland keeps one clock.
    await v.pinAt('check zurich');
    await page.waitForFunction(() => document.querySelector('.moneyinput span')?.textContent === 'CHF');
    let times = await typed();
    let pinClock = clockOfZone('Europe/Zurich', Date.parse(times.startsAt));
    let told = timesToRead(times, pinClock, zone, await pageNow());
    if (told.there) {
      const sentence = `These are times on your own clock. At the pin it starts ${told.full}.`;
      await page.locator('.clocknote').waitFor();
      check((await note()) === sentence, `with the pin in Zürich the form should say "${sentence}", it says "${await note()}"`);
    } else {
      await page.waitForTimeout(400);
      check((await note()) === '', `a host on the clock of Zürich with a pin in Zürich is told "${await note()}"`);
    }
    check((await preview()).startsWith(`${told.card} · `) && (await preview()).includes(LOCAL_TIME) === told.there, `with the pin in Zürich the preview should begin "${told.card} · ", it says "${await preview()}"`);

    // The pin moves to Tokyo: Japan keeps one clock, and none of the three readers keeps it.
    await v.pinAt('check tokyo');
    await page.waitForFunction(() => document.querySelector('.moneyinput span')?.textContent === 'JPY');
    times = await typed();
    pinClock = clockOfZone('Asia/Tokyo', Date.parse(times.startsAt));
    told = timesToRead(times, pinClock, zone, await pageNow());
    check(told.there, 'the clock of Tokyo should be another one than the host\'s');
    const sentence = `These are times on your own clock. At the pin it starts ${told.full}.`;
    await page.waitForFunction((want) => (document.querySelector('.clocknote')?.textContent ?? '').replace(/[\u202f\u00a0\s]+/g, ' ').trim() === want, sentence, { timeout: 5_000 }).catch(() => {});
    check((await note()) === sentence, `with the pin in Tokyo the form should say "${sentence}", it says "${await note()}"`);
    await insideScreen(page, page.locator('.clocknote'), 'what the host form says about the clock at the pin');
    check((await preview()).startsWith(`${told.card} · `), `with the pin in Tokyo the preview should begin "${told.card} · ", it says "${await preview()}"`);
    await fitsScreen(page, 'the host form with its note about the clock');

    // Published, it is on the clock of the pin for the server too, and the page says what the preview said.
    await page.locator('.moneyinput input').fill('1800');
    await page.getByRole('button', { name: /^Continue/ }).click();
    await page.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: /Pay .* & publish/ }).click();
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    const posted = (await ask(`/activities/${/\/a\/(\d+)/.exec(v.here())[1]}`)).activity;
    check(posted.startsAt === times.startsAt && posted.endsAt === times.endsAt, `the form had ${times.startsAt} to ${times.endsAt} in its fields, the server keeps ${posted.startsAt} to ${posted.endsAt}`);
    check(posted.utcOffsetMinutes === pinClock, `the server should stand behind the clock of Tokyo, ${pinClock} minutes from UTC, for what was posted; it says ${posted.utcOffsetMinutes}`);
    const says = timesToRead(posted, pinClock, zone, await pageNow());
    const onPage = await whenOnPage();
    check(onPage === says.when && says.card === told.card, `the page of what was posted should say "${says.when}", it says "${onPage}"; the preview said "${told.card}"`);
  });

  await context.close();
}

// ---- The real server: what the app sends ------------------------------------

async function serverVisit(browser) {
  console.log(`Real server at ${serverUrl}`);
  const size = SIZES[0];
  // A clock five and a half hours ahead of UTC all year, so a wrong sign or a forgotten offset shows.
  const { context, page } = await openWindow(browser, size, 'server', { realServer: true, timezoneId: 'Asia/Kolkata' });
  const v = visitor(page, size, serverUrl, false);
  const api = (suffix) => (url) => url.pathname.startsWith('/api') && suffix.test(url.pathname);
  const stamp = Date.now().toString(36);

  /** Remember every request to one kind of address from now on. */
  function watch(matches) {
    const seen = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (matches(url)) seen.push({ method: request.method(), url, body: request.postDataJSON?.() ?? null });
    });
    return seen;
  }

  const lists = watch((url) => url.pathname === '/api/activities');

  await step('server: log in as Demo', page, async () => {
    await page.goto(new URL('login?nointro', serverUrl).href);
    await page.getByRole('button', { name: 'Log in as Demo' }).click();
    await page.locator('.topbar__me').waitFor();
  });

  await step('server: the map asks for the area it shows, and again when it moves', page, async () => {
    await v.go('/');
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(600);
    const box = (request) => (request.url.searchParams.get('bbox') ?? '').split(',').map(Number);
    const asked = lists.filter((r) => r.method === 'GET');
    check(asked.length >= 1, 'the map did not ask for any activities');
    for (const request of asked) check(box(request).length === 4 && box(request).every(Number.isFinite), `the map asked for activities without saying where: ${request.url.search || '(no query)'}`);
    const [south, west, north, east] = box(asked[asked.length - 1]);
    check(south < north && west < east && north - south < 5, `the area asked for should be the part of the world on screen, got ${[south, west, north, east]}`);
    const before = asked.length;
    await page.locator('.citypick select').selectOption('berlin');
    const aroundBerlin = ([s, w, n, e]) => s < 52.52 && n > 52.52 && w < 13.405 && e > 13.405;
    const sinceTheJump = () => lists.filter((r) => r.method === 'GET').slice(before);
    for (let i = 0; i < 80 && !sinceTheJump().map(box).some(aroundBerlin); i++) await page.waitForTimeout(100);
    check(sinceTheJump().map(box).some(aroundBerlin), 'after jumping to Berlin the map should ask for the area around Berlin');
    await page.waitForTimeout(600);
    // Moving the map is one question once it has come to rest, not one per frame of the flight.
    check(sinceTheJump().length <= 3, `one jump to another city caused ${sinceTheJump().length} requests`);
  });

  await step('server: the globe asks for the whole world in one question without an area, marks all of it, and the flat map asks for its area again', page, async () => {
    await v.go('/');
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(600);
    const asked = () => lists.filter((r) => r.method === 'GET');
    const before = asked().length;
    await page.locator('.citypick select').selectOption(WHOLE_WORLD);
    await page.waitForFunction((source) => new RegExp(source).test(document.querySelector('.listhead h1')?.textContent ?? ''), WORLD_HEADING.source);
    const everywhere = asked()
      .slice(before)
      .filter((r) => !r.url.searchParams.has('bbox'));
    check(everywhere.length >= 1, 'with the globe up the app should ask for the activities of the whole world, without an area');
    check(everywhere.length <= 2, `bringing up the globe caused ${everywhere.length} requests for the whole world`);
    // What the server lists for the whole world, asked for apart from the page, is what the globe marks and the list counts.
    const listed = (await (await context.request.get(new URL('api/activities', serverUrl).href)).json()).activities;
    check(listed.length >= 20, `the server lists only ${listed.length} activities for the whole world`);
    let view = await globeAtRest(page);
    for (let i = 0; i < 40 && view.marks.flatMap((mark) => mark.ids).length !== listed.length; i++) {
      await page.waitForTimeout(100);
      view = await globeAtRest(page);
    }
    const marked = view.marks.flatMap((mark) => mark.ids);
    const missing = listed.filter((activity) => !marked.includes(activity.id));
    check(marked.length === new Set(marked).size, 'an activity is in two marks at once');
    check(missing.length === 0 && marked.length === listed.length, `the server lists ${listed.length} activities, the globe marks ${marked.length}; in no mark: ${missing.slice(0, 3).map((a) => a.title).join(', ') || 'none'}`);
    const counted = Number(WORLD_HEADING.exec(await page.locator('.listhead h1').textContent())?.[1]);
    check(counted === listed.length, `the list says "${await page.locator('.listhead h1').textContent()}", the server lists ${listed.length}`);
    check(/Natural Earth/.test(await page.locator('.globe__credit').innerText()), 'the globe should credit Natural Earth while it is up');

    // Back on the flat map the question is about its area again.
    const onGlobe = asked().length;
    await page.locator('.citypick select').selectOption('berlin');
    await flatAtRest(page);
    const box = (request) => (request.url.searchParams.get('bbox') ?? '').split(',').map(Number);
    const aroundBerlin = ([s, w, n, e]) => s < 52.52 && n > 52.52 && w < 13.405 && e > 13.405;
    const since = () => asked().slice(onGlobe);
    for (let i = 0; i < 80 && !since().map(box).some(aroundBerlin); i++) await page.waitForTimeout(100);
    check(since().map(box).some(aroundBerlin), 'after leaving the globe for Berlin the map should ask for the area around Berlin');
    await page.waitForTimeout(600);
    check(since().every((r) => r.url.searchParams.has('bbox')), 'the flat map went on asking for the whole world after the globe had gone');
  });

  let activityId = 0;
  await step('server: joining says which price and guest rules were on screen, and a change of them reloads the page', page, async () => {
    const at = await v.openSample();
    activityId = Number(/\/a\/(\d+)/.exec(at)[1]);
    const shown = (await (await context.request.get(new URL(`api/activities/${activityId}`, serverUrl).href)).json()).activity;
    let sent = null;
    await page.route(`**/api/activities/${activityId}/join`, async (route) => {
      sent = route.request().postDataJSON();
      // As the server answers when the host changed the terms meanwhile. Nothing is charged.
      await route.fulfill(TERMS_CHANGED);
    });
    const reads = watch(api(new RegExp(`/activities/${activityId}$`)));
    await page.getByRole('button', { name: /^Join · / }).click();
    const sheet = page.getByRole('dialog', { name: 'Get your spot' });
    await sheet.getByRole('button', { name: /^Pay / }).click();
    await toastSaying(page, 'The host changed the price or the guest rules.').waitFor();
    await sheet.waitFor({ state: 'detached' });
    await page.unroute(`**/api/activities/${activityId}/join`);
    check(sent && sent.expected, `the join request carries no "expected" terms: ${JSON.stringify(sent)}`);
    check(sent.expected.priceCents === shown.priceCents && sent.expected.security === shown.security && sent.expected.minAge === shown.minAge, `the terms sent ${JSON.stringify(sent.expected)} are not the ones shown ${JSON.stringify({ priceCents: shown.priceCents, security: shown.security, minAge: shown.minAge })}`);
    await page.waitForTimeout(300);
    check(reads.some((r) => r.method === 'GET'), 'after "terms changed" the activity was not loaded again');
    check((await page.locator('.ticketcode').count()) === 0, 'the guest holds a ticket although the purchase was refused');
  });

  let lobby = '';
  await step('server: the lobby drops an answer that is older than its own change, and locking in sends the terms', page, async () => {
    await v.go(`/a/${activityId}`);
    await page.getByRole('button', { name: /Party up with friends/ }).click();
    await page.locator('.invite').waitFor();
    lobby = v.here();
    const code = lobby.split('/').pop();
    check((await page.locator('.invite').getByText('Send them this link.').count()) === 1, 'on a real server the invite link is one to send');
    await page.getByRole('button', { name: 'Add sample friends' }).click();
    await page.locator('.members li').nth(2).waitFor();
    const locks = watch(api(new RegExp(`/groups/${code}/lock$`)));

    // Hold back the answer to one refresh: the server has answered "still open", the browser has not heard it yet.
    let held = null;
    let holdNext = true;
    await page.route(`**/api/groups/${code}`, async (route) => {
      if (!holdNext || route.request().method() !== 'GET') return route.continue();
      holdNext = false;
      const response = await route.fetch();
      held = { route, response };
    });
    await page.waitForFunction(() => true);
    for (let i = 0; i < 60 && !held; i++) await page.waitForTimeout(100);
    check(held, 'the lobby did not refresh itself within six seconds');
    await page.getByRole('button', { name: /Everyone pays their own/ }).click();
    await page.locator('.holdclock').waitFor();
    // Now the old answer arrives, after the newer one.
    await held.route.fulfill({ response: held.response });
    await page.waitForTimeout(500);
    check((await page.locator('.holdclock').count()) === 1, 'an answer from before the lock put the lobby back to "open"');
    check((await toastSaying(page, 'The hold was released').count()) === 0, 'the lobby announced a released hold that was never released');
    await page.unroute(`**/api/groups/${code}`);
    const lock = locks.find((r) => r.method === 'POST');
    check(lock && lock.body && lock.body.expected && Number.isInteger(lock.body.expected.priceCents) && 'security' in lock.body.expected && 'minAge' in lock.body.expected, `locking in carries no "expected" terms: ${JSON.stringify(lock && lock.body)}`);
    // Leave things as they were found, so the script can be run against the same server again.
    await page.getByRole('button', { name: 'Release the hold' }).click();
    await page.locator('.invite').waitFor();
    await page.getByRole('button', { name: 'Dissolve the group' }).click();
    await page.locator('.joinbox').waitFor();
  });

  await step('server: paying for the whole group says the terms too, and one "too many requests" does not end the waiting', page, async () => {
    check(activityId, 'needs the activity opened earlier');
    const shown = (await (await context.request.get(new URL(`api/activities/${activityId}`, serverUrl).href)).json()).activity;
    await v.go(`/a/${activityId}`);
    await page.getByRole('button', { name: /Party up with friends/ }).click();
    await page.locator('.invite').waitFor();
    const code = v.here().split('/').pop();
    await page.getByRole('button', { name: 'Add sample friends' }).click();
    await page.locator('.members li').nth(2).waitFor();

    // One refresh is answered "too many requests". The group is still there, so the lobby has to go on asking.
    let refused = false;
    let askedAgain = 0;
    await page.route(`**/api/groups/${code}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (refused) {
        askedAgain++;
        return route.continue();
      }
      refused = true;
      await route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { code: 'rate_limited', message: 'Too many requests. Give it a minute and try again.' } }) });
    });
    for (let i = 0; i < 90 && askedAgain === 0; i++) await page.waitForTimeout(100);
    await page.unroute(`**/api/groups/${code}`);
    check(refused && askedAgain > 0, 'after one "too many requests" the lobby stopped asking how the group is doing');

    let sent = null;
    await page.route(`**/api/groups/${code}/lock`, async (route) => {
      sent = route.request().postDataJSON();
      // As the server answers when the host changed the terms meanwhile. Nothing is charged.
      await route.fulfill(TERMS_CHANGED);
    });
    await page.getByRole('button', { name: /I'll pay for everyone/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Pay for the group' });
    await sheet.getByRole('button', { name: /^Pay / }).click();
    await toastSaying(page, 'The host changed the price or the guest rules.').waitFor();
    await sheet.waitFor({ state: 'detached' });
    await page.unroute(`**/api/groups/${code}/lock`);
    check(sent && sent.payMode === 'leader' && sent.expected, `paying for everyone carries no "expected" terms: ${JSON.stringify(sent)}`);
    // The price sent is the price for one person, whoever pays for how many.
    check(sent.expected.priceCents === shown.priceCents && sent.expected.security === shown.security && sent.expected.minAge === shown.minAge, `the terms sent ${JSON.stringify(sent.expected)} are not the ones of the activity ${JSON.stringify({ priceCents: shown.priceCents, security: shown.security, minAge: shown.minAge })}`);
    // Leave things as they were found.
    await page.getByRole('button', { name: 'Dissolve the group' }).click();
    await page.locator('.joinbox').waitFor();
  });

  await step('server: sharing an activity owns up when the link could be neither shared nor copied', page, async () => {
    check(activityId, 'needs the activity opened earlier');
    await v.go(`/a/${activityId}`);
    const share = page.locator('.pagebar').getByRole('button', { name: 'Share' });
    await share.waitFor();
    // A browser that has a share sheet but may not open it here, and refuses the clipboard as well.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: () => Promise.reject(new DOMException('not allowed here', 'NotAllowedError')) });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('refused')) } });
    });
    await share.click();
    await toastSaying(page, "Couldn't share or copy the link").waitFor();
    check((await toastSaying(page, 'Link copied.').count()) === 0, '"Link copied." was announced although nothing was copied');
    // With a clipboard that works the link is copied instead, and only then is that said.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => Promise.resolve(void (window.copied = text)) } }));
    await share.click();
    await toastSaying(page, 'Link copied.').waitFor();
    const copied = await page.evaluate(() => window.copied);
    check(String(copied).endsWith(`/a/${activityId}`), `what was copied is not the address of the activity: ${copied}`);
  });

  await step('server: a wrong group link is asked for once, not for ever', page, async () => {
    const asked = watch(api(/\/groups\/NOPE1234$/));
    await v.go('/g/NOPE1234');
    await page.getByText('That group link is not valid.').waitFor();
    await page.waitForTimeout(6000);
    check(asked.length === 1, `the wrong link was asked for ${asked.length} times in six seconds`);
  });

  await step('server: two-step set-up sends the password, and a wrong one is not taken for a lost session', page, async () => {
    await v.go('/profile');
    await page.getByRole('button', { name: 'Turn on' }).click();
    const setup = page.getByRole('dialog', { name: 'Turn on two-step login' });
    let sent = null;
    await page.route('**/api/me/2fa/setup', async (route) => {
      sent = route.request().postDataJSON();
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'bad_credentials', message: 'That password is not right.' } }) });
    });
    await setup.getByLabel('Password').fill('not my password');
    await setup.getByRole('button', { name: 'Continue' }).click();
    await setup.getByRole('alert').filter({ hasText: 'That password is not right.' }).waitFor();
    await page.unroute('**/api/me/2fa/setup');
    check(sent && sent.password === 'not my password', `the set-up request should carry the password, it carried ${JSON.stringify(sent)}`);
    check(v.here() === '/profile' && (await page.locator('.topbar__me').count()) === 1, 'a wrong password sent the visitor to the login screen');
    await page.keyboard.press('Escape');
    await setup.waitFor({ state: 'detached' });
  });

  let hostedPath = '';
  await step('server: hosting sends how far the local clock is from UTC at the start', page, async () => {
    const posts = watch((url) => url.pathname === '/api/activities');
    const before = posts.length;
    hostedPath = await v.host({ title: `Offset check ${stamp}` });
    const sent = posts.slice(before).find((r) => r.method === 'POST')?.body;
    check(sent, 'no activity was sent');
    check(sent.utcOffsetMinutes === 330, `utcOffsetMinutes should be 330 for a browser in India, got ${sent.utcOffsetMinutes}`);
  });

  await step('server: an edit that leaves the time alone sends the start and the end back exactly as they came', page, async () => {
    // Listed by other means than the form, with a start that is not on a full minute. The form knows minutes only.
    const start = Math.floor(Date.now() / 60_000) * 60_000 + 3 * 3_600_000 + 31_500;
    const listing = {
      title: `Kept as it came ${stamp}`, description: '', category: 'music', vibe: 'calm', tags: [], lat: 40.7359, lng: -73.9911, address: '1 Check Square', hideExact: false,
      startsAt: new Date(start).toISOString(), endsAt: new Date(start + 5_400_000).toISOString(), capacity: 8, priceCents: 0, security: 'open', minAge: null, photos: [], featured: false, paymentMethod: 'demo_card_ok',
    };
    const made = await page.evaluate(async (body) => {
      const res = await fetch('/api/activities', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    }, listing);
    check(made.status === 201, `could not list an activity to edit: ${made.status} ${JSON.stringify(made.body)}`);
    const stored = (await (await context.request.get(new URL(`api/activities/${made.body.id}`, serverUrl).href)).json()).activity;
    check(new Date(stored.startsAt).getSeconds() === 31, `this check needs a start that is not on a full minute, the server keeps ${stored.startsAt}`);
    const edits = watch(api(new RegExp(`/activities/${made.body.id}$`)));
    await v.go(`/a/${made.body.id}/edit`);
    await page.getByLabel(/^Description/).fill('Bring a friend.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await toastSaying(page, 'Changes saved.').waitFor();
    const sent = edits.find((r) => r.method === 'PATCH')?.body;
    check(sent && sent.startsAt === stored.startsAt && sent.endsAt === stored.endsAt, `the edit sent ${sent && sent.startsAt} to ${sent && sent.endsAt}, the activity runs from ${stored.startsAt} to ${stored.endsAt}`);
  });

  await step('server: an edit from another clock leaves the clock of the activity as it was written down', page, async () => {
    // Listed where it is, in New York, with the clock on the wall there. The form it is then edited in is in India.
    const start = Math.floor(Date.now() / 3_600_000) * 3_600_000 + 30 * 3_600_000;
    const there = clockOfZone('America/New_York', start);
    const listing = {
      title: `On its own clock ${stamp}`, description: '', category: 'music', vibe: 'calm', tags: [], lat: 40.7359, lng: -73.9911, address: '1 Check Square', hideExact: false,
      startsAt: new Date(start).toISOString(), endsAt: new Date(start + 5_400_000).toISOString(), utcOffsetMinutes: there, capacity: 8, priceCents: 0, security: 'open', minAge: null, photos: [], featured: false, paymentMethod: 'demo_card_ok',
    };
    const made = await page.evaluate(async (body) => {
      const res = await fetch('/api/activities', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    }, listing);
    check(made.status === 201, `could not list an activity to edit: ${made.status} ${JSON.stringify(made.body)}`);
    const kept = async () => (await (await context.request.get(new URL(`api/activities/${made.body.id}`, serverUrl).href)).json()).activity;
    const stored = await kept();
    check(stored.utcOffsetMinutes === there, `the server should stand behind the clock of New York, ${there} minutes from UTC; it says ${stored.utcOffsetMinutes}`);
    const edits = watch(api(new RegExp(`/activities/${made.body.id}$`)));
    await v.go(`/a/${made.body.id}/edit`);
    await page.getByLabel(/^Description/).waitFor();
    // The United States keep several clocks, and the form could not say which is New York's. For this activity it is known.
    const told = timesToRead(stored, there, 'Asia/Kolkata', Date.now());
    const sentence = `These are times on your own clock. At the pin it starts ${told.full}.`;
    const note = words((await page.locator('.clocknote').allInnerTexts()).join(' '));
    check(note === sentence, `the form should say "${sentence}", it says "${note}"`);
    await page.getByLabel(/^Description/).fill('Bring a friend.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await toastSaying(page, 'Changes saved.').waitFor();
    const sent = edits.find((r) => r.method === 'PATCH')?.body;
    check(sent && sent.utcOffsetMinutes === there, `the edit should send the clock of New York back, ${there} minutes from UTC; it sent ${sent && sent.utcOffsetMinutes}`);
    const after = await kept();
    check(after.utcOffsetMinutes === there && after.description === 'Bring a friend.', `after the edit the server says the clock of the activity is ${after.utcOffsetMinutes} minutes from UTC, it was ${there}`);
  });

  await step('server: somebody watching a group from outside is not told "You\'re all in" when it gets in', page, async () => {
    check(hostedPath, 'needs the activity hosted earlier');
    // Maya, in a browser of her own, starts a group for Demo's activity and brings sample friends.
    const second = await openWindow(browser, size, 'server, second visitor', { realServer: true });
    try {
      const other = second.page;
      await other.goto(new URL('login?nointro', serverUrl).href);
      await other.evaluate(() => fetch('/api/demo/login-as', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ persona: 'host' }) }).then((res) => res.json()));
      await other.goto(new URL(hostedPath.replace(/^\//, ''), serverUrl).href);
      await other.getByRole('button', { name: /Party up with friends/ }).click();
      await other.locator('.invite').waitFor();
      const lobbyPath = new URL(other.url()).pathname;
      await other.getByRole('button', { name: 'Add sample friends' }).click();
      await other.locator('.members li').nth(2).waitFor();
      // Demo is not in the group and looks on while it gets in.
      await v.go(lobbyPath);
      await page.getByRole('heading', { name: /invited you/ }).waitFor();
      await other.getByRole('button', { name: /I'll pay for everyone/ }).click();
      await other.getByRole('dialog', { name: 'Pay for the group' }).getByRole('button', { name: /^Pay / }).click();
      await other.getByRole('heading', { name: "You're all in" }).waitFor();
      await page.getByRole('heading', { name: 'This group is complete' }).waitFor();
      await page.waitForTimeout(400);
      check((await page.getByText("You're all in").count()) === 0, 'somebody without a ticket is told "You\'re all in"');
    } finally {
      await second.context.close();
    }
  });

  await step('server: a session ended elsewhere leads to the login screen and back', page, async () => {
    await v.go('/hosting');
    await page.getByRole('heading', { name: 'Hosting' }).waitFor();
    await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
    await v.menu('Wallet').click();
    await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
    check(v.here() === '/login?next=%2Fwallet', `the login screen should remember where the visitor was going, the address is "${v.here()}"`);
    await page.getByRole('button', { name: 'Log in as Demo' }).click();
    await page.getByRole('heading', { name: 'Wallet' }).waitFor();
    check(v.here() === '/wallet', `after logging in the visitor should be back on the wallet, the address is "${v.here()}"`);
  });

  const loggedOutElsewhere = () => page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));

  await step('server: what was typed into the host form is back after the session ended and the visitor logged in again', page, async () => {
    await hostFormKeepsWhatWasTyped(page, v, stamp, loggedOutElsewhere, true);
  });

  await step('server: the same for the profile', page, async () => {
    await profileKeepsWhatWasTyped(page, v, loggedOutElsewhere);
  });

  await step('server: a form that comes back while its payment was on its way says the activity may be on the map already', page, async () => {
    const title = `Paid for while the page loaded anew ${stamp}`;
    const sheet = await v.fillHostForm({ title });
    // The server takes the payment and answers. The answer is held back, and the visitor loads the page anew meanwhile.
    let arrived;
    let letThrough;
    const answered = new Promise((resolve) => (arrived = resolve));
    const reloaded = new Promise((resolve) => (letThrough = resolve));
    await page.route('**/api/activities', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      arrived(response.status());
      await reloaded;
      await route.fulfill({ response }).catch(() => {});
    });
    await sheet.getByRole('button', { name: /Pay .* & publish/ }).click();
    check((await answered) === 201, 'the server should have put the activity on the map');
    await page.reload();
    letThrough();
    await page.unroute('**/api/activities');
    const field = page.getByLabel('Title', { exact: true });
    await field.waitFor();
    check((await field.inputValue()) === title, `the form should be back as it was typed, the title reads "${await field.inputValue()}"`);
    await page.getByText('This may be on the map already').waitFor();
    check((await page.getByText('did not send').count()) === 0, 'the form says it was never sent, although the activity is on the map');
    // The note leads to where the visitor can see for themselves.
    await page.locator('.callout').getByRole('link', { name: 'what you host' }).click();
    await page.locator('.page').getByText(title).first().waitFor();
    await v.go('/host');
    await page.getByRole('button', { name: 'Start over' }).click();
    await page.reload();
    await field.waitFor();
    check((await field.inputValue()) === '' && (await page.getByText('This may be on the map already').count()) === 0, 'after "Start over" the form that was paid for came back once more');

    // A payment the server refuses did not go through, and the form may say so.
    const again = await v.fillHostForm({ title: `Refused and typed on ${stamp}` });
    await again.locator('.method').nth(1).click();
    await again.getByRole('button', { name: /Pay .* & publish/ }).click();
    await again.getByRole('alert').waitFor();
    await page.reload();
    await page.getByText('Picking up where you left off').waitFor();
    check((await page.getByText('This may be on the map already').count()) === 0, 'a payment that was refused left the form saying it may be on the map');
    await page.getByRole('button', { name: 'Start over' }).click();
  });

  await step('server: the host form asks which money its pin is in, and sends the country along but no currency to be believed', page, async () => {
    const asked = watch((url) => url.pathname === '/api/place');
    const listed = watch((url) => url.pathname === '/api/activities');
    const title = `Sent from Tokyo ${stamp}`;
    await v.go('/host');
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('radio', { name: 'Party', exact: true }).click();
    await page.getByRole('radio', { name: /Lively/ }).click();
    await v.pinAt('check tokyo');
    await page.waitForFunction(() => document.querySelector('.moneyinput span')?.textContent === 'JPY');
    // The question names the pin and the country the address search put it in. The answer is the server's own.
    const question = asked[asked.length - 1]?.url.searchParams;
    check(question && question.get('country') === 'JP' && Math.abs(Number(question.get('lat')) - 35.6812) < 1e-6 && Math.abs(Number(question.get('lng')) - 139.7671) < 1e-6, `the form should ask about the pin in Tokyo, it asked "${question}"`);
    await page.locator('.moneyinput input').fill('1800');
    await page.getByRole('button', { name: /^Continue/ }).click();
    await page.getByRole('dialog', { name: 'Put it on the map' }).getByRole('button', { name: 'Pay ¥150 & publish' }).click();
    await page.getByRole('heading', { level: 1, name: title }).waitFor();
    const sent = listed.find((r) => r.method === 'POST' && r.body?.title === title)?.body;
    check(sent, 'the form did not send the activity');
    // What was on screen goes along to be compared, as the price does. A currency to be taken over does not exist.
    check(sent.country === 'JP' && sent.expectedCurrency === 'JPY' && sent.priceCents === 1800 && !('currency' in sent), `the form sent country ${sent.country}, expectedCurrency ${sent.expectedCurrency}, priceCents ${sent.priceCents}${'currency' in sent ? ` and a currency (${sent.currency})` : ''}`);
    const stored = (await (await context.request.get(new URL(`api/activities/${/\/a\/(\d+)/.exec(v.here())[1]}`, serverUrl).href)).json()).activity;
    check(stored.currency === 'JPY' && stored.priceCents === 1800, `the server should keep 1800 JPY, it keeps ${stored.priceCents} ${stored.currency}`);
  });

  await step('server: a login in another tab is noticed when this tab is looked at again', page, async () => {
    // Another tab of the same browser becomes Maya; this tab still believes it is Demo.
    const other = await context.newPage();
    await other.goto(new URL('login?nointro', serverUrl).href);
    await other.evaluate(() => fetch('/api/demo/login-as', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ persona: 'host' }) }).then((res) => res.json()));
    await other.close();
    await page.bringToFront();
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(600);
    await page.locator('.topbar__me').click();
    await page.getByRole('heading', { level: 1, name: 'Maya' }).waitFor();
  });

  await context.close();
}

// ---- Reading, the keyboard and paper, once per screen size -----------------

const linear = (channel) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
/** How far apart two colours are for the eye, as the accessibility guidelines count it: from 1 (the same) to 21 (black on white). */
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const WHITE = [255, 255, 255];
const oneDecimal = (n) => Math.round(n * 10) / 10;

/** A piece of the screen as its pixels, read by the browser from its own screenshot: `at(x, y)` is the colour that far into the piece. */
async function pixelsOf(page, clip) {
  const png = (await page.screenshot({ clip })).toString('base64');
  const raw = await page.evaluate(async (shot) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const pen = canvas.getContext('2d');
    pen.drawImage(picture, 0, 0);
    const { data } = pen.getImageData(0, 0, picture.width, picture.height);
    let text = '';
    for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return { width: picture.width, height: picture.height, data: btoa(text) };
  }, png);
  const data = Buffer.from(raw.data, 'base64');
  return { width: raw.width, height: raw.height, at: (x, y) => [0, 1, 2].map((c) => data[(y * raw.width + x) * 4 + c]) };
}

/** Give an element the keyboard as a key would, so that the ring a keyboard user sees is drawn. */
async function keyboardOn(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  // A key was the last thing pressed: from then on whatever gets the focus shows it.
  await page.keyboard.press('Shift');
  await locator.focus();
  check(await locator.evaluate((el) => el.matches(':focus-visible')), 'the browser does not count the focus as the keyboard\'s');
  // Bringing it into view is a short scroll.
  await page.waitForTimeout(250);
}

/**
 * The keyboard's ring on the four sides of a frame, read from the screen. Across the middle of each side, from
 * outside the frame to inside it, there must be a dark line with something far lighter on both sides of it, and
 * part of the three must be new: not there while the keyboard is elsewhere. A ring like that reads on any ground,
 * because it brings its own. Hands back the sides on which it is not found. `along` says how far along each side
 * to look, for a frame with something lying over the middle of a side.
 */
async function sidesWithoutRing(page, focus, frame, { sides = ['top', 'right', 'bottom', 'left'], along = 0.5 } = {}) {
  const REACH = 10;
  await keyboardOn(page, focus);
  const box = await frame.boundingBox();
  const screen = page.viewportSize();
  const clip = { x: Math.max(0, Math.floor(box.x) - REACH), y: Math.max(0, Math.floor(box.y) - REACH) };
  clip.width = Math.min(screen.width, Math.ceil(box.x + box.width) + REACH) - clip.x;
  clip.height = Math.min(screen.height, Math.ceil(box.y + box.height) + REACH) - clip.y;
  const withRing = await pixelsOf(page, clip);
  await focus.evaluate((el) => el.blur());
  await page.waitForTimeout(150);
  const without = await pixelsOf(page, clip);
  const [left, top, right, bottom] = [box.x - clip.x, box.y - clip.y, box.x + box.width - clip.x, box.y + box.height - clip.y].map(Math.round);
  const [midX, midY] = [Math.round(left + (right - left) * along), Math.round(top + (bottom - top) * along)];
  const steps = Array.from({ length: 2 * REACH }, (_, i) => i - REACH);
  const across = {
    top: steps.map((d) => [midX, top + d]),
    bottom: steps.map((d) => [midX, bottom - 1 - d]),
    left: steps.map((d) => [left + d, midY]),
    right: steps.map((d) => [right - 1 - d, midY]),
  };
  const dark = (colour) => contrast(colour, WHITE) >= 7;
  const lightest = (colours) => colours.reduce((best, colour) => (luminance(colour) > luminance(best) ? colour : best), [0, 0, 0]);
  const missing = [];
  for (const side of sides) {
    const places = across[side].filter(([x, y]) => x >= 0 && y >= 0 && x < withRing.width && y < withRing.height);
    const seen = places.map(([x, y]) => withRing.at(x, y));
    const isNew = places.map(([x, y]) => withRing.at(x, y).reduce((sum, channel, c) => sum + Math.abs(channel - without.at(x, y)[c]), 0) >= 40);
    let found = false;
    for (let from = 1; from < seen.length - 1 && !found; from++) {
      if (!dark(seen[from]) || dark(seen[from - 1])) continue;
      let to = from;
      while (to + 1 < seen.length && dark(seen[to + 1])) to++;
      if (to - from + 1 < 2 || to - from + 1 > 5 || to === seen.length - 1) continue;
      const line = seen[Math.floor((from + to) / 2)];
      const before = lightest(seen.slice(Math.max(0, from - 3), from));
      const after = lightest(seen.slice(to + 1, to + 4));
      found = contrast(before, line) >= 4.5 && contrast(after, line) >= 4.5 && isNew.slice(Math.max(0, from - 3), to + 4).some(Boolean);
    }
    if (!found) missing.push(side);
  }
  return missing;
}

/**
 * Hold back what storage answers to a save that looks before it writes, for as long as the session says so: the
 * answer is kept from the page and the piece of work kept open, which is what a busy machine does for a moment.
 * It counts the saves it holds in `otsHeldSaves`.
 */
function holdStorageWhenAsked() {
  const get = IDBObjectStore.prototype.get;
  const asked = () => {
    try {
      return sessionStorage.getItem('ots-check:hold-storage') === '1';
    } catch {
      return false;
    }
  };
  IDBObjectStore.prototype.get = function (key) {
    const request = get.call(this, key);
    if (this.transaction.mode !== 'readwrite' || key !== 'stamp' || !asked()) return request;
    window.otsHeldSaves = (window.otsHeldSaves || 0) + 1;
    const store = this;
    let answer = null;
    Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => answer, set: (handler) => void (answer = handler) });
    request.addEventListener('success', function again(event) {
      if (!asked()) return answer?.call(request, event);
      try {
        get.call(store, key).addEventListener('success', () => again(event));
      } catch {
        /* the page has called the work off: nothing is left to hold */
      }
    });
    return request;
  };
}

async function accessVisit(browser, size) {
  console.log(`Reading, the keyboard and paper at ${baseUrl}, ${size.name} ${size.viewport.width}x${size.viewport.height}`);
  const { context, page } = await openWindow(browser, size, `${size.name}, access`);
  await context.addInitScript(holdStorageWhenAsked);
  const v = visitor(page, size, baseUrl, true);

  await step('the demo opens for the checks of reading, the keyboard and paper', page, async () => {
    await page.goto(`${baseUrl}?nointro`);
    await pins(page).first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.locator('.topbar__me').waitFor();
  });

  await step('access: the keyboard\'s ring reads on every ground: the galaxy, a white card, a light button, a dark bar, a photo and a map', page, async () => {
    const without = [];
    const look = async (what, frame, { focus = frame, ...where } = {}) => {
      const missing = await sidesWithoutRing(page, focus, frame, where);
      if (missing.length) without.push(`${what} (${missing.join(', ')})`);
    };
    await v.openMap();
    if (v.phone && (await page.locator('.explore').getAttribute('data-view')) === 'list') await page.locator('.viewtoggle').click();
    await look('a filter chip', page.locator('.chiprow .chip').first());
    await look('the search field', page.locator('.explore__filters .search'), { focus: page.getByLabel('Search activities') });
    await look('the button for the filters', page.locator('.filterbtn'));
    // On a phone the filters lie over the top of the map and its ring runs on under them, and the round button of
    // the tab bar stands in front of the middle of its lower edge.
    await look('the map', page.locator('.explore__map .map-canvas'), v.phone ? { sides: ['right', 'bottom', 'left'], along: 0.3 } : {});
    await look('a link of the bar', page.locator(v.phone ? '.tabbar a' : '.topnav a').first());
    await look('the Demo guide button', page.locator('.demo-chip'));
    await look('the way to the profile', page.locator('.topbar__me'));
    if (!v.phone) await look('the light button of the top bar', page.locator('.topbar__host'));
    await v.openList();
    await look('a card of the list', page.locator('.explore__list .acard').first());
    await v.openSample();
    await look('the photo of an activity', page.locator('.hero__photo'));
    await look('the button that joins', page.locator('.joinbox .btn--primary'));
    await look('the button that starts a group', page.locator('.joinbox .btn--ghost'));
    check(without.length === 0, `the keyboard's ring should show as a dark line between two light ones on every side; it does not around ${without.join('; ')}`);
  });

  await step('access: words right under the top bar and right over the tab bar keep their contrast, on a card and on the galaxy', page, async () => {
    await v.go('/tickets');
    await page.locator('.pagetitle').waitFor();
    // Two kinds of small print, in the page's own layer where a page's words are: the muted ink of a white card on
    // white, and the muted light text of the page itself on nothing, so on whatever lies behind the page there.
    const strips = await page.evaluate(() => {
      const main = document.querySelector('.main');
      for (const child of main.children) child.style.visibility = 'hidden';
      const colourOf = (name) => {
        const probe = main.appendChild(document.createElement('i'));
        probe.style.color = `var(${name})`;
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      };
      const [ink, light, card] = ['--muted', '--text-muted', '--card'].map(colourOf);
      const put = (top) => {
        const strip = main.appendChild(document.createElement('div'));
        strip.className = 'ots-check-strip';
        strip.style.cssText = `position:absolute;left:0;top:${top + scrollY}px;width:100%;height:44px;background:repeating-linear-gradient(90deg, ${card} 0 8px, ${ink} 8px 12px, ${card} 12px 20px, transparent 20px 28px, ${light} 28px 32px, transparent 32px 40px)`;
        return top;
      };
      const tabbar = document.querySelector('.tabbar');
      const plus = document.querySelector('.tabbar__plus')?.getBoundingClientRect();
      return {
        top: put(document.querySelector('.topbar').getBoundingClientRect().bottom),
        bottom: tabbar && getComputedStyle(tabbar).display !== 'none' ? put(tabbar.getBoundingClientRect().top - 44) : null,
        // The round button in the middle of the tab bar stands out above it and covers what is behind it.
        plus: plus ? [plus.left - 14, plus.right + 14] : null,
      };
    });
    try {
      await page.waitForTimeout(250);
      const { width } = page.viewportSize();
      for (const [bar, top, skip] of [['the top bar', strips.top, null], ['the tab bar', strips.bottom, strips.plus]]) {
        if (top === null) continue;
        const shot = await pixelsOf(page, { x: 0, y: Math.round(top), width, height: 44 });
        const worst = { card: 21, galaxy: 21 };
        for (let y = 0; y < 44; y++) {
          for (let x = 0; x + 40 <= width; x += 40) {
            if (skip && x + 40 > skip[0] && x < skip[1]) continue;
            worst.card = Math.min(worst.card, contrast(shot.at(x + 10, y), shot.at(x + 4, y)));
            // The ground on either side of the light words: the lighter spot counts, a triangle may lie on the other.
            const grounds = [21, 23, 37, 39].map((dx) => shot.at(x + dx, y)).sort((a, b) => luminance(b) - luminance(a));
            worst.galaxy = Math.min(worst.galaxy, contrast(shot.at(x + 30, y), grounds[0]));
          }
        }
        check(worst.card >= 4.5, `small print on a white card next to ${bar} should keep 4.5 to 1, it has ${oneDecimal(worst.card)} to 1 at its worst`);
        check(worst.galaxy >= 4.5, `small print on the page next to ${bar} should keep 4.5 to 1, it has ${oneDecimal(worst.galaxy)} to 1 at its worst`);
      }
    } finally {
      await page.evaluate(() => {
        for (const strip of document.querySelectorAll('.ots-check-strip')) strip.remove();
        for (const child of document.querySelector('.main').children) child.style.visibility = '';
      });
    }
  });

  await step('access: a filled button that cannot be pressed reads, and looks unlike the one that can', page, async () => {
    await v.become('Demo');
    await v.go('/profile');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const bio = page.getByLabel(/^Bio/);
    await bio.waitFor();
    await save.scrollIntoViewIfNeeded();
    check(await save.isDisabled(), '"Save" on a profile nobody has changed should not be there to press');
    /** The colour most of the button has, and the colour of its label: the one that stands out most from it. */
    const look = async () => {
      const box = await save.boundingBox();
      const inner = { x: Math.round(box.x) + 14, y: Math.round(box.y) + 6, width: Math.round(box.width) - 28, height: Math.round(box.height) - 12 };
      const shot = await pixelsOf(page, inner);
      const counted = new Map();
      for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) counted.set(shot.at(x, y).join(), (counted.get(shot.at(x, y).join()) || 0) + 1);
      const ground = [...counted].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
      let label = ground;
      for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) if (contrast(shot.at(x, y), ground) > contrast(label, ground)) label = shot.at(x, y);
      return { ground, label };
    };
    const off = await look();
    check(contrast(off.label, off.ground) >= 4.5, `the label of a button that cannot be pressed should keep 4.5 to 1 on it, it has ${oneDecimal(contrast(off.label, off.ground))} to 1`);
    const before = await bio.inputValue();
    try {
      await bio.fill(`${before} and more`);
      check(await save.isEnabled(), '"Save" should be there to press once the profile is changed');
      await page.waitForTimeout(250);
      const on = await look();
      check(contrast(on.ground, off.ground) >= 3, `a button that cannot be pressed should look unlike one that can: the two differ by ${oneDecimal(contrast(on.ground, off.ground))} to 1`);
    } finally {
      await bio.fill(before);
    }
  });

  await step('access: with forced colours no picture lies behind text, the logo reads, surfaces have a rim and the keyboard a line', page, async () => {
    await v.openList();
    await page.locator('.explore__list .acard').first().waitFor();
    await noToasts(page);
    await page.emulateMedia({ forcedColors: 'active' });
    try {
      await page.waitForTimeout(250);
      const seen = await page.evaluate(() => {
        const shown = (el) => el.checkVisibility({ checkVisibilityCSS: true });
        const named = (el, part = '') => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).trim().split(/\s+/)[0]}${part}`;
        // A map draws its pins on its own ground and keeps them; everywhere else a picture behind text has to go.
        const pictures = new Set();
        for (const el of document.querySelectorAll('body, body *')) {
          if (!shown(el) || el.closest('.map-canvas')) continue;
          if (getComputedStyle(el).backgroundImage !== 'none') pictures.add(named(el));
          for (const part of ['::before', '::after']) {
            const style = getComputedStyle(el, part);
            if (style.content !== 'none' && style.display !== 'none' && style.backgroundImage !== 'none') pictures.add(named(el, part));
          }
        }
        const rim = (selector) => {
          const el = [...document.querySelectorAll(selector)].find(shown);
          if (!el) return null;
          const style = getComputedStyle(el);
          return Math.max(...['Top', 'Right', 'Bottom', 'Left'].map((side) => (style[`border${side}Style`] === 'none' ? 0 : parseFloat(style[`border${side}Width`]))));
        };
        return {
          pictures: [...pictures],
          letters: getComputedStyle(document.querySelector('.topbar .logo__letter')).fill,
          strokes: getComputedStyle(document.querySelector('.topbar .logo__stroke')).stroke,
          // The bar has no fill of its own left: what shows behind the logo is the first ground under it that has one.
          ground: [document.querySelector('.topbar'), document.body, document.documentElement].map((el) => getComputedStyle(el).backgroundColor).find((colour) => !/, 0\)$/.test(colour)),
          words: getComputedStyle(document.body).color,
          rims: { 'the top bar': rim('.topbar'), 'a card of the list': rim('.explore__list .acard'), 'a filter chip': rim('.chiprow .chip'), 'the search field': rim('.explore__filters .search') },
        };
      });
      const rgb = (colour) => colour.match(/[\d.]+/g).slice(0, 3).map(Number);
      check(seen.pictures.length === 0, `with forced colours no fade and no triangles should lie behind anything outside a map; there is a picture behind ${seen.pictures.slice(0, 8).join(', ')}`);
      for (const [part, colour] of [['letter T', seen.letters], ['letter S', seen.strokes]]) {
        check(contrast(rgb(colour), rgb(seen.ground)) >= 7, `the ${part} of the logo should read on the bar in the reader's colours, it is ${colour} on ${seen.ground}`);
      }
      check(seen.letters === seen.words, `the letters of the logo should wear the reader's text colour ${seen.words}, they wear ${seen.letters}`);
      const bare = Object.entries(seen.rims).filter(([, width]) => !(width >= 1));
      check(bare.length === 0, `with forced colours every surface should be told from the page by a rim; none around ${bare.map(([what]) => what).join(', ')}`);
      // The keyboard's ring has no shadow to stand on here: it has to be a line of its own, on everything.
      const lines = [];
      const line = async (what, focus, wearer = focus) => {
        await keyboardOn(page, focus);
        const style = await wearer.evaluate((el) => ({ style: getComputedStyle(el).outlineStyle, width: parseFloat(getComputedStyle(el).outlineWidth), colour: getComputedStyle(el).outlineColor }));
        if (style.style !== 'solid' || style.width < 3 || contrast(rgb(style.colour), rgb(seen.ground)) < 3) lines.push(`${what} (${style.style} ${style.width}px ${style.colour})`);
        await focus.evaluate((el) => el.blur());
      };
      await line('a card of the list', page.locator('.explore__list .acard').first());
      await line('a link of the bar', page.locator(v.phone ? '.tabbar a' : '.topnav a').first());
      await line('the Demo guide button', page.locator('.demo-chip'));
      await v.openMap();
      await line('a filter chip', page.locator('.chiprow .chip').first());
      await line('the search field', page.getByLabel('Search activities'), page.locator('.explore__filters .search'));
      await line('the map', page.locator('.explore__map .map-canvas'));
      check(lines.length === 0, `with forced colours the keyboard should show as a solid line of 3 px or more that stands out from the ground; it does not on ${lines.join('; ')}`);
    } finally {
      await page.emulateMedia({ forcedColors: null });
    }
  });

  await step('access: on paper a ticket is dark on white, whole, with its code, and nothing of the screen around it', page, async () => {
    await v.become('Demo');
    await v.openSample();
    await page.getByRole('button', { name: /^Join · / }).click();
    await page.getByRole('dialog', { name: 'Get your spot' }).getByRole('button', { name: /^Pay / }).click();
    await page.locator('.ticketcode').waitFor();
    await v.go('/tickets');
    const ticket = page.locator('.ticket').first();
    await ticket.waitFor();
    await page.waitForFunction(() => document.querySelector('.ticket img.ticket__qr')?.complete);
    await noToasts(page);
    // A sheet of A4 inside its margins, as a browser lays the page out for the printer.
    await page.setViewportSize({ width: 703, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    try {
      await page.waitForTimeout(250);
      const paper = await page.evaluate(() => {
        const shown = (selector) => [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility({ checkVisibilityCSS: true })).length;
        const ticket = document.querySelector('.ticket');
        const frame = ticket.getBoundingClientRect();
        const code = ticket.querySelector('.ticket__code');
        const qr = ticket.querySelector('img.ticket__qr');
        const inside = (el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
        };
        const colours = new Set();
        const walker = document.createTreeWalker(ticket, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent.trim() && node.parentElement.checkVisibility({ checkVisibilityCSS: true })) colours.add(getComputedStyle(node.parentElement).color);
        }
        return {
          sheet: [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor],
          galaxy: getComputedStyle(document.body, '::before').display,
          bars: shown('.topbar, .tabbar, .toast'),
          toPress: shown('.btn, button.link, .iconbtn'),
          wide: document.documentElement.scrollWidth - innerWidth,
          frame: [frame.left, frame.right],
          code: code.textContent,
          codeInside: inside(code),
          qr: { whole: qr.complete && qr.naturalWidth >= 200, inside: inside(qr), width: qr.getBoundingClientRect().width, height: qr.getBoundingClientRect().height, sharp: getComputedStyle(qr).imageRendering },
          stub: getComputedStyle(ticket.querySelector('.ticket__stub')).backgroundImage,
          colours: [...colours],
        };
      });
      check(paper.sheet.every((colour) => colour === 'rgb(255, 255, 255)') && paper.galaxy === 'none', `the sheet should be white with no galaxy on it; the page is ${paper.sheet.join(' on ')} and the galaxy is ${paper.galaxy === 'none' ? 'gone' : 'still there'}`);
      check(paper.bars === 0 && paper.toPress === 0, `a printed page should show no bars and nothing to press, it shows ${paper.bars} bars or messages and ${paper.toPress} buttons`);
      check(paper.wide <= 1 && paper.frame[0] >= 0 && paper.frame[1] <= 704, `the ticket should fit the sheet, it runs from ${Math.round(paper.frame[0])} to ${Math.round(paper.frame[1])} of 703 px`);
      check(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(paper.code) && paper.codeInside, `the ticket should show its whole code, it shows "${paper.code}"${paper.codeInside ? '' : ', cut off by its frame'}`);
      check(paper.qr.whole && paper.qr.inside && paper.qr.width >= 110 && Math.abs(paper.qr.width - paper.qr.height) < 1 && paper.qr.sharp === 'pixelated', `the code to scan should be whole, square and sharp on paper: ${JSON.stringify(paper.qr)}`);
      check(paper.stub === 'none', `nothing should lie behind the code but paper, there is ${paper.stub}`);
      const pale = paper.colours.filter((colour) => contrast(colour.match(/[\d.]+/g).slice(0, 3).map(Number), WHITE) < 4.5);
      check(pale.length === 0, `every word of a printed ticket should be dark on white, some are ${pale.join(', ')}`);
      // And as the eye gets it: around the code the sheet is white and the code all but black.
      const box = await ticket.locator('.ticket__code').boundingBox();
      const shot = await pixelsOf(page, { x: Math.floor(box.x) - 4, y: Math.floor(box.y) - 4, width: Math.ceil(box.width) + 8, height: Math.ceil(box.height) + 8 });
      let darkest = WHITE;
      for (let y = 0; y < shot.height; y++) for (let x = 0; x < shot.width; x++) if (luminance(shot.at(x, y)) < luminance(darkest)) darkest = shot.at(x, y);
      check(contrast(shot.at(0, 0), WHITE) < 1.05 && contrast(darkest, WHITE) >= 15, `the printed code should be all but black on white, it is rgb(${darkest}) on rgb(${shot.at(0, 0)})`);
    } finally {
      await page.emulateMedia({ media: null });
      await page.setViewportSize(size.viewport);
    }
  });

  await step('access: a link of a few words answers a press 24 pixels high at the least, and nothing moves for it', page, async () => {
    await v.go('/tickets');
    const link = page.locator('.ticket .link').first();
    await link.waitFor();
    await noToasts(page);
    await link.scrollIntoViewIfNeeded();
    const reach = await link.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const answers = (y) => el.contains(document.elementFromPoint(box.left + box.width / 2, y));
      let [top, bottom] = [box.top, box.bottom];
      while (top > 0 && answers(top - 1)) top -= 1;
      while (bottom < innerHeight && answers(bottom)) bottom += 1;
      return { letters: box.height, answers: bottom - top };
    });
    check(reach.answers >= 24, `a link ${Math.round(reach.letters)} px high should answer a press over 24 px of height, it answers over ${Math.round(reach.answers)}`);
    check(reach.letters < 24, `the link itself should have stayed as high as its letters, it is ${Math.round(reach.letters)} px high`);
  });

  await step('access: on paper the door list is a list to tick off: a line for each guest, a box for whoever has not come', page, async () => {
    await v.become('Maya');
    await page.getByRole('button', { name: 'Demo guide' }).click();
    await page.getByRole('dialog', { name: 'Demo guide' }).getByRole('button', { name: /Open her door list/ }).click();
    await page.locator('.door li').first().waitFor();
    // One guest has come, the others have not.
    if ((await page.locator('.door .checkbtn.is-on').count()) === 0) await page.locator('.door .checkbtn').first().click();
    await page.locator('.door .checkbtn.is-on').first().waitFor();
    await noToasts(page);
    await page.setViewportSize({ width: 703, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    try {
      await page.waitForTimeout(250);
      const paper = await page.evaluate(() => {
        const shown = (selector) => [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility({ checkVisibilityCSS: true })).length;
        const rows = [...document.querySelectorAll('.door li')].map((row) => {
          const style = getComputedStyle(row);
          const mark = row.querySelector('.checkbtn');
          const box = getComputedStyle(mark, '::after');
          return {
            name: row.querySelector('strong').textContent,
            nameColour: getComputedStyle(row.querySelector('strong')).color,
            card: style.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderRadius) > 0,
            line: parseFloat(style.borderBottomWidth) > 0,
            came: mark.classList.contains('is-on'),
            words: parseFloat(getComputedStyle(mark).fontSize) > 0 ? mark.textContent.trim() : '',
            box: box.content !== 'none' && parseFloat(box.width) >= 16 && parseFloat(box.borderTopWidth) >= 1,
            filled: getComputedStyle(mark).backgroundColor !== 'rgba(0, 0, 0, 0)',
          };
        });
        return { rows, tools: shown('.pagebar, .checkin, .listtools, .topbar, .tabbar, .btn'), title: getComputedStyle(document.querySelector('.pagetitle')).color, wide: document.documentElement.scrollWidth - innerWidth };
      });
      const dark = (colour) => contrast(colour.match(/[\d.]+/g).slice(0, 3).map(Number), WHITE) >= 7;
      check(paper.tools === 0, `the printed door list should leave the bars, the fields and the buttons away, ${paper.tools} are still there`);
      check(paper.wide <= 1, `the printed door list is ${paper.wide} px wider than its sheet`);
      check(dark(paper.title) && paper.rows.every((row) => dark(row.nameColour)), 'the title and the names of a printed door list should be dark on white');
      check(paper.rows.length >= 2 && paper.rows.every((row) => row.line && !row.card && !row.filled), `every guest should have a plain line of the list: ${JSON.stringify(paper.rows.find((row) => !row.line || row.card || row.filled))}`);
      const came = paper.rows.filter((row) => row.came);
      const toCome = paper.rows.filter((row) => !row.came);
      check(came.length >= 1 && came.every((row) => /^In · /.test(row.words) && !row.box), `whoever has come should be marked with the time: ${JSON.stringify(came)}`);
      check(toCome.length >= 1 && toCome.every((row) => row.box && row.words === ''), `whoever has not come should have an empty box to tick and no button's words: ${JSON.stringify(toCome.find((row) => !row.box || row.words))}`);
    } finally {
      await page.emulateMedia({ media: null });
      await page.setViewportSize(size.viewport);
    }
  });

  await step('access: a change is kept when the page is loaded anew before storage has answered the save', page, async () => {
    const who = () => page.evaluate(async () => (await window.otsDemo.ask('/me')).user?.displayName ?? 'nobody');
    const hold = () =>
      page.evaluate(() => {
        sessionStorage.setItem('ots-check:hold-storage', '1');
        window.otsHeldSaves = 0;
      });
    const letGo = () => page.evaluate(() => sessionStorage.removeItem('ots-check:hold-storage'));
    await v.go('/tickets');
    await v.become('Maya');
    // Maya is saved: wait until that save is through, so that what is held next is the save of the change.
    await page.waitForTimeout(1500);
    await hold();
    try {
      await v.become('Demo');
      // The save has set out and storage keeps it waiting: this is the moment a reload used to lose the change in.
      await page.waitForFunction(() => window.otsHeldSaves > 0);
      await page.reload();
    } finally {
      await letGo();
    }
    await page.locator('.topbar__me').waitFor();
    check((await who()) === 'Demo', `after the reload the visitor should still be Demo, as chosen a moment before it; the visitor is ${await who()}`);

    // And with two changes: the save of the first is still kept waiting when the second is made and its own quiet
    // moment has passed. A second save that set out behind the first stood between it and the save of the closing
    // page, which called off only the newer of the two and waited behind the older one until the page was gone.
    await page.waitForTimeout(1500);
    await hold();
    try {
      await v.become('Lia');
      await page.waitForFunction(() => window.otsHeldSaves > 0);
      await v.become('Maya');
      await page.waitForTimeout(700);
      await page.reload();
    } finally {
      await letGo();
    }
    await page.locator('.topbar__me').waitFor();
    check((await who()) === 'Maya', `after two changes and a reload the visitor should be Maya, the later of the two; the visitor is ${await who()}`);
  });

  await context.close();
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const size of SIZES) await demoVisit(browser, size);
    for (const size of SIZES) await accessVisit(browser, size);
    for (const size of SIZES) await waitingVisit(browser, size);
    for (const size of SIZES) for (const zone of READERS) await timesVisit(browser, size, zone);
    if (serverUrl) await serverVisit(browser);
    else console.log('  skip  what the app sends over the network (give the address of a real server as the second argument)');
  } finally {
    await browser.close();
  }
  for (const problem of problems) console.log(`  FAIL  ${problem}`);
  if (failed || problems.length) {
    console.log('\nThe interface has problems.');
    process.exit(1);
  }
  console.log('\nThe interface checks out.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
