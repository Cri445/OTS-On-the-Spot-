import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { insertActivity, LIST_SQL } from '../activities';
import type { UserRow } from '../auth';
import { loadConfig, startupWarnings, type Config } from '../config';
import { Db, MIGRATIONS, SCHEMA } from '../db';
import { ensureDemoData } from '../demo';
import { ageOn } from '../identity';
import { sweepOrphanImages } from '../images';
import type { PaymentProvider } from '../payments';
import { stepAt, totpAt } from '../totp';
import { finishSetup } from '../twofactor';
import { HttpError, type Ctx } from '../util';
import { HOUR, revenueIn, startTestApp, type Client, type TestApp } from './helpers';

/** A browser that has stepped into one of the demo personas. */
async function as(t: TestApp, persona: string): Promise<Client> {
  const c = t.anonymous();
  const res = await c.post('/demo/login-as', { persona });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  c.id = res.body.user.id;
  return c;
}

const count = (t: TestApp, sql: string, ...params: (string | number)[]): number => t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`, ...params)!.n;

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

/**
 * Hand `fn` a database file as the release before this one left it. `fill`
 * puts in what that release could have stored.
 *
 * The file is built from the first schema and only the changes that came
 * before the one these tests are about, which is found by the index it adds.
 * So it does not matter where in the list that change sits, or what is added
 * after it: opening the file with Db applies it and everything later, each for
 * the first time.
 */
function fromPreviousRelease(fill: (previous: DatabaseSync) => void, fn: (path: string) => void): void {
  const ours = MIGRATIONS.findIndex((change) => change.includes('tickets_activity'));
  const earlier = MIGRATIONS.slice(0, ours < 0 ? MIGRATIONS.length : ours);
  const dir = mkdtempSync(join(tmpdir(), 'ots-'));
  const path = join(dir, 'previous.db');
  try {
    const previous = new DatabaseSync(path);
    previous.exec(SCHEMA);
    for (const change of earlier) previous.exec(change);
    previous.exec(`PRAGMA user_version = ${earlier.length + 1}`);
    fill(previous);
    previous.close();
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
  const warned = (env: NodeJS.ProcessEnv, production: boolean) =>
    startupWarnings(loadConfig(env), { production, simulated: { payments: false, identity: false } }).some((w) => w.includes('TRUST_PROXY'));
  assert.equal(warned({}, true), true);
  assert.equal(warned({ TRUST_PROXY: '1' }, true), false);
  assert.equal(warned({}, false), false, 'development is left in peace');
});

// ----------------------------------------------------------- admin addresses

const signUp = (t: TestApp, email: string, adminSetupCode?: string) =>
  t.anonymous().post('/auth/register', { email, password: 'correct horse', displayName: 'Someone', ageConfirmed: true, adminSetupCode });
const accounts = (t: TestApp): number => count(t, 'users');

scenario('admin addresses: signing up with one takes the set-up code', async (t) => {
  for (const attempt of [undefined, '', 'guess', 'first-run ', 'FIRST-RUN']) {
    for (const email of ['boss@example.com', 'Boss@Example.com']) {
      const res = await signUp(t, email, attempt);
      assert.deepEqual([res.status, res.body.error.code, res.body.error.message], [403, 'reserved', 'This address is reserved.'], `${email} with "${attempt}"`);
    }
  }
  assert.equal(accounts(t), 0, 'nothing was created');

  const boss = await signUp(t, 'boss@example.com', 'first-run');
  assert.equal(boss.status, 201);
  assert.equal(boss.body.user.isAdmin, true);

  // Everyone else signs up as before, with or without a code.
  const other = await signUp(t, 'ana@example.com');
  assert.deepEqual([other.status, other.body.user.isAdmin], [201, false]);
  assert.equal((await signUp(t, 'ben@example.com', 'first-run')).body.user.isAdmin, false);
}, { demoMode: false, adminEmails: ['boss@example.com'], adminSetupCode: 'first-run' });

scenario('admin addresses: without a set-up code they cannot be signed up with at all', async (t) => {
  for (const attempt of [undefined, '', 'anything']) assert.equal((await signUp(t, 'boss@example.com', attempt)).status, 403, `"${attempt}"`);
  assert.equal(accounts(t), 0);
}, { demoMode: false, adminEmails: ['boss@example.com'] });

scenario('admin addresses: in demo mode the Demo login is still the admin, and nobody can sign up in its place', async (t) => {
  assert.equal((await signUp(t, 'demo@ots.app')).status, 403);
  await ensureDemoData(t.ctx);
  const demo = t.anonymous();
  assert.equal((await demo.post('/demo/login-as', { persona: 'you' })).body.user.isAdmin, true);
  assert.equal((await demo.get('/admin/stats')).status, 200);
});

// ---------------------------------------------------------- two-step login

const pendingSecret = (t: TestApp, userId: number): string | null => t.ctx.db.get<{ totp_pending: string | null }>('SELECT totp_pending FROM users WHERE id = ?', userId)!.totp_pending;

scenario('two-step login: turning it on takes the password, not just being logged in', async (t) => {
  const ana = await t.person('Ana');

  const without = await ana.post('/me/2fa/setup');
  assert.deepEqual([without.status, without.body.error.message], [400, 'Enter your password.']);
  const wrong = await ana.post('/me/2fa/setup', { password: 'not my password' });
  assert.deepEqual([wrong.status, wrong.body.error.code], [401, 'bad_credentials'], 'never "auth_required": the session itself is fine');
  assert.equal((await ana.get('/me')).body.user.email, 'ana@example.com', 'still logged in');
  assert.equal(pendingSecret(t, ana.id), null, 'nothing was prepared');
  assert.equal((await ana.post('/me/2fa/enable', { code: '123456' })).body.error.code, 'no_setup');

  const right = await ana.post('/me/2fa/setup', { password: 'correct horse' });
  assert.equal(right.status, 200);
  assert.equal(pendingSecret(t, ana.id), right.body.secret);
});

scenario('two-step login: turning it on logs the account out everywhere else', async (t) => {
  const laptop = await t.person('Ana');
  const phone = t.anonymous();
  const elsewhere = t.anonymous();
  for (const c of [phone, elsewhere]) assert.equal((await c.post('/auth/login', { email: 'ana@example.com', password: 'correct horse' })).status, 200);
  const bystander = await t.person('Ben');

  const setup = (await phone.post('/me/2fa/setup', { password: 'correct horse' })).body;
  assert.equal((await laptop.get('/me')).body.user.email, 'ana@example.com', 'nothing ends before it is really on');
  assert.equal((await phone.post('/me/2fa/enable', { code: totpAt(setup.secret, stepAt(t.ctx.now().getTime())) })).status, 200);

  assert.equal((await phone.get('/me')).body.user.twoFactorEnabled, true, 'the browser that turned it on stays logged in');
  assert.equal((await laptop.get('/me')).body.user, null);
  assert.equal((await elsewhere.get('/me')).body.user, null);
  assert.equal((await bystander.get('/me')).body.user.displayName, 'Ben', "other people's sessions are left alone");
});

scenario('two-step login: its routes have a tight rate limit of their own', async (t) => {
  const ana = await t.person('Ana');
  const answers: number[] = [];
  for (let i = 0; i < 43; i++) answers.push((await ana.post('/me/2fa/enable', { code: '000000' })).status);
  assert.deepEqual([answers.filter((s) => s === 409).length, answers.filter((s) => s === 429).length], [40, 3]);
  const limited = await ana.post('/me/2fa/disable', { password: 'guess' });
  assert.deepEqual([limited.status, limited.body.error.code], [429, 'rate_limited'], 'guessing the password there is limited too');
  assert.equal((await ana.post('/me/2fa/setup', { password: 'correct horse' })).status, 429);

  assert.equal((await ana.get('/me/2fa')).status, 200, 'looking at its state is not');
  assert.equal((await ana.post('/auth/logout')).status, 200, 'and logging in and out has its own budget');
}, { rateLimit: true });

test('two-step login: a set-up begun under the release before, with nothing but a session, has to be started again', () => {
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  // Somebody who held Ana's session had a secret prepared for her account, and knows it. No password was asked for then.
  const begun = (previous: DatabaseSync) =>
    previous
      .prepare(`INSERT INTO users (email, password_hash, display_name, avatar_color, totp_pending, created_at) VALUES ('ana@example.com', '!', 'Ana', '#12131a', ?, '2026-05-01T12:00:00.000Z')`)
      .run(secret);
  fromPreviousRelease(begun, (path) => {
    const db = new Db(path);
    const now = new Date('2026-06-01T12:00:00.000Z');
    const ctx = { db, config: loadConfig({}), now: () => now } as Ctx;
    const ana = db.get<UserRow>('SELECT * FROM users')!;
    assert.equal(ana.totp_pending, null, 'the prepared secret is gone');
    // So a code from it no longer switches two-step login on.
    assert.throws(() => finishSetup(ctx, ana, totpAt(secret, stepAt(now.getTime()))), (err: unknown) => err instanceof HttpError && err.code === 'no_setup');
    assert.equal(db.get<UserRow>('SELECT * FROM users')!.totp_enabled_at, null);
    db.close();
  });
});

// ------------------------------------------------------- simulated services

scenario('simulated services: the app is told so whether or not demo mode is on', async (t) => {
  const config = (await t.anonymous().get('/config')).body;
  assert.equal(config.demoMode, false);
  assert.deepEqual(config.simulated, { payments: true, identity: true }, 'switching demo mode off does not make them real');

  // Only a provider that is not the built-in stand-in takes the notice away.
  const cardworks: PaymentProvider = { name: 'cardworks', methods: () => [], authorize: async () => ({ ok: false, message: 'Not in this test.' }), capture: async () => {}, void: async () => {}, refund: async () => {} };
  t.ctx.payments = cardworks;
  assert.deepEqual((await t.anonymous().get('/config')).body.simulated, { payments: false, identity: true });
}, { demoMode: false });

scenario('simulated services: in demo mode the answer is the same', async (t) => {
  const config = (await t.anonymous().get('/config')).body;
  assert.deepEqual([config.demoMode, config.simulated], [true, { payments: true, identity: true }]);
});

test('simulated services: a start without demo mode warns loudly about each stand-in', () => {
  const live = loadConfig({ DEMO_MODE: 'false', TRUST_PROXY: '1' });
  const both = startupWarnings(live, { production: true, simulated: { payments: true, identity: true } });
  assert.equal(both.length, 2);
  assert.match(both[0], /payments are still SIMULATED/);
  assert.match(both[1], /ID checks are still SIMULATED/);
  assert.deepEqual(startupWarnings(live, { production: true, simulated: { payments: false, identity: false } }), [], 'nothing to say once both are real');
  assert.equal(startupWarnings(live, { production: true, simulated: { payments: false, identity: true } }).length, 1);
  // Demo mode announces itself already.
  assert.deepEqual(startupWarnings(loadConfig({ TRUST_PROXY: '1' }), { production: true, simulated: { payments: true, identity: true } }), []);
});

// ------------------------------------------------------------- the listing

const ticketScans = (db: Db): string[] =>
  db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${LIST_SQL}`).map((row) => row.detail).filter((line) => /^SCAN (t|tickets)\b/.test(line));

