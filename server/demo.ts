import type { CategoryId, TagId, VibeId } from '../shared/catalog';
import { fromUsd } from '../shared/money';
import type { DemoPersona, DemoPersonaId, Security } from '../shared/types';
import { avatarSvg, scene, type SceneId } from './art';
import { hashPassword, loadUser, pickAvatarColor, verifyPassword, type UserRow } from './auth';
import { getActivityView, insertActivity, recordListingFee } from './activities';
import { hasLiveTicket, insertTicket, issueTicket, joinSolo } from './booking';
import { getGroup, joinGroup, payShare } from './groups';
import { DEMO_PLACES, HIDDEN_SAMPLES, PLACES_REACH_KM, type SampleId, type SamplePlace } from './demo-places';
import { cancelActivity, setCheckedIn } from './hosting';
import { ageOn } from './identity';
import { DRAWING_TYPE, imageUrl, saveSeedImage } from './images';
import { moneyAt } from './money';
import { HttpError, iso, nowIso, type Ctx } from './util';

/*
 * Sample content for demo mode, so there is something to see — and someone to
 * be — the first time the app is opened:
 *
 *  - sample activities on the map, with pictures and guests already going:
 *    at real, fitting places in the demo cities (see demo-places.ts), and
 *    scattered around the spot anywhere else. Their hosts and guests are
 *    flagged is_demo and cannot log in;
 *  - personas: a few ready-made accounts a visitor can step into with one tap,
 *    to see the app as a host, as a friend, without a verified ID or under 18;
 *  - helpers that let one person try what normally takes several: friends
 *    joining a group, friends paying their share.
 *
 * Every helper here answers 404 unless demo mode is on.
 */

export const DEMO_EMAIL = 'demo@ots.app';
export const DEMO_PASSWORD = 'demo1234';

/** Not a valid password hash, so an account that has it can never be logged into with a password. */
const NO_PASSWORD = '!';
/** The card of the demo payment provider that is always approved. */
const DEMO_CARD = 'demo_card_ok';

export function requireDemoMode(ctx: Ctx): void {
  if (!ctx.config.demoMode) throw new HttpError(404, 'Not found', 'not_found');
}

// ---- Personas --------------------------------------------------------------

interface Persona {
  id: DemoPersonaId;
  email: string;
  name: string;
  bio: string;
  avatarSeed: number;
  /** What this persona is good for trying out, in one line. */
  blurb: (ctx: Ctx) => string;
  /** The name and date of birth on their scanned ID. Left out for someone who has not verified theirs. */
  identity?: { legalName: string; birthDate: (ctx: Ctx) => string };
}

/** The teenager is 16 — or older where accounts start later — so the usual 18+ and 21+ limits turn him away. */
const teenAge = (ctx: Ctx): number => Math.max(16, ctx.config.minAccountAge);

/** A date of birth that makes someone `age` today, with half a year to go until their next birthday. */
function bornYearsAgo(ctx: Ctx, age: number): string {
  const now = ctx.now();
  return iso(new Date(Date.UTC(now.getUTCFullYear() - age, now.getUTCMonth() - 6, now.getUTCDate()))).slice(0, 10);
}

const PERSONAS: Persona[] = [
  {
    id: 'you', email: DEMO_EMAIL, name: 'Demo', avatarSeed: 1,
    bio: 'Trying out OTS.',
    blurb: () => 'ID-verified adult and admin: join anything, host your own, open the revenue page.',
    identity: { legalName: 'Demo Account', birthDate: () => '1995-01-01' },
  },
  {
    id: 'host', email: 'maya@ots.app', name: 'Maya', avatarSeed: 2,
    bio: 'I like a full room: rooftops, board games and anything on two wheels.',
    blurb: () => 'Hosts three activities: open her door list, check guests in, watch her wallet.',
    identity: { legalName: 'Maya Fontaine', birthDate: () => '1993-09-12' },
  },
  {
    id: 'friend', email: 'sam@ots.app', name: 'Sam', avatarSeed: 3,
    bio: 'Says yes to most plans and shows up to all of them.',
    blurb: () => 'An ID-verified friend: party up with him and see a group from the other side.',
    identity: { legalName: 'Sam Adeyemi', birthDate: () => '1996-02-08' },
  },
  {
    id: 'friend2', email: 'lia@ots.app', name: 'Lia', avatarSeed: 4,
    bio: 'New here. Still finding my way around.',
    blurb: () => 'Has not verified her ID yet, so ID-only doors stay shut for her.',
  },
  {
    id: 'teen', email: 'tim@ots.app', name: 'Tim', avatarSeed: 5,
    bio: 'Football, karaoke, anything with wheels.',
    blurb: (ctx) => `ID-verified and ${teenAge(ctx)}: welcome at ${teenAge(ctx)}+ activities, turned away from anything older.`,
    identity: { legalName: 'Tim Berger', birthDate: (ctx) => bornYearsAgo(ctx, teenAge(ctx)) },
  },
];

export const DEMO_PERSONA_IDS = PERSONAS.map((p) => p.id) as [DemoPersonaId, ...DemoPersonaId[]];

/**
 * Is this one of the logins every visitor of the demo shares? Such an account
 * must stay open to the next visitor, so it cannot be locked behind a second
 * login step.
 */
export function isSharedDemoLogin(user: Pick<UserRow, 'email' | 'password_hash'>): boolean {
  const email = user.email.toLowerCase();
  if (email === DEMO_EMAIL) return true;
  // Someone may have signed up with a persona's address before the personas existed. That account has a password and stays theirs.
  return user.password_hash === NO_PASSWORD && PERSONAS.some((p) => p.email === email);
}

const personaById = (id: DemoPersonaId): Persona => PERSONAS.find((p) => p.id === id)!;

function personaAccount(ctx: Ctx, id: DemoPersonaId): UserRow | undefined {
  const user = ctx.db.get<UserRow>('SELECT * FROM users WHERE email = ?', personaById(id).email);
  return user && isSharedDemoLogin(user) ? user : undefined;
}

/**
 * The personas a visitor can become, for the public config. Every visitor is
 * shown this list, so it gives each persona's own name and drawn picture, not
 * whatever the last visitor put on the profile.
 */
export function listDemoPersonas(ctx: Ctx): DemoPersona[] {
  if (!ctx.config.demoMode) return [];
  return PERSONAS.flatMap((p) => {
    const user = personaAccount(ctx, p.id);
    if (!user) return [];
    const drawing = ctx.db.get<{ id: string }>(`SELECT id FROM images WHERE owner_id = ? AND kind = 'avatar' AND mime = ?`, user.id, DRAWING_TYPE);
    return [{ id: p.id, name: p.name, blurb: p.blurb(ctx), avatarUrl: imageUrl(drawing?.id) }];
  });
}

