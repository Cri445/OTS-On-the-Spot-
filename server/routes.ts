import express, { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { CATEGORY_IDS, TAG_IDS, VIBE_IDS } from '../shared/catalog';
import { createActivity, listActivities, updateActivity, type ActivityFilters } from './activities';
import { endSession, hashPassword, isAdmin, loadUser, pickAvatarColor, requireUser, sameSecret, sessionKey, startSession, toMe, verifyPassword, type UserRow } from './auth';
import { cancelTicket, joinSolo, listMyTickets } from './booking';
import { publicConfig, simulatedParts } from './config';
import { addDemoFriends, addSampleGuests, afterPasswordLogin, DEMO_PERSONA_IDS, demoPersonaUser, listDemoPersonas, populateAround, requireDemoMode, settleDemoShares } from './demo';
import { createGroup, getGroup, joinGroup, leaveGroup, listMyGroups, lockGroup, payShare, releaseGroupHold, removeMember } from './groups';
import { cancelActivity, checkInByCode, getActivityDetail, getAdminStats, getPublicProfile, getWallet, listAttendees, listHosting, requestPayout, setCheckedIn } from './hosting';
import { IMAGE_TYPES, imageUrl, loadImage, saveImage, setAvatar } from './images';
import { describePlace } from './money';
import { beginSetup, completeChallenge, disable, finishSetup, recoveryCodesLeft, startChallenge } from './twofactor';
import { HttpError, intParam, nowIso, parse, type Ctx } from './util';

const loginSchema = z.object({ email: z.string().max(200), password: z.string().max(200) });

const profileSchema = z.object({
  displayName: z.string().trim().min(2, 'Your name needs at least 2 characters.').max(40).optional(),
  bio: z.string().trim().max(280, 'Keep your bio under 280 characters.').optional(),
});

const verifySchema = z.object({
  legalName: z.string().trim().min(3, 'Enter your full legal name, as on your ID.').max(100),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter your date of birth.'),
});

/** What the page showed when the guest pressed Pay. Sent along so nobody pays a price or accepts guest rules they never saw. */
const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'That is not a currency.');

const expectedTerms = z.object({
  priceCents: z.number().int().min(0),
  currency: currencyCode.optional(),
  security: z.enum(['open', 'verified']).optional(),
  minAge: z.number().int().nullable().optional(),
});

const payBody = z.object({ paymentMethod: z.string().default(''), expected: expectedTerms.optional() });
const lockBody = payBody.extend({ payMode: z.enum(['split', 'leader']).optional() });

const csv = (v: unknown, allowed: readonly string[]): string[] | undefined => {
  if (typeof v !== 'string' || !v) return undefined;
  return v.split(',').filter((x) => allowed.includes(x));
};

function filtersFrom(req: Request): ActivityFilters {
  const q = req.query;
  const num = (v: unknown) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
  const bbox = typeof q.bbox === 'string' ? q.bbox.split(',').map(Number) : [];
  return {
    categories: csv(q.category, CATEGORY_IDS),
    vibes: csv(q.vibe, VIBE_IDS),
    tags: csv(q.tags, TAG_IDS),
    free: q.free === '1',
    maxPriceCents: num(q.maxPrice),
    // What the amount is an amount of. An activity priced in other money is compared through OTS's table of prices.
    priceCurrency: typeof q.currency === 'string' && /^[A-Z]{3}$/.test(q.currency) ? q.currency : undefined,
    verifiedOnly: q.security === 'verified',
    from: date(q.from),
    to: date(q.to),
    q: typeof q.q === 'string' && q.q.trim() ? q.q.trim().slice(0, 80) : undefined,
    minSpots: num(q.minSpots),
    bbox: bbox.length === 4 && bbox.every(Number.isFinite) ? (bbox as [number, number, number, number]) : undefined,
  };
}