scenario('listing: counting the tickets of an activity never reads the whole tickets table', async (t) => {
  assert.deepEqual(ticketScans(t.ctx.db), []);
});

test('listing: a database from the release before gets the tickets index when it is opened', () => {
  // As the previous release left it: no index on the tickets of an activity.
  fromPreviousRelease(() => {}, (path) => {
    const db = new Db(path);
    assert.ok(db.all<{ name: string }>(`PRAGMA index_list('tickets')`).some((index) => index.name === 'tickets_activity'));
    assert.deepEqual(ticketScans(db), []);
    db.close();
    new Db(path).close(); // opening it again changes nothing
  });
});

scenario('listing: every filter is applied before the answer is cut off at 500', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const at = (hours: number) => new Date(t.ctx.now().getTime() + hours * HOUR).toISOString();
  const add = (n: number, startsIn: number, over: Record<string, unknown>) =>
    t.ctx.db.tx(() => {
      for (let i = 0; i < n; i++) {
        const input = { ...t.activity({ startsAt: at(startsIn), endsAt: at(startsIn + 2), ...over }), minAge: null, photos: [] };
        insertActivity(t.ctx, host.id, input as unknown as Parameters<typeof insertActivity>[2], false);
      }
    });
  // 500 parties come first in the list. Everything else on the map starts later, so none of it fits under the cut-off.
  add(500, 2, { title: 'Party', category: 'party', vibe: 'lively', tags: ['indoor'], capacity: 2 });
  add(101, 30, { title: 'Match', category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive'], capacity: 12 });
  add(1, 60, { title: 'Fado night in Lisbon', category: 'music', vibe: 'calm', tags: ['indoor', 'live-music'], capacity: 2, lat: 38.71, lng: -9.14 });

  const list = async (query: string): Promise<any[]> => (await t.anonymous().get(`/activities?${query}`)).body.activities;
  const everything = await list('');
  assert.equal(everything.length, 500);
  assert.ok(everything.every((a) => a.title === 'Party'), 'the unfiltered answer is the first 500');

  assert.equal((await list('category=sports')).length, 101);
  assert.equal((await list('vibe=active')).length, 101);
  assert.equal((await list('tags=outdoor,competitive')).length, 101);
  assert.equal((await list('minSpots=5')).length, 101);
  assert.deepEqual((await list('vibe=calm,active&category=music&tags=live-music&minSpots=2')).map((a) => a.title), ['Fado night in Lisbon']);
  // What the map asks for: only the stretch it shows, as south,west,north,east.
  assert.deepEqual((await list('bbox=38.6,-9.3,38.8,-9.0')).map((a) => a.title), ['Fado night in Lisbon']);
  assert.equal((await list('bbox=38.6,-9.3,38.8,-9.0&category=sports')).length, 0);
}, { demoMode: false });

// ------------------------------------------------------------- sample data

scenario('populate: the map takes only so many sample activities', async (t) => {
  await ensureDemoData(t.ctx, { allCities: true });
  const me = await as(t, 'you');
  const upcomingSamples = () => count(t, `activities a JOIN users u ON u.id = a.host_id WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > ?`, t.ctx.now().toISOString());

  let refusal: { status: number; body: any } | undefined;
  for (let i = 0; i < 40 && !refusal; i++) {
    // A fresh place every time, well away from the last one.
    const res = await me.post('/demo/populate', { lat: -40 + i, lng: 100 + i, tzOffsetMinutes: 0 });
    if (res.status !== 201) refusal = res;
  }
  assert.ok(refusal, 'forty more places were all accepted');
  assert.deepEqual([refusal.status, refusal.body.error.code], [409, 'demo_full']);
  assert.ok(upcomingSamples() <= 400, `${upcomingSamples()} sample activities`);
  assert.ok(upcomingSamples() > 300, 'a good dozen places fit before that');

  // Once enough of them are over there is room again.
  t.advance(5 * 24 * HOUR);
  assert.equal((await me.post('/demo/populate', { lat: 10, lng: 10, tzOffsetMinutes: 0 })).status, 201);
});

// ----------------------------------------------------------------- uploads

/** Something that passes for a JPEG and is as large as asked. */
const jpeg = (bytes = 300): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(bytes - 4, 7)]);