/**
 * Put a persona back the way it is defined: its name, bio and drawn picture,
 * and what its ID says, down to Lia having none and Tim being 16 today. While
 * a visitor is a persona they can change all of that, like on any profile, and
 * on a server that visitors share the next one would find Lia verified or Tim
 * grown up. So this runs whenever somebody becomes the persona and every time
 * the app starts. It writes nothing when the persona is as it should be.
 */
function restorePersona(ctx: Ctx, p: Persona, user: UserRow): void {
  if (ctx.privateDemo) return keepTeenAge(ctx, p, user);
  const now = ctx.now();
  const defined = p.identity ? { legalName: p.identity.legalName, birthDate: p.identity.birthDate(ctx) } : null;
  // Tim's date of birth moves along with the calendar. The one he has stays for as long as it makes him the age he should be.
  const sameAge = defined !== null && user.birth_date !== null && ageOn(user.birth_date, now) === ageOn(defined.birthDate, now);
  const legalName = defined?.legalName ?? null;
  const birthDate = sameAge ? user.birth_date : (defined?.birthDate ?? null);
  const verifiedAt = defined ? (user.id_verified_at ?? iso(now)) : null;
  ctx.db.tx(() => {
    const picture = saveSeedImage(ctx, user.id, 'avatar', avatarSvg(p.avatarSeed));
    const asDefined =
      user.display_name === p.name && user.bio === p.bio && user.avatar_image === picture &&
      user.legal_name === legalName && user.birth_date === birthDate && user.id_verified_at === verifiedAt &&
      !user.totp_secret && !user.totp_pending && !user.totp_enabled_at;
    if (asDefined) return;
    // A shared login is never behind two-step login, whatever happened to the account while demo mode was off.
    ctx.db.run(
      `UPDATE users SET display_name = ?, bio = ?, avatar_image = ?, legal_name = ?, birth_date = ?, id_verified_at = ?,
              totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL WHERE id = ?`,
      p.name, p.bio, picture, legalName, birthDate, verifiedAt, user.id,
    );
    ctx.db.run(`DELETE FROM images WHERE owner_id = ? AND kind = 'avatar' AND id <> ?`, user.id, picture);
  });
}

/**
 * In the browser demo every visitor has a database of their own, so what they
 * made of a persona harms nobody and is theirs to keep: a new name, a picture,
 * Lia's ID check. Only Tim's age is looked after, because the walkthrough says
 * he is 16 and a saved demo can be opened again years later.
 */
function keepTeenAge(ctx: Ctx, p: Persona, user: UserRow): void {
  if (p.id !== 'teen' || !p.identity || user.birth_date === null) return;
  const now = ctx.now();
  const defined = p.identity.birthDate(ctx);
  if (ageOn(user.birth_date, now) === ageOn(defined, now)) return;
  ctx.db.run('UPDATE users SET birth_date = ? WHERE id = ?', defined, user.id);
}

/** The account to log a visitor into when they pick a persona, put back the way the persona is defined. */
export function demoPersonaUser(ctx: Ctx, id: DemoPersonaId): UserRow {
  requireDemoMode(ctx);
  const user = personaAccount(ctx, id);
  if (!user) throw new HttpError(404, 'That demo persona is not set up here.', 'not_found');
  restorePersona(ctx, personaById(id), user);
  return loadUser(ctx, user.id);
}

/**
 * The Demo account can also be logged into the ordinary way, with its
 * well-known password. That is becoming a persona too, so it gets the same
 * fresh start. Any other account comes back as it is.
 */
export function afterPasswordLogin(ctx: Ctx, user: UserRow): UserRow {
  const persona = ctx.config.demoMode && isSharedDemoLogin(user) ? PERSONAS.find((p) => p.email === user.email.toLowerCase()) : undefined;
  if (!persona) return user;
  restorePersona(ctx, persona, user);
  return loadUser(ctx, user.id);
}

interface NewDemoUser {
  email: string;
  passwordHash: string;
  name: string;
  bio: string;
  avatarColor: string;
  avatarSeed: number;
  identity: { legalName: string; birthDate: string } | null;
  /** Sample hosts and guests are flagged, which keeps them out of the platform's figures. Personas count as ordinary members. */
  sample: boolean;
}