export function buildRouter(ctx: Ctx): Router {
  const r = Router();
  const { db } = ctx;

  const registerSchema = z.object({
    email: z.email('Enter a valid e-mail address.').max(200),
    password: z.string().min(8, 'Use a password with at least 8 characters.').max(200),
    displayName: z.string().trim().min(2, 'Tell us what to call you (at least 2 characters).').max(40),
    ageConfirmed: z.literal(true, `You need to be ${ctx.config.minAccountAge} or older to use OTS.`),
    adminSetupCode: z.string().max(200).optional(),
  });

  // Uploads arrive as the raw bytes of the image. The reader stops a little above the largest picture that is accepted.
  const rawImage = express.raw({ type: IMAGE_TYPES, limit: '2mb' });
  // Goes in front of the reader, so the server never takes in an upload from someone who is not logged in.
  const loggedIn: RequestHandler = (req, _res, next) => {
    requireUser(req);
    next();
  };

  r.get('/config', (_req, res) => {
    res.json(publicConfig(ctx.config, ctx.payments.methods(), simulatedParts(ctx.payments, ctx.identity), listDemoPersonas(ctx)));
  });

  // Which country a point on the map lies in, and what is charged there: the currency, the listing fees and the
  // price limits. The host form asks while the pin is being set. The outlines of the countries are kept here, on
  // the server, so the pages stay small. `country` is what the address search said; it is believed only near that country.
  r.get('/place', (req, res) => {
    // Degrees as plain decimal numbers and nothing else: to Number(), "" and " " are 0 and "0x10" is 16.
    const degrees = (said: unknown): number => (typeof said === 'string' && /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(said) ? Number(said) : NaN);
    const lat = degrees(req.query.lat);
    const lng = degrees(req.query.lng);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
      throw new HttpError(400, 'Say where: a latitude and a longitude.', 'validation');
    }
    const said = typeof req.query.country === 'string' && /^[A-Za-z]{2}$/.test(req.query.country) ? req.query.country : undefined;
    res.json({ place: describePlace(ctx, lat, lng, said) });
  });

  // ---- Accounts ----------------------------------------------------------

  r.post('/auth/register', async (req, res) => {
    const input = parse(registerSchema, req.body);
    // An admin address opens the revenue page, and signing up proves nothing about who owns an address.
    // So the first to claim one has to know the set-up code as well.
    if (ctx.config.adminEmails.includes(input.email.toLowerCase())) {
      const code = ctx.config.adminSetupCode;
      if (!code || !sameSecret(input.adminSetupCode ?? '', code)) throw new HttpError(403, 'This address is reserved.', 'reserved');
    }
    if (db.get('SELECT 1 FROM users WHERE email = ?', input.email)) {
      throw new HttpError(409, 'There is already an account with that e-mail. Try logging in.', 'email_taken');
    }
    const hash = await hashPassword(input.password);
    const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n;
    const id = db.run(
      'INSERT INTO users (email, password_hash, display_name, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)',
      input.email.toLowerCase(), hash, input.displayName, pickAvatarColor(count), nowIso(ctx),
    ).lastId;
    startSession(ctx, req, res, id);
    res.status(201).json({ user: toMe(ctx, loadUser(ctx, id)) });
  });

  r.post('/auth/login', async (req, res) => {
    const input = parse(loginSchema, req.body);
    const found = db.get<UserRow>('SELECT * FROM users WHERE email = ?', input.email.trim());
    // Hash even when the account doesn't exist so the response time doesn't reveal which e-mails are registered.
    const ok = await verifyPassword(input.password, found?.password_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AA==');
    if (!found || !ok) throw new HttpError(401, 'Wrong e-mail or password.', 'bad_credentials');
    const user = afterPasswordLogin(ctx, found);
    if (user.totp_enabled_at) {
      // Password is right, but this account also wants a code. No session yet.
      res.json({ twoFactor: { ticket: startChallenge(ctx, user.id) } });
      return;
    }
    startSession(ctx, req, res, user.id);
    res.json({ user: toMe(ctx, user) });
  });

  r.post('/auth/login/verify', (req, res) => {
    const input = parse(z.object({ ticket: z.string().min(10).max(200), code: z.string().min(6, 'Enter the 6-digit code.').max(20) }), req.body);
    const user = completeChallenge(ctx, input.ticket, input.code);
    startSession(ctx, req, res, user.id);
    res.json({ user: toMe(ctx, user) });
  });

  r.post('/auth/logout', (req, res) => {
    endSession(ctx, req, res);
    res.json({ ok: true });
  });

  r.get('/me', (req, res) => {
    res.json({ user: req.user ? toMe(ctx, req.user) : null });
  });

  r.patch('/me', (req, res) => {
    const user = requireUser(req);
    const input = parse(profileSchema, req.body);
    db.run('UPDATE users SET display_name = ?, bio = ? WHERE id = ?', input.displayName ?? user.display_name, input.bio ?? user.bio, user.id);
    res.json({ user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  r.post('/me/avatar', loggedIn, rawImage, (req, res) => {
    const user = requireUser(req);
    setAvatar(ctx, user.id, saveImage(ctx, user.id, 'avatar', req.body));
    res.status(201).json({ user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  r.delete('/me/avatar', (req, res) => {
    const user = requireUser(req);
    setAvatar(ctx, user.id, null);
    res.json({ user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  // ---- Two-step login ----------------------------------------------------

  r.post('/me/2fa/setup', async (req, res) => {
    const user = requireUser(req);
    const input = parse(z.object({ password: z.string('Enter your password.').max(200) }), req.body ?? {});
    res.json(await beginSetup(ctx, user, input.password));
  });

  r.post('/me/2fa/enable', (req, res) => {
    const user = requireUser(req);
    const input = parse(z.object({ code: z.string().min(6, 'Enter the 6-digit code.').max(12) }), req.body);
    const recoveryCodes = finishSetup(ctx, user, input.code, sessionKey(req));
    res.json({ recoveryCodes, user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  r.post('/me/2fa/disable', async (req, res) => {
    const user = requireUser(req);
    const input = parse(z.object({ password: z.string().max(200) }), req.body);
    await disable(ctx, user, input.password);
    res.json({ user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  r.get('/me/2fa', (req, res) => {
    const user = requireUser(req);
    res.json({ enabled: Boolean(user.totp_enabled_at), recoveryCodesLeft: recoveryCodesLeft(ctx, user.id) });
  });

  // ---- Pictures ----------------------------------------------------------

  r.post('/images', loggedIn, rawImage, (req, res) => {
    const id = saveImage(ctx, requireUser(req).id, 'venue', req.body);
    res.status(201).json({ id, url: imageUrl(id) });
  });

  r.get('/images/:id', (req, res) => {
    const image = loadImage(ctx, req.params.id);
    if (!image) throw new HttpError(404, 'Not found', 'not_found');
    res
      // Ids are random and an image never changes, so browsers may keep it for good.
      .set('Cache-Control', 'public, max-age=31536000, immutable')
      // Some pictures of the sample content are SVG drawings, which can carry script. Opened on its own,
      // an image gets a locked box: nothing in it runs, loads or is taken for another kind of file.
      .set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .set('X-Content-Type-Options', 'nosniff')
      .type(image.mime)
      .send(Buffer.from(image.bytes));
  });

  r.get('/users/:id', (req, res) => {
    res.json({ profile: getPublicProfile(ctx, intParam(req.params.id, 'member'), req.user?.id) });
  });

  r.post('/me/verify-id', async (req, res) => {
    const user = requireUser(req);
    const input = parse(verifySchema, req.body);
    const result = await ctx.identity.verify(input, ctx.now(), ctx.config.minAccountAge);
    if (!result.ok) throw new HttpError(422, result.message, 'id_rejected');
    db.run('UPDATE users SET legal_name = ?, birth_date = ?, id_verified_at = ? WHERE id = ?', input.legalName, input.birthDate, nowIso(ctx), user.id);
    res.json({ user: toMe(ctx, loadUser(ctx, user.id)) });
  });

  // ---- Activities --------------------------------------------------------

  r.get('/activities', (req, res) => {
    res.json({ activities: listActivities(ctx, req.user?.id, filtersFrom(req)) });
  });

  r.post('/activities', async (req, res) => {
    const id = await createActivity(ctx, requireUser(req), req.body);
    res.status(201).json({ id });
  });

  r.get('/activities/:id', (req, res) => {
    res.json({ activity: getActivityDetail(ctx, intParam(req.params.id), req.user) });
  });

  r.patch('/activities/:id', (req, res) => {
    const user = requireUser(req);
    const id = intParam(req.params.id);
    updateActivity(ctx, user, id, req.body);
    res.json({ activity: getActivityDetail(ctx, id, user) });
  });

  r.post('/activities/:id/cancel', async (req, res) => {
    await cancelActivity(ctx, requireUser(req), intParam(req.params.id));
    res.json({ ok: true });
  });

  r.post('/activities/:id/join', async (req, res) => {
    const user = requireUser(req);
    const id = intParam(req.params.id);
    const body = parse(payBody, req.body ?? {});
    await joinSolo(ctx, user, id, body.paymentMethod, body.expected);
    res.status(201).json({ activity: getActivityDetail(ctx, id, user) });
  });

  r.post('/activities/:id/groups', (req, res) => {
    res.status(201).json({ code: createGroup(ctx, requireUser(req), intParam(req.params.id)) });
  });

  // ---- Hosting -----------------------------------------------------------

  r.get('/hosting', (req, res) => {
    res.json({ activities: listHosting(ctx, requireUser(req)) });
  });

  r.get('/activities/:id/attendees', (req, res) => {
    res.json({ attendees: listAttendees(ctx, requireUser(req), intParam(req.params.id)) });
  });

  r.post('/activities/:id/attendees/:ticketId/checkin', (req, res) => {
    const body = parse(z.object({ checkedIn: z.boolean() }), req.body);
    setCheckedIn(ctx, requireUser(req), intParam(req.params.id), intParam(req.params.ticketId, 'ticket'), body.checkedIn);
    res.json({ ok: true });
  });

  r.post('/checkin', (req, res) => {
    const body = parse(z.object({ code: z.string().min(4, 'Enter the code on the ticket.').max(40) }), req.body);
    res.json(checkInByCode(ctx, requireUser(req), body.code));
  });

  // ---- Tickets -----------------------------------------------------------

  r.get('/tickets', (req, res) => {
    const user = requireUser(req);
    res.json({ tickets: listMyTickets(ctx, user), groups: listMyGroups(ctx, user) });
  });

  r.post('/tickets/:id/cancel', async (req, res) => {
    await cancelTicket(ctx, requireUser(req), intParam(req.params.id, 'ticket'));
    res.json({ ok: true });
  });

  // ---- Groups ------------------------------------------------------------

  r.get('/groups/:code', async (req, res) => {
    res.json({ group: await getGroup(ctx, requireUser(req), req.params.code) });
  });

  r.post('/groups/:code/join', async (req, res) => {
    const user = requireUser(req);
    await joinGroup(ctx, user, req.params.code);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  r.post('/groups/:code/leave', async (req, res) => {
    await leaveGroup(ctx, requireUser(req), req.params.code);
    res.json({ ok: true });
  });

  r.post('/groups/:code/remove', async (req, res) => {
    const user = requireUser(req);
    const body = parse(z.object({ userId: z.number().int() }), req.body);
    removeMember(ctx, user, req.params.code, body.userId);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  r.post('/groups/:code/lock', async (req, res) => {
    const user = requireUser(req);
    const body = parse(lockBody, req.body ?? {});
    await lockGroup(ctx, user, req.params.code, body.payMode, body.paymentMethod, body.expected);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  r.post('/groups/:code/pay', async (req, res) => {
    const user = requireUser(req);
    const body = parse(payBody, req.body ?? {});
    await payShare(ctx, user, req.params.code, body.paymentMethod, body.expected);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  r.post('/groups/:code/release', async (req, res) => {
    const user = requireUser(req);
    await releaseGroupHold(ctx, user, req.params.code);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  // ---- Money -------------------------------------------------------------

  r.get('/wallet', (req, res) => {
    res.json({ wallet: getWallet(ctx, requireUser(req)) });
  });

  // A payout is one amount of one currency. Which one has to be said only when there is money in several.
  r.post('/wallet/payout', (req, res) => {
    const user = requireUser(req);
    const body = parse(z.object({ currency: currencyCode.optional() }), req.body ?? {});
    const paid = requestPayout(ctx, user, body.currency);
    res.json({ ...paid, wallet: getWallet(ctx, user) });
  });

  r.get('/admin/stats', (req, res) => {
    const user = requireUser(req);
    if (!isAdmin(ctx, user)) throw new HttpError(403, 'Admins only.', 'forbidden');
    res.json({ stats: getAdminStats(ctx) });
  });

  // ---- Demo helpers (only when DEMO_MODE is on) --------------------------

  // Become one of the ready-made demo people. The one demo helper that needs no login — it is one.
  r.post('/demo/login-as', (req, res) => {
    requireDemoMode(ctx);
    const body = parse(z.object({ persona: z.enum(DEMO_PERSONA_IDS, 'Pick one of the demo personas.') }), req.body);
    const user = demoPersonaUser(ctx, body.persona);
    startSession(ctx, req, res, user.id);
    res.json({ user: toMe(ctx, user) });
  });

  r.post('/demo/populate', (req, res) => {
    requireDemoMode(ctx);
    requireUser(req);
    const body = parse(
      z.object({ lat: z.number().min(-85).max(85), lng: z.number().min(-180).max(180), tzOffsetMinutes: z.number().int().min(-900).max(900).default(0) }),
      req.body,
    );
    res.status(201).json({ created: populateAround(ctx, body.lat, body.lng, body.tzOffsetMinutes) });
  });

  r.post('/demo/activities/:id/guests', (req, res) => {
    requireDemoMode(ctx);
    res.status(201).json({ added: addSampleGuests(ctx, requireUser(req), intParam(req.params.id)) });
  });

  r.post('/demo/groups/:code/friends', async (req, res) => {
    requireDemoMode(ctx);
    const user = requireUser(req);
    await addDemoFriends(ctx, user, req.params.code);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  r.post('/demo/groups/:code/settle', async (req, res) => {
    requireDemoMode(ctx);
    const user = requireUser(req);
    await settleDemoShares(ctx, user, req.params.code);
    res.json({ group: await getGroup(ctx, user, req.params.code) });
  });

  return r;
}