async function addPhoto(c: Client, bytes?: number): Promise<string> {
  const res = await c.upload('/images', jpeg(bytes), 'image/jpeg');
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

scenario('uploads: only so many photos may wait for an activity, and a full set of eight still works', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const waiting: string[] = [];
  for (let i = 0; i < 16; i++) waiting.push(await addPhoto(host));
  const refused = await host.upload('/images', jpeg(), 'image/jpeg');
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'too_many']);
  assert.equal(count(t, 'images WHERE owner_id = ?', host.id!), 16, 'the refused one is not kept');

  // Eight of them go on an activity: that is what the host form allows, and it makes room for eight more.
  const made = await host.post('/activities', t.activity({ photos: waiting.slice(0, 8) }));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const shown = async () => (await host.get(`/activities/${made.body.id}`)).body.activity.photos;
  assert.equal((await shown()).length, 8);
  for (let i = 0; i < 8; i++) await addPhoto(host);
  assert.equal((await host.upload('/images', jpeg(), 'image/jpeg')).status, 409);

  // Somebody else is not held up by it, and neither is a profile picture.
  await addPhoto(await t.person('Otto'));
  assert.equal((await host.upload('/me/avatar', jpeg(), 'image/jpeg')).status, 201);

  // Photos nobody used are cleared out after a day, which is the other way to get room back.
  t.advance(25 * HOUR);
  sweepOrphanImages(t.ctx);
  await addPhoto(host);
  assert.equal((await shown()).length, 8, 'the ones on the activity stay');
}, { demoMode: false });