function insertDemoUser(ctx: Ctx, u: NewDemoUser): number {
  const id = ctx.db.run(
    `INSERT INTO users (email, password_hash, display_name, bio, avatar_color, legal_name, birth_date, id_verified_at, is_demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    u.email, u.passwordHash, u.name, u.bio, u.avatarColor,
    u.identity?.legalName ?? null, u.identity?.birthDate ?? null, u.identity ? nowIso(ctx) : null,
    u.sample ? 1 : 0, nowIso(ctx),
  ).lastId;
  giveDrawnPicture(ctx, id, u.avatarSeed);
  return id;
}

function giveDrawnPicture(ctx: Ctx, userId: number, seed: number): void {
  ctx.db.run('UPDATE users SET avatar_image = ? WHERE id = ?', saveSeedImage(ctx, userId, 'avatar', avatarSvg(seed)), userId);
}

/** Tidy a database from before there were personas, as they arrive. Once is enough: sample people are never renamed back. */
function welcomePersonas(ctx: Ctx): void {
  // Sample people used to include a Maya and a Sam. They make way, so nobody is on screen twice.
  for (const p of PERSONAS) ctx.db.run(`UPDATE users SET display_name = display_name || ' K.' WHERE is_demo = 1 AND display_name = ?`, p.name);
}

/** Create the persona accounts that are not there yet, and put the ones that are back the way they are defined. */
async function ensurePersonas(ctx: Ctx): Promise<void> {
  const taken = (email: string) => Boolean(ctx.db.get('SELECT 1 FROM users WHERE email = ?', email));
  const missing = PERSONAS.filter((p) => !taken(p.email));
  // Only the Demo account can also be logged into the ordinary way, with its well-known password.
  // A start without demo mode took that password away (see retireDemoData), so it may have to be given back.
  const demoLocked = Boolean(ctx.db.get('SELECT 1 FROM users WHERE email = ? AND password_hash = ?', DEMO_EMAIL, NO_PASSWORD));
  const demoHash = demoLocked || missing.some((p) => p.email === DEMO_EMAIL) ? await hashPassword(DEMO_PASSWORD) : NO_PASSWORD;
  ctx.db.tx(() => {
    if (demoLocked) ctx.db.run('UPDATE users SET password_hash = ? WHERE email = ? AND password_hash = ?', demoHash, DEMO_EMAIL, NO_PASSWORD);
    if (missing.length > 0) welcomePersonas(ctx);
    for (const p of PERSONAS) {
      const account = personaAccount(ctx, p.id);
      if (account) restorePersona(ctx, p, account);
    }
    for (const p of missing) {
      if (taken(p.email)) continue;
      insertDemoUser(ctx, {
        email: p.email,
        passwordHash: p.email === DEMO_EMAIL ? demoHash : NO_PASSWORD,
        name: p.name,
        bio: p.bio,
        avatarColor: p.email === DEMO_EMAIL ? '#0a1650' : pickAvatarColor(p.avatarSeed),
        avatarSeed: p.avatarSeed,
        identity: p.identity ? { legalName: p.identity.legalName, birthDate: p.identity.birthDate(ctx) } : null,
        sample: false,
      });
    }
  });
}

// ---- Sample hosts and guests -----------------------------------------------

const HOSTS = [
  { name: 'Nico', bio: 'Collects rooftops, board games and reasons to stay out late.' },
  { name: 'Jonas', bio: 'Will organise a match at the slightest excuse.' },
  { name: 'Priya', bio: 'Feeding people is my love language.' },
  { name: 'Luca', bio: 'Sound tech by day, karaoke menace by night.' },
  { name: 'Aiko', bio: 'Climber, paddler, early riser. Coffee afterwards, always.' },
  { name: 'Noor', bio: 'Slow mornings, sketchbooks and long picnics.' },
  { name: 'Theo', bio: 'Owns too many board games and exactly one bowling shirt.' },
  { name: 'Zoe', bio: 'Film nerd, learning her fourth language badly.' },
] as const;

type HostName = (typeof HOSTS)[number]['name'];

const GUEST_NAMES = [
  'Alex', 'Bea', 'Chris', 'Dani', 'Eli', 'Fran', 'Gus', 'Hana', 'Ivo', 'Jules', 'Kai', 'Lena',
  'Milo', 'Nina', 'Omar', 'Pia', 'Quinn', 'Rosa', 'Seb', 'Tara', 'Uma', 'Vik', 'Wren', 'Yara',
  'Abel', 'Cleo', 'Dario', 'Esme', 'Finn', 'Greta', 'Hugo', 'Ines', 'Juno', 'Kofi', 'Mina', 'Otto',
];
const SURNAMES = ['Keller', 'Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Ricci', 'Novak', 'Haddad', 'Silva', 'Brandt', 'Achebe', 'Petrov'];

/** Every sample person with a verified ID is an adult, past every age limit the samples use. */
const SAMPLE_BIRTH_DATE = '1994-05-17';
/** Two in three sample guests have verified their ID; the rest only get into open activities. */
const guestIsVerified = (i: number): boolean => i % 3 !== 2;

const sampleEmail = (name: string): string => `${name.toLowerCase()}@demo.ots.app`;

/** Make sure one sample person exists, with a picture. `nth` is their place in their list. Returns their id. */
export function ensureSampleUser(ctx: Ctx, who: { name: string; bio: string; verified: boolean; avatarSeed: number }, nth: number): number {
  const existing = ctx.db.get<{ id: number; bio: string; avatar_image: string | null }>('SELECT id, bio, avatar_image FROM users WHERE email = ?', sampleEmail(who.name));
  if (existing) {
    // Sample people created by an earlier version had neither a picture nor a bio.
    if (!existing.avatar_image) giveDrawnPicture(ctx, existing.id, who.avatarSeed);
    if (who.bio && !existing.bio) ctx.db.run('UPDATE users SET bio = ? WHERE id = ?', who.bio, existing.id);
    return existing.id;
  }
  return insertDemoUser(ctx, {
    email: sampleEmail(who.name),
    passwordHash: NO_PASSWORD,
    name: who.name,
    bio: who.bio,
    avatarColor: pickAvatarColor(nth + who.name.length),
    avatarSeed: who.avatarSeed,
    identity: who.verified ? { legalName: `${who.name} ${SURNAMES[nth % SURNAMES.length]}`, birthDate: SAMPLE_BIRTH_DATE } : null,
    sample: true,
  });
}

function sampleHosts(ctx: Ctx): Record<HostName, number> {
  const ids = HOSTS.map((h, i) => [h.name, ensureSampleUser(ctx, { ...h, verified: true, avatarSeed: 10 + i }, i)] as const);
  return Object.fromEntries(ids) as Record<HostName, number>;
}

export interface SampleGuest {
  id: number;
  verified: boolean;
}

export function sampleGuests(ctx: Ctx): SampleGuest[] {
  return GUEST_NAMES.map((name, i) => ({
    id: ensureSampleUser(ctx, { name, bio: '', verified: guestIsVerified(i), avatarSeed: 100 + i }, i),
    verified: guestIsVerified(i),
  }));
}

// ---- Sample activities -----------------------------------------------------

type When = { inMinutes: number } | { day: number; hour: number; minute?: number };

interface Sample {
  /** Which sample this is. Its place in each demo city goes by this name. */
  id: SampleId;
  title: string;
  /** True wherever the sample is put: the place itself is only named in the address. */
  description: string;
  category: CategoryId;
  vibe: VibeId;
  tags: TagId[];
  /** In US cents. Where the sample is put it costs the friendly amount this comes to in the money of the place. */
  price: number;
  capacity: number;
  security?: Security;
  minAge?: number;
  featured?: boolean;
  when: When;
  hours: number;
  /** Roughly how full it already is, 0–1. */
  fill: number;
  /**
   * Pictures of the venue, the first being the cover. Each is a photograph
   * where one comes with the app (server/art/photos), and otherwise the
   * drawing of that name (server/art).
   */
  scenes: SceneId[];
  host: HostName;
  /**
   * In the home city the host persona runs this one instead: its guests buy
   * their tickets through the real checkout, and this many of them have
   * already been ticked off at the door.
   */
  personaHost?: { arrived: number };
}

const SAMPLES: Sample[] = [
  {
    id: 'house-party',
    title: 'Rooftop house party — need 15 more!',
    description: 'Half the guest list bailed, the speakers did not. Roof terrace with a view over the city, DJ from 10, first drink is on me. It is my home, so ID-verified guests only — you get the address once you are in.',
    category: 'party', vibe: 'lively', tags: ['drinks', 'dancing', 'big-crowd'], price: 1200, capacity: 40,
    security: 'verified', minAge: 18, featured: true, when: { day: 0, hour: 21 }, hours: 5, fill: 0.45,
    scenes: ['rooftop-party', 'techno-courtyard'], host: 'Nico', personaHost: { arrived: 2 },
  },
  {
    id: 'board-games',
    title: 'Board games & craft beer',
    description: 'Catan, Codenames and a fridge full of local IPAs. We are mid-game but there is room at the table — walk in, grab a chair, pick a colour.',
    category: 'games', vibe: 'calm', tags: ['indoor', 'drinks', 'small-group'], price: 400, capacity: 6,
    when: { inMinutes: -35 }, hours: 3, fill: 0.5,
    scenes: ['board-games', 'pub-quiz'], host: 'Nico', personaHost: { arrived: 2 },
  },
  {
    id: 'scooter-ride',
    title: 'E-scooter sunset ride along the river',
    description: 'Eight scooters, charged and waiting. An easy 12 km loop along the water, a photo stop at the best view on the way, and we finish with something to eat from a street stall. Helmets included. You have to be 16 to ride, so it is ID-verified guests only.',
    category: 'other', vibe: 'active', tags: ['outdoor', 'gear-provided', 'beginner-friendly'], price: 900, capacity: 8,
    security: 'verified', minAge: 16, featured: true, when: { day: 1, hour: 18, minute: 30 }, hours: 1.5, fill: 0.5,
    scenes: ['scooter-ride', 'street-food', 'picnic'], host: 'Nico', personaHost: { arrived: 0 },
  },
  {
    id: 'tennis',
    title: 'Doubles tennis — 2 players wanted',
    description: 'We have the court, two of us are warmed up, two cancelled. Intermediate level, friendly, but we do keep score. Spare rackets in my bag.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'competitive'], price: 600, capacity: 2,
    when: { inMinutes: 50 }, hours: 1.5, fill: 0,
    scenes: ['tennis'], host: 'Jonas',
  },
  {
    id: 'bowling',
    title: 'Chill bowling night',
    description: 'Two lanes reserved, shoes included. Nobody here is good at this, which is the whole point.',
    category: 'games', vibe: 'calm', tags: ['indoor', 'beginner-friendly', 'gear-provided'], price: 900, capacity: 8,
    when: { day: 0, hour: 19, minute: 30 }, hours: 2, fill: 0.4,
    scenes: ['bowling'], host: 'Theo',
  },
  {
    id: 'beach-volleyball',
    title: 'Beach volleyball pickup',
    description: 'Net is up, ball is pumped. Rotating teams of four — jump in whenever a set ends. Barefoot or sand socks, your call.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'beginner-friendly'], price: 300, capacity: 12,
    when: { day: 0, hour: 17 }, hours: 2, fill: 0.5,
    scenes: ['beach-volleyball'], host: 'Jonas',
  },
  {
    id: 'picnic',
    title: 'Big-blanket picnic in the park',
    description: 'Blankets, a speaker and way too much hummus. Bring a snack to share and a friend if you like.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'byo'], price: 0, capacity: 20,
    when: { day: 1, hour: 18 }, hours: 3, fill: 0.3,
    scenes: ['picnic', 'yoga-park'], host: 'Noor',
  },
  {
    id: 'football',
    title: '5-a-side football',
    description: 'We are two short for a proper game. Bibs and ball provided, all levels welcome, trainers are fine.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'gear-provided'], price: 500, capacity: 10,
    when: { day: 1, hour: 19 }, hours: 1.5, fill: 0.8,
    scenes: ['football'], host: 'Jonas',
  },
  {
    id: 'karaoke',
    title: 'Karaoke night — bring your worst voice',
    description: 'Private room for 25 and a song book the size of a phone directory. Duets strongly encouraged. It is 16 and up, checked by ID, with soft drinks for anyone under 18.',
    category: 'music', vibe: 'lively', tags: ['indoor', 'drinks', 'lgbtq-friendly'], price: 800, capacity: 25,
    security: 'verified', minAge: 16, when: { day: 1, hour: 21 }, hours: 3, fill: 0.45,
    scenes: ['karaoke', 'jam-session'], host: 'Luca',
  },
  {
    id: 'run-club',
    title: 'Morning run club · easy 5K',
    description: 'Conversational pace along the water, coffee afterwards. Nobody gets left behind — we loop back for the last runner. Dogs on a lead are welcome to run along.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'beginner-friendly', 'alcohol-free', 'pet-friendly'], price: 0, capacity: 30,
    when: { day: 1, hour: 7, minute: 30 }, hours: 1, fill: 0.35,
    scenes: ['run-club'], host: 'Aiko',
  },
  {
    id: 'language-cafe',
    title: 'Language exchange: Spanish and English',
    description: 'Half an hour in each language, small tables, no teachers. Come to practise, stay for the churros.',
    category: 'learning', vibe: 'calm', tags: ['indoor', 'alcohol-free', 'beginner-friendly'], price: 0, capacity: 15,
    when: { day: 1, hour: 18, minute: 30 }, hours: 2, fill: 0.5,
    scenes: ['language-cafe'], host: 'Zoe',
  },
  {
    id: 'pasta-dinner',
    title: 'Pasta-making dinner at mine',
    description: 'We roll, cut and eat fresh tagliatelle together in my kitchen. Wine and aprons provided. It is a small table in my own home, so verified guests only — and it fills fast.',
    category: 'food', vibe: 'calm', tags: ['indoor', 'food-included', 'small-group'], price: 1800, capacity: 6,
    security: 'verified', when: { day: 2, hour: 19 }, hours: 3, fill: 0.5,
    scenes: ['pasta-dinner'], host: 'Priya',
  },
  {
    id: 'techno',
    title: 'Open-air techno in the courtyard',
    description: 'Three DJs, one courtyard, sound until late. There is a bar, so it is 21 and up, and everyone is on the door list by name — the way in is shared with guests only.',
    category: 'party', vibe: 'lively', tags: ['outdoor', 'dancing', 'big-crowd', 'live-music', 'lgbtq-friendly'], price: 1500, capacity: 60,
    security: 'verified', minAge: 21, featured: true, when: { day: 2, hour: 22 }, hours: 6, fill: 0.3,
    scenes: ['techno-courtyard', 'rooftop-party'], host: 'Luca',
  },
  {
    id: 'bouldering',
    title: 'Bouldering for beginners',
    description: 'I will show you the basics, you will fall off a lot, it will be great. Shoes and chalk included.',
    category: 'sports', vibe: 'active', tags: ['indoor', 'beginner-friendly', 'gear-provided'], price: 1400, capacity: 8,
    when: { day: 2, hour: 18 }, hours: 2, fill: 0.25,
    scenes: ['bouldering'], host: 'Aiko',
  },
  {
    id: 'life-drawing',
    title: 'Life drawing session',
    description: 'Two hours, one model, short and long poses. Paper and charcoal are on the table; bring your own sketchbook if you prefer.',
    category: 'arts', vibe: 'calm', tags: ['indoor', 'beginner-friendly', 'step-free'], price: 1000, capacity: 12,
    when: { day: 3, hour: 18, minute: 30 }, hours: 2, fill: 0.4,
    scenes: ['life-drawing'], host: 'Noor',
  },
  {
    id: 'jam-session',
    title: 'Jam session — bring an instrument',
    description: 'Drum kit and amps are here. Blues, funk, whatever happens. Listeners are welcome too.',
    category: 'music', vibe: 'lively', tags: ['indoor', 'live-music', 'byo'], price: 500, capacity: 10,
    when: { day: 3, hour: 20 }, hours: 3, fill: 0.3,
    scenes: ['jam-session'], host: 'Luca',
  },
  {
    id: 'pub-quiz',
    title: 'Pub quiz team needs brains',
    description: 'We know sport and music. We know nothing about geography. Please help.',
    category: 'food', vibe: 'lively', tags: ['indoor', 'drinks', 'competitive'], price: 0, capacity: 4,
    when: { day: 4, hour: 19, minute: 30 }, hours: 2.5, fill: 0.5,
    scenes: ['pub-quiz'], host: 'Theo',
  },
  {
    id: 'yoga',
    title: 'Slow-flow yoga in the park',
    description: 'An hour of gentle stretching under the trees, all levels. Bring a mat or a towel; I have three spare. Tea from the flask afterwards.',
    category: 'outdoors', vibe: 'calm', tags: ['outdoor', 'beginner-friendly', 'alcohol-free', 'byo'], price: 500, capacity: 16,
    when: { day: 2, hour: 8 }, hours: 1, fill: 0.4,
    scenes: ['yoga-park', 'picnic'], host: 'Noor',
  },
  {
    id: 'kayak',
    title: 'Kayaking after work',
    description: 'Two hours on the water while the city winds down. Kayaks, paddles and life vests are included, and you will get a little wet. Swimmers only, and I want to know who is on the water, so verified guests please.',
    category: 'sports', vibe: 'active', tags: ['outdoor', 'gear-provided', 'small-group'], price: 1600, capacity: 8,
    security: 'verified', when: { day: 2, hour: 17, minute: 30 }, hours: 2, fill: 0.4,
    scenes: ['kayak'], host: 'Aiko',
  },
  {
    id: 'street-food',
    title: 'Street-food crawl: five stalls, five bites',
    description: 'I have eaten my way round these stalls so you do not have to guess. Dumplings, tacos, something on a stick — one tasting at every stop is included. Come hungry.',
    category: 'food', vibe: 'lively', tags: ['outdoor', 'food-included', 'small-group'], price: 1500, capacity: 10,
    when: { day: 3, hour: 18, minute: 30 }, hours: 2, fill: 0.5,
    scenes: ['street-food'], host: 'Priya',
  },
  {
    id: 'cinema',
    title: 'Open-air cinema: bring a blanket',
    description: 'A projector, a big screen and a film you have been meaning to rewatch. Popcorn is on the house; bring a blanket or a camping chair. We start when it gets dark.',
    category: 'arts', vibe: 'calm', tags: ['outdoor', 'byo', 'step-free'], price: 600, capacity: 30,
    when: { day: 4, hour: 21 }, hours: 2.5, fill: 0.5,
    scenes: ['cinema-night', 'picnic'], host: 'Zoe',
  },
];

/** Sample guests kept without a ticket on every activity, so there is always someone left to bring along as a friend. */
const SPARE_GUESTS = 4;

/** Turn "tomorrow at 19:30" in the visitor's timezone into a UTC instant. */
function resolveStart(ctx: Ctx, when: When, tzOffsetMinutes: number): Date {
  const now = ctx.now().getTime();
  if ('inMinutes' in when) {
    const quarter = 15 * 60_000;
    return new Date(Math.round((now + when.inMinutes * 60_000) / quarter) * quarter);
  }
  const local = new Date(now - tzOffsetMinutes * 60_000);
  let start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + when.day, when.hour, when.minute ?? 0) + tzOffsetMinutes * 60_000;
  if (start < now + 20 * 60_000) start += 86_400_000;
  return new Date(start);
}

/**
 * The clock a sample is written down with: the visitor's own at its start,
 * in minutes east of UTC. All that is known of the visitor is how far their
 * clock is from UTC now, and by the start it may have gone over to summer
 * time or back. Where this machine keeps the same clock now it is taken to
 * be the visitor's, as it is in the browser, and asked what it shows at the
 * start. Otherwise the clock of now is all there is. Written down as the
 * clock of now, a sample in New York planted two days before summer time
 * began carried the clock of Chicago in summer, which is one the country
 * keeps, and was read an hour early and marked as the time there.
 */
function clockAtStart(ctx: Ctx, start: Date, tzOffsetMinutes: number): number {
  const own = ctx.now().getTimezoneOffset() === tzOffsetMinutes ? start.getTimezoneOffset() : tzOffsetMinutes;
  return -own + 0;
}

// ---- Where the pins go -----------------------------------------------------

interface Point {
  lat: number;
  lng: number;
}

const KM_PER_DEGREE = 111.32;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const radians = (degrees: number): number => (degrees * Math.PI) / 180;
/** How much shorter a degree of longitude is at this latitude. */
const lngShrink = (lat: number): number => Math.max(0.2, Math.cos(radians(lat)));

const kmBetween = (a: Point, b: Point): number => Math.hypot((a.lat - b.lat) * KM_PER_DEGREE, (a.lng - b.lng) * KM_PER_DEGREE * lngShrink(a.lat));

/**
 * The ground a set of samples is put on. In a demo city that is the city
 * itself: every sample has a real place there, wherever in the city the map
 * happened to be looking. Anywhere else nothing is known about the
 * neighbourhood, and the samples are scattered around the point.
 */
interface Ground {
  centre: Point;
  /** The real places of a demo city. Left out anywhere else. */
  places?: Record<SampleId, SamplePlace>;
}

function groundAt(ctx: Ctx, lat: number, lng: number): Ground {
  const here = { lat, lng };
  for (const city of ctx.config.demoCities) {
    const places = DEMO_PLACES[city.id];
    if (places && kmBetween(city, here) <= PLACES_REACH_KM) return { centre: { lat: city.lat, lng: city.lng }, places };
  }
  return { centre: here };
}

/** What a scattered sample has for an address: its pin is just a point near the visitor, not a place anyone picked. */
const ADDRESS_ANYWHERE = 'Sample meeting point near you';

/**
 * Scattered pins fill a circle. Web maps stretch the further they are from
 * the equator, so the circle shrinks by the same amount: it takes up the same
 * room on screen everywhere — most of the map at the default zoom.
 */
const CIRCLE_KM_AT_EQUATOR = 3;

/**
 * Where to put `count` pins around a point: a sunflower pattern, which keeps
 * every pin about the same distance from its neighbours. The first pin is the
 * one nearest the middle. `turn` spins the whole pattern around the centre.
 */
function pinSpots(count: number, centre: Point, turn: number): Point[] {
  const radiusKm = CIRCLE_KM_AT_EQUATOR * lngShrink(centre.lat);
  return Array.from({ length: count }, (_, k) => {
    const distance = radiusKm * Math.sqrt((k + 0.5) / count);
    const north = distance * Math.cos(k * GOLDEN_ANGLE + turn);
    const east = distance * Math.sin(k * GOLDEN_ANGLE + turn);
    return { lat: centre.lat + north / KM_PER_DEGREE, lng: centre.lng + east / (KM_PER_DEGREE * lngShrink(centre.lat)) };
  });
}

/** "Around here": the stretch of map one set of samples covers, as SQL bounds for a latitude and a longitude. */
const boxAround = ({ lat, lng }: Point): [number, number, number, number] => [lat - 0.04, lat + 0.04, lng - 0.06, lng + 0.06];

/** How many sample activities are still to come or under way around a point. */
function upcomingSamplesNear(ctx: Ctx, centre: Point): number {
  return ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM activities a JOIN users u ON u.id = a.host_id
     WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > ?
       AND a.public_lat BETWEEN ? AND ? AND a.public_lng BETWEEN ? AND ?`,
    nowIso(ctx), ...boxAround(centre),
  )!.n;
}

