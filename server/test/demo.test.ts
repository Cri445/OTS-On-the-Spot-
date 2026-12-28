import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATEGORY_IDS, VIBE_IDS } from '../../shared/catalog';
import { loadConfig, type Config } from '../config';
import { ensureDemoData, type DemoDataOptions } from '../demo';
import { DEMO_PLACES, PLACES_REACH_KM, SAMPLE_IDS, type SamplePlace } from '../demo-places';
import type { PaymentProvider } from '../payments';
import { HOUR, inOneCurrency, revenueIn, startTestApp, type Client, type TestApp } from './helpers';

const PAY = { paymentMethod: 'demo_card_ok' };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const STRICT_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const PERSONA_IDS = ['you', 'host', 'friend', 'friend2', 'teen'];

/**
 * Run a test against a fresh server and database. Unless `seed` is false the
 * demo data is put in first, the way a server start does it.
 */
function scenario(name: string, fn: (t: TestApp) => Promise<void>, config: Partial<Config> = {}, seed: DemoDataOptions | false = {}) {
  test(name, async () => {
    const t = await startTestApp(config);
    try {
      if (seed) await ensureDemoData(t.ctx, seed);
      await fn(t);
    } finally {
      t.close();
    }
  });
}

/** A browser that has stepped into one of the demo personas. */
async function as(t: TestApp, persona: string): Promise<Client> {
  const c = t.anonymous();
  const res = await c.post('/demo/login-as', { persona });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  c.id = res.body.user.id;
  return c;
}