scenario('uploads: the photos of one account have a size budget, and what is on an activity stays put', async (t) => {
  const host = await t.person('Hana', { verified: true });
  const big = 1_490_000;
  const stored = () => t.ctx.db.get<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM images WHERE owner_id = ?`, host.id!)!.n;
  const activities: number[] = [];
  // Four activities with eight large photos each come to just under 48 MB.
  for (let round = 0; round < 4; round++) {
    const photos: string[] = [];
    for (let i = 0; i < 8; i++) photos.push(await addPhoto(host, big));
    const made = await host.post('/activities', t.activity({ title: `Round ${round}`, photos }));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    activities.push(made.body.id);
  }
  await addPhoto(host, big);
  const before = stored();
  const refused = await host.upload('/images', jpeg(big), 'image/jpeg');
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'too_many']);
  assert.equal(stored(), before);
  assert.ok(before <= 50_000_000, `${before} bytes stored`);

  // A photo that still fits is taken, and nothing that was already there is touched.
  await addPhoto(host, 2_000);
  const shown = (await host.get(`/activities/${activities[0]}`)).body.activity.photos;
  assert.equal(shown.length, 8);
  assert.equal((await host.download(shown[7].url)).bytes.length, big);
  // The budget is per account.
  await addPhoto(await t.person('Otto'), big);
}, { demoMode: false });

scenario('uploads: a photo is at most 1.5 MB, a profile picture 1 MB', async (t) => {
  const ana = await t.person('Ana');
  assert.equal((await ana.upload('/images', jpeg(1_500_000), 'image/jpeg')).status, 201);
  assert.equal((await ana.upload('/images', jpeg(1_500_001), 'image/jpeg')).status, 413);
  assert.equal((await ana.upload('/me/avatar', jpeg(1_000_000), 'image/jpeg')).status, 201);
  assert.equal((await ana.upload('/me/avatar', jpeg(1_000_001), 'image/jpeg')).status, 413);
}, { demoMode: false });

scenario('uploads: without a login the picture is not even read', async (t) => {
  // Larger than the reader accepts: had the server read it first, the answer would be "too large".
  for (const path of ['/images', '/me/avatar']) {
    const res = await t.anonymous().upload(path, jpeg(4_500_000), 'image/jpeg');
    assert.deepEqual([res.status, res.body.error.code], [401, 'auth_required'], path);
  }
  const ana = await t.person('Ana');
  assert.equal((await ana.upload('/images', jpeg(3_000_000), 'image/jpeg')).status, 413, 'with a login it is read, and found too large');
  assert.equal(count(t, 'images'), 0);
}, { demoMode: false });

scenario('uploads: sending pictures has a tighter rate limit than the rest', async (t) => {
  const ana = await t.person('Ana');
  const mine = await addPhoto(ana);
  // 60 uploads in five minutes, for photos and profile pictures together, whether they are accepted or not.
  for (let i = 0; i < 39; i++) assert.equal((await ana.upload('/me/avatar', jpeg(), 'image/jpeg')).status, 201);
  for (let i = 0; i < 20; i++) assert.equal((await t.anonymous().upload('/images', jpeg(), 'image/jpeg')).status, 401);
  for (const path of ['/images', '/me/avatar']) {
    const res = await ana.upload(path, jpeg(), 'image/jpeg');
    assert.deepEqual([res.status, res.body.error.code], [429, 'rate_limited'], path);
  }
  // Looking at pictures, taking one off and everything else go on as before.
  assert.equal((await ana.download(`/api/images/${mine}`)).status, 200);
  assert.equal((await ana.delete('/me/avatar')).status, 200);
  assert.equal((await ana.get('/activities')).status, 200);
  assert.equal(count(t, `images WHERE kind = 'avatar'`), 0, 'each new profile picture replaced the one before');
}, { demoMode: false, rateLimit: true });

// ---------------------------------------------------------------- personas

const PAY = { paymentMethod: 'demo_card_ok' };
const personaRow = (t: TestApp, email: string) =>
  t.ctx.db.get<{ id: number; display_name: string; bio: string; birth_date: string | null; id_verified_at: string | null; avatar_image: string | null }>('SELECT * FROM users WHERE email = ?', email)!;

scenario('personas: what one visitor changes is put back for the next one', async (t) => {
  await ensureDemoData(t.ctx);
  const guide = async (id: string) => (await t.anonymous().get('/config')).body.demoPersonas.find((p: any) => p.id === id);
  const drawn = (await guide('friend2')).avatarUrl;

  // A visitor becomes Lia and does what the app offers her: verifies her ID. Then a new name, bio and picture on top.
  const visitor = await as(t, 'friend2');
  const verified = await visitor.post('/me/verify-id', { legalName: 'Lia Nobody', birthDate: '1990-01-01' });
  assert.deepEqual([verified.status, verified.body.user.verified], [200, true], 'trying the ID check is not forbidden');
  assert.equal((await visitor.patch('/me', { displayName: 'Cheap watches', bio: 'Click here' })).status, 200);
  const uploaded = (await visitor.upload('/me/avatar', jpeg(), 'image/jpeg')).body.user.avatarUrl;
  assert.notEqual(uploaded, drawn);

  // The list of personas, which everybody sees, never showed any of it.
  assert.deepEqual(await guide('friend2'), { id: 'friend2', name: 'Lia', blurb: (await guide('friend2')).blurb, avatarUrl: drawn });

  // The next visitor who becomes Lia finds her as she is meant to be, and the walkthrough she is there for works.
  const next = await t.anonymous().post('/demo/login-as', { persona: 'friend2' });
  assert.deepEqual(
    { name: next.body.user.displayName, bio: next.body.user.bio, verified: next.body.user.verified, legalName: next.body.user.legalName, picture: next.body.user.avatarUrl },
    { name: 'Lia', bio: 'New here. Still finding my way around.', verified: false, legalName: null, picture: drawn },
  );
  assert.equal((await t.anonymous().download(uploaded)).status, 404, 'the uploaded picture is gone');
  const lia = await as(t, 'friend2');
  const idOnly = (await lia.get('/activities')).body.activities.find((a: any) => a.security === 'verified' && a.minAge === null);
  assert.equal((await lia.post(`/activities/${idOnly.id}/join`, PAY)).body.error.code, 'id_required');

  // Tim given an adult's date of birth is 16 again for the next visitor.
  await (await as(t, 'teen')).post('/me/verify-id', { legalName: 'Tim Berger', birthDate: '1990-01-01' });
  const tim = await as(t, 'teen');
  const adultsOnly = (await tim.get('/activities')).body.activities.find((a: any) => a.minAge === 18);
  assert.equal((await tim.post(`/activities/${adultsOnly.id}/join`, PAY)).body.error.code, 'too_young');

  // Logging in as Demo with its password is becoming a persona too.
  await (await as(t, 'you')).patch('/me', { displayName: 'Somebody else' });
  assert.equal((await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'demo1234' })).body.user.displayName, 'Demo');

  // And every start of the app does the same, here for Maya. Someone who was already logged in sees it too.
  const maya = await as(t, 'host');
  const since = personaRow(t, 'maya@ots.app').id_verified_at;
  await maya.patch('/me', { displayName: 'Not Maya' });
  await maya.delete('/me/avatar');
  await ensureDemoData(t.ctx);
  const restored = (await maya.get('/me')).body.user;
  assert.deepEqual([restored.displayName, restored.avatarUrl], ['Maya', (await guide('host')).avatarUrl]);
  assert.equal(personaRow(t, 'maya@ots.app').id_verified_at, since, 'what was right is left alone');
  assert.equal((await maya.get('/hosting')).body.activities.length, 3, 'and her activities are still hers');
});

scenario('personas: in the browser demo, where the database is one visitor\'s own, they keep what they made of a persona', async (t) => {
  t.ctx.privateDemo = true;
  await ensureDemoData(t.ctx);

  // The visitor gives the Demo profile a bio and verifies Lia's ID, as the app invites them to.
  const demo = await as(t, 'you');
  assert.equal((await demo.patch('/me', { displayName: 'Demo', bio: 'Written by the visitor' })).status, 200);
  const lia = await as(t, 'friend2');
  assert.equal((await lia.post('/me/verify-id', { legalName: 'Lia Example', birthDate: '1990-01-01' })).status, 200);

  // A reload of the page starts the app again, and switching personas logs in again. Neither undoes it.
  await ensureDemoData(t.ctx);
  assert.equal((await t.anonymous().post('/demo/login-as', { persona: 'you' })).body.user.bio, 'Written by the visitor');
  assert.equal((await t.anonymous().post('/demo/login-as', { persona: 'friend2' })).body.user.verified, true);
  assert.equal((await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'demo1234' })).body.user.bio, 'Written by the visitor');

  // Tim is still looked after: a saved demo opened two years later finds him 16.
  const age = () => ageOn(personaRow(t, 'tim@ots.app').birth_date!, t.ctx.now());
  t.advance(740 * 24 * HOUR);
  assert.equal(age(), 18);
  await ensureDemoData(t.ctx);
  assert.equal(age(), 16);
});

scenario('personas: Tim stays 16 however old the database gets', async (t) => {
  await ensureDemoData(t.ctx);
  const age = () => ageOn(personaRow(t, 'tim@ots.app').birth_date!, t.ctx.now());
  assert.equal(age(), 16);

  // A server that has been running for two years: he is put right when somebody becomes him.
  t.advance(740 * 24 * HOUR);
  assert.equal(age(), 18, 'two years on, the date of birth he was created with makes him an adult');
  await as(t, 'teen');
  assert.equal(age(), 16);

  // A saved demo opened again two years later: he is put right as the app starts.
  t.advance(740 * 24 * HOUR);
  await ensureDemoData(t.ctx);
  assert.equal(age(), 16);
  const born = personaRow(t, 'tim@ots.app').birth_date;

  const tim = await as(t, 'teen');
  assert.equal(personaRow(t, 'tim@ots.app').birth_date, born, 'no new birthday while the one he has still makes him 16');
  const list: any[] = (await tim.get('/activities')).body.activities;
  const refused = await tim.post(`/activities/${list.find((a) => a.minAge === 18).id}/join`, PAY);
  assert.deepEqual([refused.status, refused.body.error.code], [403, 'too_young']);
  const joined = await tim.post(`/activities/${list.find((a) => a.minAge === 16).id}/join`, PAY);
  assert.equal(joined.status, 201, JSON.stringify(joined.body));
});

// --------------------------------------------------- switching demo mode off

/** Start again with these settings, the way the server does: read them, then let the demo set itself up or put itself away. */
async function restartWith(t: TestApp, env: NodeJS.ProcessEnv): Promise<void> {
  const next = loadConfig(env);
  t.ctx.config = { ...t.ctx.config, demoMode: next.demoMode, adminEmails: next.adminEmails };
  await ensureDemoData(t.ctx, { allCities: true });
}

scenario('demo mode off: what an earlier start in demo mode left behind is put away, and comes back with demo mode', async (t) => {
  await restartWith(t, {});
  const demo = await as(t, 'you');
  const maya = await as(t, 'host');
  assert.equal((await demo.get('/admin/stats')).status, 200);
  // A member with an account of her own, and a paid ticket for one of the sample activities.
  const ana = await t.person('Ana', { verified: true });
  const sample = (await ana.get('/activities')).body.activities.find((a: any) => a.priceCents > 0 && a.security === 'open' && a.minAge === null && a.spotsLeft > 0);
  assert.equal((await ana.post(`/activities/${sample.id}/join`, PAY)).status, 201);
  const everybody = count(t, 'users');

  // The operator follows .env.example: DEMO_MODE=false, with the admin line it used to ship.
  await restartWith(t, { DEMO_MODE: 'false', ADMIN_EMAILS: 'demo@ots.app' });

  const login = await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'demo1234' });
  assert.deepEqual([login.status, login.body.error.code], [401, 'bad_credentials'], 'the published password no longer opens anything');
  assert.equal((await demo.get('/me')).body.user, null, 'whoever was logged in as Demo is logged out');
  assert.equal((await maya.get('/me')).body.user, null, 'and so is whoever was Maya');
  assert.equal((await demo.get('/admin/stats')).status, 401);
  assert.deepEqual(t.ctx.config.adminEmails, [], 'demo@ots.app is not an admin outside demo mode, listed or not');
  assert.deepEqual((await t.anonymous().get('/activities')).body.activities, [], 'the sample activities are off the map');

  // Called off the ordinary way: the member who had joined one has her money back, and nothing was deleted.
  assert.equal((await ana.get('/me')).body.user.displayName, 'Ana', 'real members stay logged in');
  assert.equal(count(t, `tickets WHERE user_id = ? AND status = 'active'`, ana.id!), 0);
  assert.equal(count(t, `tickets WHERE user_id = ? AND status = 'cancelled'`, ana.id!), 1);
  assert.equal(count(t, `payments WHERE user_id = ? AND refunded_cents = amount_cents AND amount_cents = ?`, ana.id!, sample.priceCents), 1);
  assert.equal(count(t, 'users'), everybody);
  // Her own activity is not a sample and stays.
  const own = (await ana.post('/activities', t.activity())).body.id;
  await restartWith(t, { DEMO_MODE: 'false' });
  assert.deepEqual((await t.anonymous().get('/activities')).body.activities.map((a: any) => a.id), [own]);

  // Demo mode again: the Demo login, the personas and the samples are all back.
  await restartWith(t, {});
  const back = await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'demo1234' });
  assert.deepEqual([back.status, back.body.user.isAdmin, back.body.user.verified], [200, true, true]);
  assert.equal((await (await as(t, 'host')).get('/hosting')).body.activities.filter((a: any) => a.status === 'active').length, 3);
  assert.ok((await t.anonymous().get('/activities')).body.activities.length > 80);
});

scenario('demo mode off: an account of somebody\'s own at the Demo address is left alone', async (t) => {
  const owner = t.anonymous();
  assert.equal((await owner.post('/auth/register', { email: 'demo@ots.app', password: 'my own secret', displayName: 'Dee', ageConfirmed: true })).status, 201);
  await ensureDemoData(t.ctx, { allCities: true });
  assert.equal((await owner.get('/me')).body.user.displayName, 'Dee');
  assert.equal((await t.anonymous().post('/auth/login', { email: 'demo@ots.app', password: 'my own secret' })).status, 200);
  assert.equal(count(t, 'users') + count(t, 'activities'), 1, 'and nothing is created');
}, { demoMode: false, adminEmails: loadConfig({ DEMO_MODE: 'false' }).adminEmails });

test('demo mode off: listing the Demo login as an admin is ignored, with a warning', () => {
  const env = { DEMO_MODE: 'false', ADMIN_EMAILS: 'Demo@ots.app, boss@example.com', TRUST_PROXY: '1' };
  const config = loadConfig(env);
  assert.deepEqual(config.adminEmails, ['boss@example.com']);
  const real = { payments: false, identity: false };
  const warnings = startupWarnings(config, { production: true, simulated: real, env });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ADMIN_EMAILS lists demo@ots\.app/);
  assert.deepEqual(startupWarnings(loadConfig({ ...env, ADMIN_EMAILS: 'boss@example.com' }), { production: true, simulated: real, env: { ...env, ADMIN_EMAILS: 'boss@example.com' } }), []);
  // In demo mode it is the admin, set or not.
  assert.deepEqual(loadConfig({}).adminEmails, ['demo@ots.app']);
  assert.deepEqual(loadConfig({ ADMIN_EMAILS: 'demo@ots.app' }).adminEmails, ['demo@ots.app']);
});

// ------------------------------------------------------ the revenue figures

scenario('revenue page: ticket sales and tickets sold follow the same rule as the commission next to them', async (t) => {
  await ensureDemoData(t.ctx);
  const me = await as(t, 'you');
  const stats = async () => revenueIn((await me.get('/admin/stats')).body.stats);
  const agrees = (s: any) => assert.equal(s.commissionCents, s.ticketVolumeCents * 0.05, `commission ${s.commissionCents} on sales of ${s.ticketVolumeCents}`);
  const start = await stats();
  agrees(start);
  // What a fresh demo shows: Maya's three activities and the sample guests on her door lists.
  const mayas = t.ctx.db.get<{ n: number; cents: number }>(
    `SELECT COUNT(*) AS n, SUM(t.price_cents) AS cents FROM tickets t JOIN activities a ON a.id = t.activity_id JOIN users h ON h.id = a.host_id WHERE h.email = 'maya@ots.app'`,
  )!;
  assert.deepEqual([start.ticketsSold, start.ticketVolumeCents], [mayas.n, mayas.cents], 'the guests the sample activities start out with are not counted');

  // The demo guide's first step: a ticket for one of the sample activities on the map.
  const list: any[] = (await me.get('/activities')).body.activities;
  const samples = list.filter((a) => a.priceCents > 0 && a.security === 'open' && a.minAge === null && a.spotsLeft >= 4 && a.host.displayName !== 'Maya');
  const [first, second] = samples;
  assert.equal((await me.post(`/activities/${first.id}/join`, PAY)).status, 201);
  const afterTicket = await stats();
  assert.deepEqual(
    [afterTicket.ticketsSold - start.ticketsSold, afterTicket.ticketVolumeCents - start.ticketVolumeCents, afterTicket.commissionCents - start.commissionCents],
    [1, first.priceCents, first.priceCents * 0.05],
  );
  agrees(afterTicket);

  // A group for another sample activity, with Sam and a sample friend who pay their shares.
  const code = (await me.post(`/activities/${second.id}/groups`)).body.code;
  assert.equal((await me.post(`/demo/groups/${code}/friends`)).body.group.members.length, 3);
  await me.post(`/groups/${code}/lock`, { payMode: 'split' });
  await me.post(`/groups/${code}/pay`, PAY);
  assert.equal((await me.post(`/demo/groups/${code}/settle`)).body.group.status, 'confirmed');
  const afterGroup = await stats();
  assert.deepEqual([afterGroup.ticketsSold - afterTicket.ticketsSold, afterGroup.ticketVolumeCents - afterTicket.ticketVolumeCents], [3, 3 * second.priceCents]);
  agrees(afterGroup);

  // Handing the ticket back takes it out of all three again.
  const mine = (await me.get('/tickets')).body.tickets.find((x: any) => x.activity.id === first.id);
  assert.equal((await me.post(`/tickets/${mine.id}/cancel`)).status, 200);
  const afterRefund = await stats();
  assert.deepEqual([afterRefund.ticketsSold, afterRefund.ticketVolumeCents], [afterGroup.ticketsSold - 1, afterGroup.ticketVolumeCents - first.priceCents]);
  agrees(afterRefund);
});

// ------------------------------------------------------------ sample guests

scenario('sample guests: a friend whose group is still getting in together is not handed a ticket of their own', async (t) => {
  await ensureDemoData(t.ctx);
  const me = await as(t, 'you');
  // An activity with room for every sample guest there is, so that "Add sample guests" gets round to all of them.
  const host = await t.person('Hana', { verified: true });
  const id = (await host.post('/activities', t.activity({ capacity: 60, priceCents: 1000 }))).body.id;

  const code = (await me.post(`/activities/${id}/groups`)).body.code;
  const group = (await me.post(`/demo/groups/${code}/friends`)).body.group;
  assert.equal(group.members.length, 3, 'Demo, Sam and one sample friend');
  const members: number[] = group.members.map((m: any) => m.user.id);
  const withTicket = () => count(t, `tickets WHERE activity_id = ? AND status = 'active' AND user_id IN (${members.join(', ')})`, id);
  assert.equal((await me.post(`/groups/${code}/lock`, { payMode: 'split' })).status, 200);

  // The host fills the door list while the group holds its spots, until nobody is left to add.
  let added = 0;
  for (let res = await host.post(`/demo/activities/${id}/guests`); res.status === 201; res = await host.post(`/demo/activities/${id}/guests`)) added += res.body.added;
  assert.equal(added, 35, 'every sample guest but the one in the group');
  assert.equal(withTicket(), 0, 'nobody in the group was given a ticket of their own');

  // So the group can still get in together.
  assert.equal((await me.post(`/groups/${code}/pay`, PAY)).status, 200);
  const settled = await me.post(`/demo/groups/${code}/settle`);
  assert.deepEqual([settled.status, settled.body.group?.status], [200, 'confirmed'], JSON.stringify(settled.body));
  assert.equal(withTicket(), 3);
});