/** Every pin on the map around a point right now, whoever put it there, where the map shows it. */
function pinsNear(ctx: Ctx, centre: Point): Point[] {
  return ctx.db.all<Point>(
    `SELECT public_lat AS lat, public_lng AS lng FROM activities
     WHERE status = 'active' AND ends_at > ? AND public_lat BETWEEN ? AND ? AND public_lng BETWEEN ? AND ?`,
    nowIso(ctx), ...boxAround(centre),
  );
}

/** The same pins where they really are: a hidden address is shown shifted on the map. */
function exactSpotsNear(ctx: Ctx, centre: Point): Point[] {
  return ctx.db.all<Point>(
    `SELECT lat, lng FROM activities WHERE status = 'active' AND ends_at > ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`,
    nowIso(ctx), ...boxAround(centre),
  );
}

/** Two activities this close are at the same place. Real places are never nearer to each other than a few hundred metres. */
const SAME_PLACE_KM = 0.03;

const TURNS_TO_TRY = 12;

/**
 * Scattered spots for all samples, chosen with those about to be planted in
 * mind (`wanted`: their places in SAMPLES). On an empty map the pattern is
 * turned any which way. When a place is being topped up, a handful of turns
 * are tried and the one that keeps the new pins furthest from the pins already
 * there wins.
 */