const activities = async (c: Client): Promise<any[]> => (await c.get('/activities')).body.activities;
const sum = (numbers: number[]): number => numbers.reduce((a, b) => a + b, 0);
const count = (t: TestApp, sql: string): number => t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`)!.n;
const imageId = (url: string): string => url.split('/').pop()!;

interface Point {
  lat: number;
  lng: number;
}
const km = (a: Point, b: Point): number => Math.hypot((a.lat - b.lat) * 111.32, (a.lng - b.lng) * 111.32 * Math.cos((a.lat * Math.PI) / 180));
/** The same box the server looks in when it asks "are there samples around here?". */
const around = (p: Point) => (a: Point) => Math.abs(a.lat - p.lat) < 0.04 && Math.abs(a.lng - p.lng) < 0.06;
/** The shortest distance between any two of these points, in km. */
const closestPair = (points: Point[]): number => Math.min(...points.flatMap((a, i) => points.slice(i + 1).map((b) => km(a, b))));
/** The places of a demo city, in the order of SAMPLE_IDS. */
const placesOf = (cityId: string): SamplePlace[] => SAMPLE_IDS.map((id) => DEMO_PLACES[cityId]![id]);
/** An address with the numbers taken out that belong to a name: "East 9th Street", "Pier 25". What is left would be a house number. */
const withoutNamedNumbers = (address: string): string => address.replace(/\b\d+(st|nd|rd|th)\b/g, '').replace(/\bPier \d+\b/g, '');
/** How far the map moves the pin of a hidden address, at most, in km. */
const HIDDEN_SHIFT_KM = 0.35;
/** The samples at somebody's home or in a courtyard: their exact spot is for guests only. */
const HIDDEN_SAMPLES = ['Open-air techno in the courtyard', 'Pasta-making dinner at mine', 'Rooftop house party — need 15 more!'];

// ---------------------------------------------------------------- personas

scenario('personas: five ready-made people a visitor can become with one tap', async (t) => {
  const visitor = t.anonymous();
  const personas = (await visitor.get('/config')).body.demoPersonas;
  assert.deepEqual(personas.map((p: any) => p.id), PERSONA_IDS);
  assert.deepEqual(personas.map((p: any) => p.name), ['Demo', 'Maya', 'Sam', 'Lia', 'Tim']);
  for (const p of personas) {
    assert.ok(p.blurb.length > 20 && p.blurb.length < 100 && !p.blurb.includes('\n'), `one short line: ${p.blurb}`);
    assert.equal((await visitor.download(p.avatarUrl)).type, 'image/svg+xml');
  }

  const res = await visitor.post('/demo/login-as', { persona: 'host' });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ['user'], 'the same answer as a normal login');
  assert.deepEqual(
    { name: res.body.user.displayName, email: res.body.user.email, verified: res.body.user.verified, admin: res.body.user.isAdmin, twoStep: res.body.user.twoFactorEnabled },
    { name: 'Maya', email: 'maya@ots.app', verified: true, admin: false, twoStep: false },
  );
  assert.deepEqual((await visitor.get('/me')).body.user, res.body.user, 'and the same kind of session');

  // Stepping into someone else replaces the session.
  assert.equal((await visitor.post('/demo/login-as', { persona: 'friend2' })).body.user.displayName, 'Lia');
  const lia = (await visitor.get('/me')).body.user;
  assert.deepEqual({ verified: lia.verified, legalName: lia.legalName }, { verified: false, legalName: null }, 'Lia has not verified her ID');

  const you = (await visitor.post('/demo/login-as', { persona: 'you' })).body.user;
  assert.deepEqual({ email: you.email, verified: you.verified, admin: you.isAdmin }, { email: 'demo@ots.app', verified: true, admin: true });

  // Personas count as ordinary members in the platform's figures; sample hosts and guests do not.
  const stats = (await visitor.get('/admin/stats')).body.stats;
  assert.deepEqual({ users: stats.users, verified: stats.verifiedUsers }, { users: 5, verified: 4 });
  assert.equal(new Set(t.ctx.db.all<{ display_name: string }>('SELECT display_name FROM users').map((u) => u.display_name)).size, count(t, 'users'), 'no two people share a name');

  // Only the Demo account also has a password. The others cannot be logged into the ordinary way.
  assert.equal((await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'demo1234' })).status, 200);
  for (const password of ['!', '', 'demo1234']) {
    assert.equal((await t.anonymous().post('/auth/login', { email: 'maya@ots.app', password })).status, 401);
  }
});

scenario('personas: an unknown one is refused', async (t) => {
  const visitor = t.anonymous();
  for (const body of [{ persona: 'boss' }, { persona: '' }, { persona: 7 }, {}]) {
    const res = await visitor.post('/demo/login-as', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, 'validation');
  }
  assert.equal((await visitor.get('/me')).body.user, null);
});

scenario('personas: Tim is 16 — let in at 16+, turned away at 18+', async (t) => {
  const tim = await as(t, 'teen');
  const list = await activities(tim);
  assert.deepEqual([...new Set(list.map((a) => a.minAge).filter(Boolean))].sort(), [16, 18, 21], 'the samples show all the usual age limits');

  const adultsOnly = list.find((a) => a.minAge === 18);
  assert.equal((await tim.get(`/activities/${adultsOnly.id}`)).body.activity.viewer.tooYoung, true);
  const refused = await tim.post(`/activities/${adultsOnly.id}/join`, PAY);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, 'too_young');
  assert.equal((await tim.post(`/activities/${list.find((a) => a.minAge === 21).id}/join`, PAY)).body.error.code, 'too_young');

  for (const sixteenUp of list.filter((a) => a.minAge === 16)) {
    assert.equal((await tim.get(`/activities/${sixteenUp.id}`)).body.activity.viewer.tooYoung, false);
    const joined = await tim.post(`/activities/${sixteenUp.id}/join`, PAY);
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.ok(joined.body.activity.viewer.ticket);
  }
});

scenario('personas: the teenager is never younger than the platform allows', async (t) => {
  const teen = (await t.anonymous().get('/config')).body.demoPersonas.find((p: any) => p.id === 'teen');
  assert.match(teen.blurb, /\b18\b/);
  const tim = await as(t, 'teen');
  const list = await activities(tim);
  assert.equal((await tim.post(`/activities/${list.find((a) => a.minAge === 18).id}/join`, PAY)).status, 201);
  assert.equal((await tim.post(`/activities/${list.find((a) => a.minAge === 21).id}/join`, PAY)).body.error.code, 'too_young');
}, { minAccountAge: 18 });

scenario('personas: Lia has no verified ID, so ID-only doors stay shut', async (t) => {
  const lia = await as(t, 'friend2');
  const list = await activities(lia);
  const idOnly = list.find((a) => a.security === 'verified' && a.minAge === null);
  const refused = await lia.post(`/activities/${idOnly.id}/join`, PAY);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, 'id_required');
  assert.equal((await lia.post(`/activities/${list.find((a) => a.security === 'open' && a.priceCents === 0).id}/join`)).status, 201);

  // In a group she is the one holding everybody up.
  const code = (await lia.post(`/activities/${idOnly.id}/groups`)).body.code;
  const group = (await lia.post(`/demo/groups/${code}/friends`)).body.group;
  assert.deepEqual(group.blockers, ['Lia: needs to verify ID.']);
});

scenario('personas: none of the shared logins can be locked behind two-step login', async (t) => {
  for (const id of PERSONA_IDS) {
    const res = await (await as(t, id)).post('/me/2fa/setup', { password: 'demo1234' });
    assert.equal(res.status, 403, id);
    assert.equal(res.body.error.code, 'demo_account');
  }
  assert.equal((await (await t.person('Ana')).post('/me/2fa/setup', { password: 'correct horse' })).status, 200, 'accounts of one\'s own still can');
});

scenario("personas: an account someone made under a persona's address stays theirs", async (t) => {
  const realSam = t.anonymous();
  await realSam.post('/auth/register', { email: 'sam@ots.app', password: 'my own secret', displayName: 'Real Sam', ageConfirmed: true });
  await ensureDemoData(t.ctx);

  const personas = (await t.anonymous().get('/config')).body.demoPersonas;
  assert.deepEqual(personas.map((p: any) => p.id), ['you', 'host', 'friend2', 'teen']);
  const res = await t.anonymous().post('/demo/login-as', { persona: 'friend' });
  assert.equal(res.status, 404);
  assert.equal((await realSam.post('/me/2fa/setup', { password: 'my own secret' })).status, 200, 'and it can be protected like any other');
}, {}, false);

scenario('personas: a database from before they existed is brought up to date, pictures included', async (t) => {
  // As an earlier version left it: a Demo account and sample people — one of them called Maya — with neither picture nor bio.
  const early = await t.anonymous().post('/auth/register', { email: 'demo@ots.app', password: 'demo1234', displayName: 'Demo', ageConfirmed: true, adminSetupCode: 'first-run' });
  assert.equal(early.status, 201, JSON.stringify(early.body));
  for (const name of ['Jonas', 'Maya']) {
    t.ctx.db.run(`INSERT INTO users (email, password_hash, display_name, avatar_color, is_demo, created_at) VALUES (?, '!', ?, '#0e9aa7', 1, ?)`, `${name.toLowerCase()}@demo.ots.app`, name, t.ctx.now().toISOString());
  }
  await ensureDemoData(t.ctx);

  const you = async () => (await t.anonymous().get('/config')).body.demoPersonas.find((p: any) => p.id === 'you');
  assert.ok((await you()).avatarUrl, 'the Demo account gets a picture as the other personas arrive');
  const jonas = t.ctx.db.all<{ bio: string; avatar_image: string | null }>(`SELECT bio, avatar_image FROM users WHERE email = 'jonas@demo.ots.app'`);
  assert.ok(jonas.length === 1 && jonas[0].bio && jonas[0].avatar_image, 'the same sample host, now with a picture and a bio');
  assert.equal(count(t, "users WHERE display_name = 'Maya'"), 1, 'only the persona is called Maya now');
  assert.equal((await (await as(t, 'host')).get('/hosting')).body.activities.length, 3);

  // A persona is put back the way it is defined at every start: take the Demo account's picture off, and the next start brings it back.
  const demo = await as(t, 'you');
  assert.equal((await demo.delete('/me/avatar')).body.user.avatarUrl, null);
  await ensureDemoData(t.ctx);
  assert.equal((await demo.get('/me')).body.user.avatarUrl, (await you()).avatarUrl);
}, { adminSetupCode: 'first-run' }, false);

// -------------------------------------------------------------------- host

scenario('host persona: Maya runs three activities with sold tickets, guests at the door and pending earnings', async (t) => {
  const maya = await as(t, 'host');
  const hosting = (await maya.get('/hosting')).body.activities;
  assert.equal(hosting.length, 3);
  assert.ok(hosting.every((a: any) => a.sold > 0 && a.coverUrl));
  assert.deepEqual(hosting.map((a: any) => a.vibe).sort(), ['active', 'calm', 'lively']);

  const party = hosting.find((a: any) => a.category === 'party');
  assert.deepEqual(
    { featured: party.featured, security: party.security, minAge: party.minAge, hidden: (await maya.get(`/activities/${party.id}`)).body.activity.hideExact },
    { featured: true, security: 'verified', minAge: 18, hidden: true },
  );
  const doorList = (await maya.get(`/activities/${party.id}/attendees`)).body.attendees;
  assert.equal(doorList.length, party.sold);
  assert.ok(doorList.every((g: any) => g.verified && g.legalName && g.avatarUrl && g.priceCents === party.priceCents), 'ID-only: every guest is known by name');
  assert.equal(doorList.filter((g: any) => g.checkedInAt).length, 2, 'a couple of guests are already ticked off');
  assert.equal(party.checkedIn, 2);
  assert.ok(sum(hosting.map((a: any) => a.checkedIn)) >= 4);

  // The tickets are real sales: her earnings are pending until the activities are over...
  const net = sum(hosting.map((a: any) => a.netCents));
  const gross = sum(hosting.map((a: any) => a.grossCents));
  const wallet = inOneCurrency((await maya.get('/wallet')).body.wallet);
  assert.ok(net > 0);
  assert.deepEqual({ pending: wallet.pendingCents, available: wallet.availableCents, earned: wallet.earnedCents }, { pending: net, available: 0, earned: net });
  assert.ok(wallet.entries.some((e: any) => e.kind === 'earning') && wallet.entries.some((e: any) => e.kind === 'listing_fee'));

  // ...and the platform has its cut and its listing fees.
  const admin = await as(t, 'you');
  const stats = revenueIn((await admin.get('/admin/stats')).body.stats);
  assert.equal(stats.commissionCents, gross - net);
  assert.equal(stats.commissionCents, Math.round(gross * 0.05));
  assert.equal(stats.listingFeesCents, sum(hosting.map((a: any) => (a.featured ? 200 : 100))));
  assert.deepEqual({ volume: stats.ticketVolumeCents, sold: stats.ticketsSold, activities: stats.activities }, { volume: gross, sold: sum(hosting.map((a: any) => a.sold)), activities: 3 });

  // Calling the party off refunds every guest, which takes the earnings and the commission back out.
  assert.equal((await maya.post(`/activities/${party.id}/cancel`)).status, 200);
  assert.equal(inOneCurrency((await maya.get('/wallet')).body.wallet).pendingCents, net - party.netCents);
  assert.equal(revenueIn((await admin.get('/admin/stats')).body.stats).commissionCents, gross - net - (party.grossCents - party.netCents));
});

scenario('host persona: where the demo card is not accepted, her door lists are filled all the same', async (t) => {
  const noDemoCards: PaymentProvider = {
    name: 'strict',
    methods: () => [],
    authorize: async () => ({ ok: false, message: 'Unknown card.' }),
    capture: async () => {},
    void: async () => {},
    refund: async () => {},
  };
  t.ctx.payments = noDemoCards;
  await ensureDemoData(t.ctx);

  const maya = await as(t, 'host');
  const hosting = (await maya.get('/hosting')).body.activities;
  assert.ok(hosting.length === 3 && hosting.every((a: any) => a.sold > 0));
  assert.equal(inOneCurrency((await maya.get('/wallet')).body.wallet).pendingCents, sum(hosting.map((a: any) => a.netCents)));
  assert.equal(count(t, 'payments'), 0);
}, {}, false);

// ----------------------------------------------------------------- samples

scenario('samples: the home map shows every kind of activity', async (t) => {
  const list = await activities(t.anonymous());
  assert.ok(list.length >= 20, `${list.length} sample activities`);
  assert.equal(new Set(list.map((a) => a.title)).size, list.length);
  assert.deepEqual([...new Set(list.map((a) => a.category))].sort(), [...CATEGORY_IDS].sort());
  assert.deepEqual([...new Set(list.map((a) => a.vibe))].sort(), [...VIBE_IDS].sort());

  const some = (what: string, test: (a: any) => boolean) => assert.ok(list.some(test), `at least one sample is ${what}`);
  some('free', (a) => a.priceCents === 0);
  some('paid', (a) => a.priceCents > 0);
  some('open to anyone', (a) => a.security === 'open');
  some('ID-only without an age limit', (a) => a.security === 'verified' && a.minAge === null);
  some('at a hidden address', (a) => a.approximate && a.address === null);
  some('already under way', (a) => Date.parse(a.startsAt) <= t.ctx.now().getTime());
  some('starting within the hour', (a) => Date.parse(a.startsAt) > t.ctx.now().getTime() && Date.parse(a.startsAt) <= t.ctx.now().getTime() + HOUR);
  some('half full', (a) => a.spotsLeft < a.capacity);
  assert.ok(list.filter((a) => a.featured).length >= 2);
  assert.ok(list.every((a) => a.spotsLeft >= 1), 'nothing is sold out before the visitor arrives');
  for (const name of ['scooter', 'yoga', 'kayak', 'street-food', 'cinema']) some(`about ${name}`, (a) => a.title.toLowerCase().includes(name));

  // The host persona's stand-in takes over where she does not host.
  assert.equal(list.filter((a) => a.host.displayName === 'Maya').length, 3);
  assert.ok(!list.some((a) => a.host.displayName === 'Nico'));
});

test('places: every sample has a real place of its own in every demo city', () => {
  const cities = loadConfig({}).demoCities;
  // The street map that comes with the app for use without a connection covers this much around each centre, and no more.
  assert.equal(PLACES_REACH_KM, 3.5);
  assert.deepEqual(Object.keys(DEMO_PLACES).sort(), cities.map((c) => c.id).sort(), 'a set of places for every demo city, and for nowhere else');
  for (const city of cities) {
    assert.deepEqual(Object.keys(DEMO_PLACES[city.id]!).sort(), [...SAMPLE_IDS].sort(), `${city.name}: one place for each sample`);
    const places = placesOf(city.id);
    for (const place of places) {
      assert.ok(km(place, city) <= PLACES_REACH_KM, `${city.name}: "${place.address}" is ${km(place, city).toFixed(2)} km from the centre`);
      assert.ok(place.address.length >= 8 && place.address.length <= 80 && place.address === place.address.trim(), `a short address line: "${place.address}"`);
      assert.ok(!/demo|sample/i.test(place.address), `a real place needs no label: "${place.address}"`);
      assert.ok(!/\d/.test(withoutNamedNumbers(place.address)), `no house number: "${place.address}"`);
    }
    assert.equal(new Set(places.map((p) => p.address)).size, places.length, `${city.name}: no two samples share an address`);
    const closest = closestPair(places);
    assert.ok(closest >= 0.25, `${city.name}: no two places are closer than 250 m (closest: ${(closest * 1000).toFixed(0)} m)`);
  }
  // The same sample is somewhere else in every city, under another address.
  for (const id of SAMPLE_IDS) {
    const everywhere = cities.map((c) => DEMO_PLACES[c.id]![id]);
    assert.equal(new Set(everywhere.map((p) => p.address)).size, cities.length, `${id}: a different address in each city`);
    assert.ok(closestPair(everywhere) > 100, `${id}: a different spot in each city`);
  }
});

scenario('cities: with allCities every demo city gets the full set, each sample at its real place', async (t) => {
  const config = (await t.anonymous().get('/config')).body;
  assert.deepEqual(config.demoCities.map((c: any) => [c.id, c.name]), [['new-york', 'New York'], ['zurich', 'Zürich'], ['berlin', 'Berlin'], ['london', 'London']]);
  assert.deepEqual({ lat: config.demoCities[0].lat, lng: config.demoCities[0].lng }, { lat: config.mapCenter.lat, lng: config.mapCenter.lng }, 'the map opens on the first city');

  const list = await activities(t.anonymous());
  assert.equal(list.length, 4 * SAMPLE_IDS.length);
  // Exact positions and addresses, as a host sees them: hidden addresses are shown shifted to everybody else.
  const rows = t.ctx.db.all<Point & { title: string; address: string; hidden: number }>('SELECT title, lat, lng, address, hide_exact AS hidden FROM activities');
  const titles = new Set(rows.map((r) => r.title));
  assert.equal(titles.size, SAMPLE_IDS.length);
  for (const city of config.demoCities) {
    const shown = list.filter(around(city));
    assert.equal(shown.length, SAMPLE_IDS.length, `${city.name} has the full set`);
    const here = rows.filter(around(city));
    assert.deepEqual(new Set(here.map((r) => r.title)), titles, `${city.name}: every sample once`);
    const spot = (p: Point & { address: string }) => `${p.lat},${p.lng} ${p.address}`;
    assert.deepEqual(here.map(spot).sort(), placesOf(city.id).map(spot).sort(), `${city.name}: each at a place from the list`);
    assert.deepEqual(here.filter((r) => r.hidden).map((r) => r.title).sort(), HIDDEN_SAMPLES, `${city.name}: the homes and the courtyard keep their exact spot for their guests`);

    // Strangers see a hidden address shifted. Even then no two pins of a city end up on top of each other,
    // because the places around a hidden one keep their distance.
    for (const a of here.filter((r) => r.hidden)) {
      for (const b of here.filter((r) => r !== a)) {
        const room = 0.25 + (b.hidden ? 2 : 1) * HIDDEN_SHIFT_KM;
        assert.ok(km(a, b) >= room, `${city.name}: "${a.title}" is hidden and needs ${room * 1000} m to "${b.title}", has ${(km(a, b) * 1000).toFixed(0)} m`);
      }
    }
    assert.ok(closestPair(shown) >= 0.25, `${city.name}: no two pins on the map are closer than 250 m`);
    assert.ok(shown.every((p) => km(p, city) < PLACES_REACH_KM + HIDDEN_SHIFT_KM), `${city.name}: every pin is in the city`);

    // The city tells the map which stretch to show for all of its pins to be on it: wherever a hidden pin was
    // shifted to, it is inside, and the stretch is no larger than the pins could need.
    const area = city.area;
    assert.ok(area, `${city.name}: says which stretch of map holds its samples`);
    for (const p of shown) {
      assert.ok(p.lat >= area.south && p.lat <= area.north && p.lng >= area.west && p.lng <= area.east, `${city.name}: the pin of "${p.title}" is inside the stretch of map the city asks for`);
    }
    const exact = here.map((r) => ({ lat: r.lat, lng: r.lng }));
    const edges = { south: Math.min(...exact.map((p) => p.lat)), north: Math.max(...exact.map((p) => p.lat)), west: Math.min(...exact.map((p) => p.lng)), east: Math.max(...exact.map((p) => p.lng)) };
    const slackKm = Math.max(
      km({ lat: area.south, lng: city.lng }, { lat: edges.south, lng: city.lng }),
      km({ lat: area.north, lng: city.lng }, { lat: edges.north, lng: city.lng }),
      km({ lat: city.lat, lng: area.west }, { lat: city.lat, lng: edges.west }),
      km({ lat: city.lat, lng: area.east }, { lat: city.lat, lng: edges.east }),
    );
    assert.ok(slackKm <= HIDDEN_SHIFT_KM + 0.01, `${city.name}: the stretch is as small as the pins allow (${(slackKm * 1000).toFixed(0)} m to spare at most)`);
  }
  // The same sample under the same title in every city, at a different address each time.
  for (const title of titles) assert.equal(new Set(rows.filter((r) => r.title === title).map((r) => r.address)).size, 4, title);
  assert.equal(list.filter((a) => a.host.displayName === 'Maya').length, 3, 'the host persona hosts in the home city only');
  assert.ok(list.some((a) => a.approximate && a.address === null) && list.some((a) => !a.approximate && a.address), 'private addresses are hidden, public places are named');

  // Starting again adds nothing, neither activities nor pictures.
  const pictures = count(t, 'images');
  await ensureDemoData(t.ctx, { allCities: true });
  assert.equal((await activities(t.anonymous())).length, list.length);
  assert.equal(count(t, 'images'), pictures);
}, {}, { allCities: true });

scenario('cities: without the option only the map centre gets sample activities', async (t) => {
  const list = await activities(t.anonymous());
  assert.ok(list.length >= 20);
  assert.ok(list.every(around(t.ctx.config.mapCenter)));
});

scenario('populate: sample activities can still be dropped anywhere on the map', async (t) => {
  const me = await as(t, 'you');
  const paris = { lat: 48.8566, lng: 2.3522 };
  const commission = t.platform('commission');
  const pictures = count(t, "images WHERE kind = 'avatar'");
  const res = await me.post('/demo/populate', { ...paris, tzOffsetMinutes: -120 });
  assert.equal(res.status, 201);

  const there = (await activities(me)).filter(around(paris));
  assert.equal(there.length, res.body.created);
  assert.ok(there.every((a) => a.coverUrl && a.host.avatarUrl));
  assert.ok(!there.some((a) => a.host.displayName === 'Maya'), 'sample hosts only');
  // Nothing is known about this neighbourhood, and the address line says as much.
  const addresses = t.ctx.db.all<Point & { address: string }>('SELECT lat, lng, address FROM activities').filter(around(paris)).map((a) => a.address);
  assert.deepEqual([...new Set(addresses)], ['Sample meeting point near you']);
  assert.equal(t.platform('commission'), commission, 'their tickets are not revenue');
  assert.equal(count(t, "images WHERE kind = 'avatar'"), pictures, 'the same sample people, not new ones');
  assert.equal((await me.post('/demo/populate', paris)).status, 409, 'not twice in the same place');

  // Once a place has thinned out it can be topped up, and the new pins are not dropped onto the ones still there.
  t.advance(72 * HOUR);
  const old = (await activities(me)).filter(around(paris)).map((a) => a.id);
  assert.ok(old.length > 0 && old.length < 8);
  assert.equal((await me.post('/demo/populate', { ...paris, tzOffsetMinutes: -120 })).status, 201);
  const pins = t.ctx.db.all<Point & { id: number }>(`SELECT id, lat, lng FROM activities WHERE status = 'active' AND ends_at > ?`, t.ctx.now().toISOString()).filter(around(paris));
  const [stillThere, added] = [pins.filter((p) => old.includes(p.id)), pins.filter((p) => !old.includes(p.id))];
  assert.equal(added.length, res.body.created);
  assert.ok(Math.min(...added.flatMap((a) => stillThere.map((b) => km(a, b)))) > 0.05);
});

scenario('populate: in a demo city the samples that are over come back at their real places', async (t) => {
  const me = await as(t, 'you');
  const berlin = t.ctx.config.demoCities.find((c) => c.id === 'berlin')!;
  // Somewhere in Berlin, a good walk from the middle of it.
  const lookingAt = { lat: berlin.lat - 0.012, lng: berlin.lng + 0.015, tzOffsetMinutes: -60 };
  assert.ok(km(lookingAt, berlin) > 1.5 && km(lookingAt, berlin) < PLACES_REACH_KM);
  assert.equal((await me.post('/demo/populate', lookingAt)).status, 409, 'not while the city has its samples');

  t.advance(72 * HOUR);
  const stillOn = (await activities(me)).filter(around(berlin));
  assert.ok(stillOn.length > 0 && stillOn.length < 8);
  const res = await me.post('/demo/populate', lookingAt);
  assert.equal(res.status, 201);
  assert.equal(res.body.created, SAMPLE_IDS.length - stillOn.length, 'only what was missing');

  const now = (await activities(me)).filter(around(berlin));
  assert.equal(now.length, SAMPLE_IDS.length);
  assert.equal(new Set(now.map((a) => a.title)).size, SAMPLE_IDS.length, 'nothing is on the map twice');
  const spots = t.ctx.db.all<Point>(`SELECT lat, lng FROM activities WHERE status = 'active' AND ends_at > ?`, t.ctx.now().toISOString()).filter(around(berlin));
  const key = (p: Point) => `${p.lat},${p.lng}`;
  assert.deepEqual(spots.map(key).sort(), placesOf('berlin').map(key).sort(), 'every sample is at its own place, not scattered around the visitor');
  assert.equal((await me.post('/demo/populate', lookingAt)).status, 409);
}, {}, { allCities: true });

scenario('populate: in a demo city the question is about the whole city, wherever the map is looking', async (t) => {
  const me = await as(t, 'you');
  const berlin = t.ctx.config.demoCities.find((c) => c.id === 'berlin')!;
  // Looking at the north of Berlin: still in the city, with its south off the map.
  const lookingNorth = { lat: berlin.lat + 0.03, lng: berlin.lng, tzOffsetMinutes: -60 };
  assert.ok(km(lookingNorth, berlin) < PLACES_REACH_KM);
  const pins = t.ctx.db.all<Point & { id: number }>('SELECT id, public_lat AS lat, public_lng AS lng FROM activities').filter(around(berlin));
  const inView = pins.filter(around(lookingNorth));
  const offTheMap = pins.length - inView.length;
  assert.ok(inView.length > 7 && offTheMap > 0);
  // All but seven of the samples in view are called off. On its own that view would count as nearly empty.
  for (const pin of inView.slice(7)) t.ctx.db.run(`UPDATE activities SET status = 'cancelled' WHERE id = ?`, pin.id);
  assert.equal((await activities(me)).filter(around(lookingNorth)).length, 7);

  const res = await me.post('/demo/populate', lookingNorth);
  assert.equal(res.status, 409, `the city still has ${7 + offTheMap} samples`);
  assert.equal(res.body.error.code, 'already_populated');
}, {}, { allCities: true });

scenario("refill: what has run out is back at the next start — the host persona's activities first, then everything", async (t) => {
  const maya = await as(t, 'host');
  const earned = inOneCurrency((await maya.get('/wallet')).body.wallet).pendingCents;
  const pictures = count(t, 'images');
  const size = (await activities(maya)).length;

  // Two days on her three are over, while plenty of the others are still to come.
  t.advance(48 * HOUR);
  const left = await activities(maya);
  assert.ok(left.length > 0 && !left.some((a) => a.host.displayName === 'Maya'));
  await ensureDemoData(t.ctx);
  const topped = await activities(maya);
  assert.equal(topped.filter((a) => a.host.displayName === 'Maya').length, 3, 'she always has a door list to show');
  assert.equal(topped.length, left.length + 3);
  assert.equal(new Set(topped.map((a) => a.title)).size, topped.length, 'nothing is on the map twice');
  const hers = topped.filter((a) => a.host.displayName === 'Maya');
  assert.ok(Math.min(...hers.flatMap((a) => left.map((b) => km(a, b)))) > 0.2, 'her new pins keep clear of the ones still on the map');
  const wallet = inOneCurrency((await maya.get('/wallet')).body.wallet);
  assert.deepEqual({ available: wallet.availableCents, pending: wallet.pendingCents }, { available: earned, pending: earned }, 'the old earnings can be paid out, new ones are on the way');
  assert.equal((await maya.post('/wallet/payout')).body.amountCents, earned);

  // A week on everything is over, and the whole set comes back.
  t.advance(8 * 24 * HOUR);
  assert.equal((await activities(maya)).length, 0);
  await ensureDemoData(t.ctx);
  assert.equal((await activities(maya)).length, size);
  assert.equal((await maya.get('/hosting')).body.activities.length, 9, 'three times three by now');
  assert.equal(count(t, 'images'), pictures, 'the drawings are reused, not stored again');

  await ensureDemoData(t.ctx);
  assert.equal((await activities(maya)).length, size, 'and nothing more while it lasts');
});

// ---------------------------------------------------------------- pictures

scenario('pictures: every sample activity and person has one, served so that it can do no harm', async (t) => {
  const visitor = t.anonymous();
  const list = await activities(visitor);
  assert.ok(list.every((a) => a.coverUrl && a.host.avatarUrl));
  assert.equal(count(t, 'users WHERE avatar_image IS NULL'), 0, 'hosts, guests and personas all have a profile picture');
  assert.equal(count(t, "users WHERE is_demo = 1 AND id_verified_at IS NOT NULL AND bio = '' AND id IN (SELECT host_id FROM activities)"), 0, 'hosts have a bio');

  const pictures = new Set<string>(list.flatMap((a) => [a.coverUrl, a.host.avatarUrl]));
  for (const a of list) {
    const photos = (await visitor.get(`/activities/${a.id}`)).body.activity.photos;
    assert.ok(photos.length >= 1 && photos.length <= 3 && photos[0].url === a.coverUrl, a.title);
    for (const p of photos) pictures.add(p.url);
  }
  for (const url of pictures) {
    const picture = await visitor.download(url);
    assert.equal(picture.status, 200);
    // A photograph where one comes with the app, a drawing otherwise.
    assert.ok(picture.type === 'image/webp' || picture.type === 'image/svg+xml', `${picture.type}`);
    assert.equal(picture.headers.get('content-security-policy'), STRICT_POLICY);
    assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
    if (picture.type === 'image/svg+xml') assert.ok(picture.bytes.toString('utf8').includes('<svg'));
    else assert.equal(picture.bytes.subarray(8, 12).toString('latin1'), 'WEBP');
  }
  // Most covers are photographs; a scene without one keeps its drawing.
  const coverTypes = await Promise.all(list.map(async (a) => (await visitor.download(a.coverUrl)).type));
  assert.ok(coverTypes.filter((type) => type === 'image/webp').length >= list.length - 4, 'photograph covers');
  assert.ok(coverTypes.includes('image/svg+xml'), 'a drawn cover where there is no photograph');
  // The demo guests were given their pictures too.
  const guestPictures = t.ctx.db.all<{ mime: string }>(`SELECT i.mime FROM users u JOIN images i ON i.id = u.avatar_image WHERE u.is_demo = 1`);
  assert.ok(guestPictures.length >= 30 && guestPictures.every((p) => p.mime === 'image/svg+xml'));

  // A member's own photo is served under the same lock.
  const ana = await t.person('Ana');
  const upload = await ana.upload('/images', JPEG, 'image/jpeg');
  const photo = await visitor.download(upload.body.url);
  assert.deepEqual(
    [photo.type, photo.headers.get('content-security-policy'), photo.headers.get('x-content-type-options')],
    ['image/jpeg', STRICT_POLICY, 'nosniff'],
  );

  // Drawings only ever come from the app itself: a member cannot upload an SVG, whatever it is labelled as.
  const drawings = count(t, "images WHERE mime = 'image/svg+xml'");
  for (const path of ['/images', '/me/avatar']) {
    for (const label of ['image/svg+xml', 'image/png', 'image/jpeg', 'application/octet-stream']) {
      assert.equal((await ana.upload(path, SVG, label)).status, 415, `${path} as ${label}`);
    }
  }
  assert.equal(count(t, "images WHERE mime = 'image/svg+xml'"), drawings);
});

scenario("venue photos: only what an edit adds has to be the host's own upload", async (t) => {
  const maya = await as(t, 'host');
  const party = (await maya.get('/hosting')).body.activities.find((a: any) => a.category === 'party');
  const drawn: string[] = (await maya.get(`/activities/${party.id}`)).body.activity.photos.map((p: any) => p.id);
  assert.ok(drawn.length >= 1);
  const photosAfter = async (patch: Record<string, unknown>) => {
    const res = await maya.patch(`/activities/${party.id}`, patch);
    return res.status === 200 ? res.body.activity.photos.map((p: any) => p.id) : res.status;
  };

  // She can edit her seeded page: change the words, put her own photo first, shuffle the drawings.
  const own = (await maya.upload('/images', JPEG, 'image/jpeg')).body.id;
  const shuffled = [own, ...[...drawn].reverse()];
  assert.deepEqual(await photosAfter({ title: 'Rooftop party, now with fairy lights', photos: shuffled }), shuffled);

  // What she adds has to be hers: not another member's upload, not the drawing on somebody else's page.
  const sam = await as(t, 'friend');
  const theirs = (await sam.upload('/images', JPEG, 'image/jpeg')).body.id;
  const elsewhere = imageId((await activities(maya)).find((a) => a.host.id !== maya.id).coverUrl);
  assert.equal(await photosAfter({ photos: [...shuffled, theirs] }), 400);
  assert.equal(await photosAfter({ photos: [...shuffled, elsewhere] }), 400);

  // A picture that is already on the page stays, even if it was never her upload...
  t.ctx.db.run('UPDATE images SET owner_id = ? WHERE id = ?', sam.id, drawn[0]);
  assert.deepEqual(await photosAfter({ photos: [drawn[0], own] }), [drawn[0], own]);
  // ...but once she takes it off, putting it back counts as adding it.
  assert.deepEqual(await photosAfter({ photos: [own] }), [own]);
  assert.equal(await photosAfter({ photos: [own, drawn[0]] }), 400);
  assert.equal((await maya.post('/activities', t.activity({ photos: [drawn[0]] }))).status, 400, 'on a new activity every photo is added');
  assert.equal((await maya.post('/activities', t.activity({ photos: [own] }))).status, 201);
});

// ------------------------------------------------------------ party up alone

scenario('party up alone: demo friends join the group and pay their shares', async (t) => {
  const me = await as(t, 'you');
  const party = (await activities(me)).find((a) => a.minAge === 18);
  const code = (await me.post(`/activities/${party.id}/groups`)).body.code;

  assert.equal((await t.anonymous().post(`/demo/groups/${code}/friends`)).status, 401);
  assert.equal((await (await t.person('Rae')).post(`/demo/groups/${code}/friends`)).status, 403, 'only for members of the group');
  assert.equal((await me.post('/demo/groups/NOSUCH/friends')).status, 404);

  const joined = await me.post(`/demo/groups/${code}/friends`);
  assert.equal(joined.status, 200);
  let group = joined.body.group;
  assert.deepEqual(group.members.slice(0, 2).map((m: any) => m.user.displayName), ['Demo', 'Sam']);
  assert.equal(group.members.length, 3, 'Sam and one sample guest came along');
  assert.ok(group.members.every((m: any) => m.user.verified && m.issues.length === 0), 'both are let in wherever an adult with ID is');
  assert.deepEqual(group.blockers, []);

  // Nothing to settle before the spots are held.
  const early = await me.post(`/demo/groups/${code}/settle`);
  assert.deepEqual([early.status, early.body.group.status], [200, 'open']);

  const commission = t.platform('commission');
  await me.post(`/groups/${code}/lock`, { payMode: 'split' });
  assert.equal((await me.post(`/demo/groups/${code}/friends`)).status, 409, 'the group is closed while its spots are held');
  group = (await me.post(`/groups/${code}/pay`, PAY)).body.group;
  assert.deepEqual([group.status, group.members.map((m: any) => m.paid)], ['holding', [true, false, false]]);

  const settled = await me.post(`/demo/groups/${code}/settle`);
  assert.equal(settled.status, 200);
  assert.deepEqual([settled.body.group.status, settled.body.group.members.map((m: any) => m.paid)], ['confirmed', [true, true, true]]);
  assert.equal(t.platform('commission') - commission, 3 * Math.round(party.priceCents * 0.05));

  // Everyone got in together: Sam has his ticket too.
  const samsTickets = (await (await as(t, 'friend')).get('/tickets')).body.tickets;
  assert.deepEqual(samsTickets.map((x: any) => [x.activity.id, x.groupCode, x.status]), [[party.id, code, 'active']]);
  assert.equal((await me.post(`/demo/groups/${code}/friends`)).status, 409);
  assert.equal((await me.post(`/demo/groups/${code}/settle`)).body.group.status, 'confirmed');
});

scenario('party up alone: the helpers bring whoever is free, keep to the group size and leave real members to pay for themselves', async (t) => {
  const sam = await as(t, 'friend');
  const rae = await t.person('Rae', { verified: true });
  const a = (await activities(sam)).find((x) => x.security === 'open' && x.priceCents > 0 && x.spotsLeft >= 8);
  const code = (await sam.post(`/activities/${a.id}/groups`)).body.code;
  await rae.post(`/groups/${code}/join`);

  // Sam is already in, so two sample guests come instead. Any member may ask.
  let group = (await rae.post(`/demo/groups/${code}/friends`)).body.group;
  assert.equal(group.members.length, 4);
  const names = () => group.members.map((m: any) => m.user.displayName);
  assert.equal(new Set(names()).size, 4);
  assert.equal(count(t, `users WHERE is_demo = 1 AND id_verified_at IS NOT NULL AND display_name IN ('${names().join("','")}')`), 2);

  // Groups stop at eight, also for demo friends.
  assert.equal((await sam.post(`/demo/groups/${code}/friends`)).body.group.members.length, 6);
  assert.equal((await sam.post(`/demo/groups/${code}/friends`)).body.group.members.length, 8);
  const full = await sam.post(`/demo/groups/${code}/friends`);
  assert.deepEqual([full.status, full.body.error.code], [409, 'group_full']);

  // Rae asks the demo people to pay: Sam and the guests do, her own share is left to her.
  assert.equal((await sam.post(`/groups/${code}/lock`, { payMode: 'split' })).status, 200);
  group = (await rae.post(`/demo/groups/${code}/settle`)).body.group;
  assert.equal(group.status, 'holding');
  assert.deepEqual(group.members.filter((m: any) => !m.paid).map((m: any) => m.user.displayName), ['Rae']);
  assert.equal(group.viewer.paid, false);
  assert.equal((await rae.post(`/groups/${code}/pay`, PAY)).body.group.status, 'confirmed');
});

// ------------------------------------------------------- outside demo mode

scenario('outside demo mode there are no personas, no demo cities and no demo helpers', async (t) => {
  await ensureDemoData(t.ctx, { allCities: true });
  assert.equal(count(t, 'users') + count(t, 'activities') + count(t, 'images'), 0, 'nothing is seeded');

  const me = await t.person('Me', { verified: true });
  const id = (await me.post('/activities', t.activity())).body.id;
  const friend = await t.person('Friend');
  const code = (await friend.post(`/activities/${id}/groups`)).body.code;
  const helpers: [string, unknown][] = [
    ['/demo/login-as', { persona: 'you' }],
    ['/demo/login-as', {}],
    ['/demo/populate', { lat: 1, lng: 1 }],
    [`/demo/activities/${id}/guests`, {}],
    [`/demo/groups/${code}/friends`, {}],
    [`/demo/groups/${code}/settle`, {}],
  ];
  for (const client of [t.anonymous(), me, friend]) {
    for (const [path, body] of helpers) {
      const res = await client.post(path, body);
      assert.deepEqual([res.status, res.body.error.code], [404, 'not_found'], path);
    }
  }
  const config = (await me.get('/config')).body;
  assert.deepEqual([config.demoMode, config.demoPersonas, config.demoCities], [false, [], []]);
  assert.equal((await me.get('/me')).body.user.displayName, 'Me', 'nobody was logged in as someone else');
}, { demoMode: false }, false);