function freeSpots(ctx: Ctx, centre: Point, wanted: number[]): Point[] {
  const taken = pinsNear(ctx, centre);
  let best: { spots: Point[]; clearance: number } | undefined;
  for (let attempt = 0; attempt < (taken.length > 0 ? TURNS_TO_TRY : 1); attempt++) {
    const spots = pinSpots(SAMPLES.length, centre, Math.random() * 2 * Math.PI);
    const clearance = Math.min(...wanted.flatMap((i) => taken.map((pin) => kmBetween(spots[i], pin))));
    if (!best || clearance > best.clearance) best = { spots, clearance };
  }
  return best!.spots;
}

// ---- Putting samples on the map --------------------------------------------

/** Tickets still to be sold for an activity the host persona runs. */
interface DoorList {
  activityId: number;
  guestIds: number[];
  arrived: number;
}

/** Which of the samples to put down, and who runs them. */
interface Planting {
  /** The host persona, in the place where she hosts the samples marked for her. */
  hostPersona?: UserRow;
  /** With a host persona: only her samples, or only everybody else's. Left out: all of them. */
  only?: 'hers' | 'others';
}

/**
 * Put sample activities on the map: at their real places in a demo city,
 * scattered around the point anywhere else. The tickets for the host persona's
 * activities are not handed out here: they come back as door lists, to be sold
 * through the checkout.
 */
function plantSamples(ctx: Ctx, lat: number, lng: number, tzOffsetMinutes: number, { hostPersona, only }: Planting = {}): { created: number; doorLists: DoorList[] } {
  return ctx.db.tx(() => {
    const hosts = sampleHosts(ctx);
    const guests = sampleGuests(ctx);
    const { centre, places } = groundAt(ctx, lat, lng);
    // A real place takes one activity at a time. While the sample that was put there last is still on, it is not put there again.
    const inUse = places ? exactSpotsNear(ctx, centre) : [];
    const planted = SAMPLES.map((s, i) => ({ s, i, persona: s.personaHost ? hostPersona : undefined }))
      .filter(({ persona }) => !only || (only === 'hers') === Boolean(persona))
      .filter(({ s }) => !places || !inUse.some((spot) => kmBetween(spot, places[s.id]) < SAME_PLACE_KM));
    const scattered = places ? [] : freeSpots(ctx, centre, planted.map(({ i }) => i));
    const doorLists: DoorList[] = [];
    for (const { s, i, persona } of planted) {
      const { lat: spotLat, lng: spotLng, address } = places ? places[s.id] : { ...scattered[i], address: ADDRESS_ANYWHERE };
      const hostId = persona?.id ?? hosts[s.host];
      const start = resolveStart(ctx, s.when, tzOffsetMinutes);
      // Priced in the money of the place: twelve dollars in New York are twelve francs in Zürich and 1,800 yen in Tokyo.
      const { currency } = moneyAt(ctx, spotLat, spotLng);
      const id = insertActivity(
        ctx,
        hostId,
        {
          title: s.title,
          description: s.description,
          category: s.category,
          vibe: s.vibe,
          tags: s.tags,
          lat: spotLat,
          lng: spotLng,
          address,
          hideExact: HIDDEN_SAMPLES.includes(s.id),
          startsAt: iso(start),
          endsAt: iso(new Date(start.getTime() + s.hours * 3_600_000)),
          capacity: s.capacity,
          priceCents: fromUsd(s.price, currency),
          security: s.security ?? 'open',
          minAge: s.minAge ?? null,
          utcOffsetMinutes: clockAtStart(ctx, start, tzOffsetMinutes),
          // A set, because a page never shows the same picture twice — should two scenes ever look alike.
          photos: [...new Set(s.scenes.map((sceneId) => saveSeedImage(ctx, hostId, 'venue', ctx.photos?.(sceneId) ?? scene(sceneId))))],
        },
        s.featured ?? false,
        currency,
      );
      const pool = guests.filter((g) => s.security !== 'verified' || g.verified);
      const going = Math.max(0, Math.min(Math.round(s.capacity * s.fill), s.capacity - 1, pool.length - SPARE_GUESTS));
      const guestIds = Array.from({ length: going }, (_, n) => pool[(n + i * 5) % pool.length].id);
      if (persona && s.personaHost) {
        // She paid to be on the map like any host, so the platform's revenue page has listing fees to show.
        recordListingFee(ctx, hostId, id, s.title, s.featured ?? false);
        doorLists.push({ activityId: id, guestIds, arrived: s.personaHost.arrived });
      } else {
        const a = getActivityView(ctx, id);
        for (const guestId of guestIds) insertTicket(ctx, a, guestId, 'active', null, null);
      }
    }
    return { created: planted.length, doorLists };
  });
}

/**
 * A sample guest gets a ticket the way a real one would: paid for at the
 * checkout, so it shows up in the host's earnings and can be refunded.
 * Returns the ticket, or null if this guest could not get in.
 */
async function buySampleTicket(ctx: Ctx, activityId: number, guestId: number): Promise<number | null> {
  try {
    return await joinSolo(ctx, loadUser(ctx, guestId), activityId, DEMO_CARD);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    // Turned away like anyone would be — say a visitor took the last spot in the meantime. The door list is one name shorter.
    if (err.code !== 'payment_declined') return null;
    // This payment provider has no demo card. Book the sale without a payment, as "Add sample guests" does.
    return ctx.db.tx(() => issueTicket(ctx, getActivityView(ctx, activityId), guestId, null, null));
  }
}

async function fillDoorList(ctx: Ctx, host: UserRow, list: DoorList): Promise<void> {
  const ticketIds: number[] = [];
  for (const guestId of list.guestIds) {
    const ticketId = await buySampleTicket(ctx, list.activityId, guestId);
    if (ticketId !== null) ticketIds.push(ticketId);
  }
  for (const ticketId of ticketIds.slice(0, list.arrived)) setCheckedIn(ctx, host, list.activityId, ticketId, true);
}

const hostsSomethingUpcoming = (ctx: Ctx, userId: number): boolean =>
  Boolean(ctx.db.get(`SELECT 1 FROM activities WHERE host_id = ? AND status = 'active' AND ends_at > ? LIMIT 1`, userId, nowIso(ctx)));

/**
 * The home city. Two things are kept going here, each topped up once it has
 * run out: the sample hosts' activities, and those of the host persona. Hers
 * are all over within a day or two, and she should always have a door list to
 * show and earnings on the way.
 */
async function seedHome(ctx: Ctx, tzOffsetMinutes: number): Promise<void> {
  const { lat, lng } = groundAt(ctx, ctx.config.mapCenter.lat, ctx.config.mapCenter.lng).centre;
  const hostPersona = personaAccount(ctx, 'host');
  const othersDue = upcomingSamplesNear(ctx, { lat, lng }) === 0;
  const hersDue = hostPersona !== undefined && !hostsSomethingUpcoming(ctx, hostPersona.id);
  if (!othersDue && !hersDue) return;
  const only = !hostPersona || (othersDue && hersDue) ? undefined : hersDue ? 'hers' : 'others';
  const { doorLists } = plantSamples(ctx, lat, lng, tzOffsetMinutes, { hostPersona, only });
  if (hostPersona) for (const list of doorLists) await fillDoorList(ctx, hostPersona, list);
}

/** Put the sample activities on the map around a point. Returns how many were created. */
export function seedAround(ctx: Ctx, lat: number, lng: number, tzOffsetMinutes: number): number {
  return plantSamples(ctx, lat, lng, tzOffsetMinutes).created;
}

/**
 * How many sample activities may be on the map at once. The four cities start
 * with 84 between them and the rest of the world with up to 200 more
 * (demo-world.ts), which leaves room for five more places. Without a ceiling
 * the button below would let any visitor of a demo server fill its database,
 * twenty-one activities and their guests at a time.
 */
export const MAX_UPCOMING_SAMPLES = 400;

/** "Drop demo activities here" on the map. */
export function populateAround(ctx: Ctx, lat: number, lng: number, tzOffsetMinutes: number): number {
  requireDemoMode(ctx);
  // In a demo city the question is about the whole city, not the stretch of it the map is looking at.
  const { centre } = groundAt(ctx, lat, lng);
  if (upcomingSamplesNear(ctx, centre) >= 8) throw new HttpError(409, 'There are already sample activities around here.', 'already_populated');
  const everywhere = ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM activities a JOIN users u ON u.id = a.host_id WHERE u.is_demo = 1 AND a.status = 'active' AND a.ends_at > ?`,
    nowIso(ctx),
  )!.n;
  if (everywhere + SAMPLES.length > MAX_UPCOMING_SAMPLES) {
    throw new HttpError(409, 'The map has all the sample activities it can hold for now. There is room again once some of them are over.', 'demo_full');
  }
  return seedAround(ctx, lat, lng, tzOffsetMinutes);
}

// ---- Helpers for trying things alone ---------------------------------------

/** Demo helper for hosts: a few sample guests buy tickets, so the door list and earnings have something to show. */
export function addSampleGuests(ctx: Ctx, host: UserRow, activityId: number): number {
  requireDemoMode(ctx);
  return ctx.db.tx(() => {
    const a = getActivityView(ctx, activityId, host.id);
    if (a.host_id !== host.id) throw new HttpError(403, 'Only the host can do that.', 'forbidden');
    if (a.status !== 'active' || a.ends_at <= nowIso(ctx)) throw new HttpError(409, 'This activity is no longer open.', 'ended');
    // A different handful every time.
    const candidates = sampleGuests(ctx)
      .map((guest) => ({ guest, order: Math.random() }))
      .sort((x, y) => x.order - y.order);
    let added = 0;
    for (const { guest } of candidates) {
      if (added >= 3 || a.capacity - a.taken - added < 1) break;
      if (a.security === 'verified' && !guest.verified) continue;
      if (hasLiveTicket(ctx, a.id, guest.id)) continue;
      // A friend in a group that is still getting in together waits for the group's ticket. One handed out here would
      // be a second ticket for the same person, and the group could not be confirmed any more.
      const inGroup = ctx.db.get(
        `SELECT 1 FROM group_members gm JOIN groups g ON g.id = gm.group_id
         WHERE gm.user_id = ? AND g.activity_id = ? AND g.status IN ('open', 'holding')`,
        guest.id, a.id,
      );
      if (inGroup) continue;
      issueTicket(ctx, a, guest.id, null, null);
      added++;
    }
    if (!added) throw new HttpError(409, 'No room left for more sample guests.', 'full');
    return added;
  });
}

const FRIENDS_PER_ASK = 2;
/** Reasons one particular person cannot join a group — someone else still can. */
const FRIEND_IS_BUSY = ['already_joined', 'in_group', 'is_host'];

/**
 * Demo helper for "party up": friends join the caller's group, so one person
 * can try it without a second device. The friend persona comes first, then
 * sample guests with a verified ID, who are let in wherever an adult is.
 */
export async function addDemoFriends(ctx: Ctx, caller: UserRow, code: string): Promise<void> {
  requireDemoMode(ctx);
  const group = await getGroup(ctx, caller, code);
  if (!group.viewer.isMember) throw new HttpError(403, "You're not in this group.", 'forbidden');
  if (group.status !== 'open') {
    throw new HttpError(409, group.status === 'holding' ? 'Release the hold before bringing more friends.' : 'This group is no longer open.', 'closed');
  }
  const members = new Set(group.members.map((m) => m.user.id));
  const friend = personaAccount(ctx, 'friend');
  const verifiedGuests = sampleGuests(ctx).filter((g) => g.verified).map((g) => g.id);
  // Not who is in the group already, and not who is going anyway: many sample guests hold a ticket for a sample activity.
  const candidates = (friend ? [friend.id, ...verifiedGuests] : verifiedGuests).filter((id) => !members.has(id) && !hasLiveTicket(ctx, group.activity.id, id));

  let added = 0;
  for (const id of candidates) {
    if (added >= FRIENDS_PER_ASK) break;
    try {
      // The ordinary way in, with the ordinary rules: a full group stays full.
      await joinGroup(ctx, loadUser(ctx, id), code);
      added++;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      if (FRIEND_IS_BUSY.includes(err.code)) continue;
      // One friend got in before the group filled up: that is still an answer to "bring friends".
      if (added > 0 && err.code === 'group_full') break;
      throw err;
    }
  }
  if (!added) throw new HttpError(409, 'None of the demo friends is free to join this group.', 'no_friends');
}

/**
 * Demo helper for split payments: while the group's spots are held, everyone
 * else in it who is a persona or a sample guest pays their share with the demo
 * card. Real members are left to pay for themselves.
 */
export async function settleDemoShares(ctx: Ctx, caller: UserRow, code: string): Promise<void> {
  requireDemoMode(ctx);
  const group = await getGroup(ctx, caller, code);
  if (!group.viewer.isMember) throw new HttpError(403, "You're not in this group.", 'forbidden');
  if (group.status !== 'holding' || group.payMode !== 'split') return;
  for (const m of group.members) {
    if (m.paid || m.user.id === caller.id) continue;
    const member = loadUser(ctx, m.user.id);
    if (member.is_demo || isSharedDemoLogin(member)) await payShare(ctx, member, code, DEMO_CARD);
  }
}

// ---- Start-up --------------------------------------------------------------

export interface DemoDataOptions {
  /** Put sample activities in every demo city, not just around the configured map centre. */
  allCities?: boolean;
}

/**
 * On start-up without demo mode: put away what an earlier start in demo mode
 * left behind. Otherwise the Demo login would go on working with a password
 * that is printed in the README, visitors who had stepped into a persona would
 * stay logged in, and the sample activities would stay on the map next to the
 * real ones. Nothing is deleted, and a database that never saw demo mode is
 * not touched: switching demo mode on again brings all of it back.
 */
async function retireDemoData(ctx: Ctx): Promise<void> {
  const demo = ctx.db.get<UserRow>('SELECT * FROM users WHERE email = ?', DEMO_EMAIL);
  // Only while it still has the published password. Someone may have signed up with this address and a password of their own.
  if (demo && demo.password_hash !== NO_PASSWORD && (await verifyPassword(DEMO_PASSWORD, demo.password_hash))) {
    ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', NO_PASSWORD, demo.id);
  }
  // The logins nobody owns: the personas, none of which has a password now.
  const shared = ctx.db
    .all<{ id: number }>(`SELECT id FROM users WHERE password_hash = ? AND email IN (${PERSONAS.map(() => '?').join(', ')})`, NO_PASSWORD, ...PERSONAS.map((p) => p.email))
    .map((u) => u.id);
  for (const id of shared) ctx.db.run('DELETE FROM sessions WHERE user_id = ?', id);

  // What is still coming up from sample hosts and personas is called off the ordinary way, so a member who joined one gets their money back.
  const upcoming = ctx.db
    .all<{ id: number; host_id: number; is_demo: number }>(
      `SELECT a.id, a.host_id, h.is_demo FROM activities a JOIN users h ON h.id = a.host_id WHERE a.status = 'active' AND a.ends_at > ? ORDER BY a.id`,
      nowIso(ctx),
    )
    .filter((a) => a.is_demo === 1 || shared.includes(a.host_id));
  let unsettled = 0;
  for (const a of upcoming) {
    try {
      await cancelActivity(ctx, loadUser(ctx, a.host_id), a.id);
    } catch {
      // It is off the map all the same; what could not be done is a refund.
      unsettled++;
    }
  }
  if (unsettled > 0) console.warn(`WARNING: ${unsettled} sample activities were called off, but not every refund for them went through.`);
}

/**
 * On start-up in demo mode: make sure the personas are there and there is
 * something on the map. Safe to call again at any time — it only adds what is
 * missing, so a place is refilled once its sample activities are all over.
 * Without demo mode it does the opposite and puts the demo away.
 */
export async function ensureDemoData(ctx: Ctx, opts: DemoDataOptions = {}): Promise<void> {
  if (!ctx.config.demoMode) return retireDemoData(ctx);
  await ensurePersonas(ctx);
  // Hosts can add sample guests, and groups bring friends, whether or not anything gets put on the map below.
  ctx.db.tx(() => sampleGuests(ctx));

  const tzOffsetMinutes = ctx.now().getTimezoneOffset();
  await seedHome(ctx, tzOffsetMinutes);
  if (!opts.allCities) return;
  for (const city of ctx.config.demoCities) {
    if (upcomingSamplesNear(ctx, city) === 0) seedAround(ctx, city.lat, city.lng, tzOffsetMinutes);
  }
}
