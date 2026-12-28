import { commissionCents } from '../shared/money';
import type { Security, TicketDTO } from '../shared/types';
import type { UserRow } from './auth';
import { addLedger, getActivityView, PENDING_TTL_MS, toSummary, type ActivityRow, type ActivityView } from './activities';
import { ageOn } from './identity';
import { currencyOf } from './money';
import { HttpError, iso, nowIso, randomCode, type Ctx } from './util';

export interface TicketRow {
  id: number;
  activity_id: number;
  user_id: number;
  group_id: number | null;
  payment_id: number | null;
  code: string;
  price_cents: number;
  fee_cents: number;
  /** The currency the ticket was sold in: the activity's at that moment. Null on a row from before currencies were kept. */
  currency: string | null;
  status: string;
  checked_in_at: string | null;
  created_at: string;
  cancelled_at: string | null;
}

interface PaymentRow {
  id: number;
  user_id: number;
  amount_cents: number;
  currency: string | null;
  provider_ref: string;
}

const pendingCutoff = (ctx: Ctx): string => iso(new Date(ctx.now().getTime() - PENDING_TTL_MS));

export function hasLiveTicket(ctx: Ctx, activityId: number, userId: number): boolean {
  return Boolean(
    ctx.db.get(
      `SELECT 1 FROM tickets WHERE activity_id = ? AND user_id = ? AND (status = 'active' OR (status = 'pending' AND created_at > ?))`,
      activityId, userId, pendingCutoff(ctx),
    ),
  );
}

/** The rules every guest has to pass, whether joining alone or with a group. */
export function assertActivityOpen(ctx: Ctx, a: ActivityRow): void {
  if (a.status !== 'active') throw new HttpError(409, 'This activity was cancelled.', 'cancelled');
  if (a.ends_at <= nowIso(ctx)) throw new HttpError(409, 'This activity is already over.', 'ended');
}

/**
 * Is this person under the activity's age limit? Age is taken from the date of
 * birth on their verified ID and counted on the day the activity starts, by
 * the calendar of the place where it happens.
 */
export function isTooYoung(a: Pick<ActivityRow, 'min_age' | 'starts_at' | 'utc_offset_minutes'>, user: Pick<UserRow, 'birth_date'>): boolean {
  if (a.min_age === null) return false;
  if (!user.birth_date) return true;
  // ageOn reads the UTC date, so the start is moved by the place's distance from UTC to get the local date.
  const localStart = new Date(Date.parse(a.starts_at) + a.utc_offset_minutes * 60_000);
  return ageOn(user.birth_date, localStart) < a.min_age;
}

/** What the guest's screen showed when they pressed Pay: the price for one person, its currency and the guest rules. */
export interface ExpectedTerms {
  priceCents: number;
  currency?: string;
  security?: Security;
  minAge?: number | null;
}

/**
 * A host may change the price and the guest rules until the first spot is taken, which can be after
 * a guest opened the page. The guest agreed to what they saw, so a payment that comes with those
 * terms is stopped when they no longer hold. Callers inside the server that pass nothing are not checked.
 */
export function assertTermsUnchanged(ctx: Ctx, a: ActivityRow, expected: ExpectedTerms | undefined): void {
  if (!expected) return;
  const same =
    expected.priceCents === a.price_cents &&
    // A pin moved across a border keeps the number and changes what it is a number of.
    (expected.currency === undefined || expected.currency === currencyOf(ctx, a)) &&
    (expected.security === undefined || expected.security === a.security) &&
    (expected.minAge === undefined || expected.minAge === a.min_age);
  if (!same) throw new HttpError(409, 'The host changed the price or the guest rules. Have another look before you pay.', 'terms_changed');
}

export function assertCanJoin(ctx: Ctx, a: ActivityRow, user: UserRow): void {
  assertActivityOpen(ctx, a);
  if (a.host_id === user.id) throw new HttpError(409, "You're hosting this one.", 'is_host');
  if (a.security === 'verified' && !user.id_verified_at) {
    throw new HttpError(403, 'This host only lets in guests with a verified ID. Verify yours to join.', 'id_required');
  }
  if (isTooYoung(a, user)) throw new HttpError(403, `This activity is for ages ${a.min_age} and up.`, 'too_young');
  if (hasLiveTicket(ctx, a.id, user.id)) throw new HttpError(409, 'You already have a spot.', 'already_joined');
}

export function insertTicket(ctx: Ctx, a: ActivityRow, userId: number, status: 'pending' | 'active', groupId: number | null, paymentId: number | null): number {
  // A crashed checkout may have left an expired placeholder behind; clear it so the unique index doesn't block a retry.
  ctx.db.run(`DELETE FROM tickets WHERE activity_id = ? AND user_id = ? AND status = 'pending' AND created_at <= ?`, a.id, userId, pendingCutoff(ctx));
  return ctx.db.run(
    `INSERT INTO tickets (activity_id, user_id, group_id, payment_id, code, price_cents, fee_cents, currency, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    a.id, userId, groupId, paymentId, randomCode(8), a.price_cents, commissionCents(a.price_cents, ctx.config.commissionBps), currencyOf(ctx, a), status, nowIso(ctx),
  ).lastId;
}

/** Book the sale: the host earns the price minus the platform's cut, the platform earns the cut. Both in the activity's currency. */
function recordSale(ctx: Ctx, a: ActivityRow, ticketId: number): void {
  if (a.price_cents === 0) return;
  const currency = currencyOf(ctx, a);
  // The cut is rounded in the smallest unit of the currency: to the cent, or to the yen.
  const fee = commissionCents(a.price_cents, ctx.config.commissionBps);
  addLedger(ctx, { userId: a.host_id, kind: 'earning', amountCents: a.price_cents - fee, currency, affectsBalance: true, activityId: a.id, ticketId, memo: `Ticket sold · ${a.title}` });
  addLedger(ctx, { userId: null, kind: 'commission', amountCents: fee, currency, activityId: a.id, ticketId, memo: `Commission · ${a.title}` });
}

/** Create a confirmed ticket. Callers must already have checked the rules and taken the money. Call inside a transaction. */
export function issueTicket(ctx: Ctx, a: ActivityRow, userId: number, groupId: number | null, paymentId: number | null): number {
  const id = insertTicket(ctx, a, userId, 'active', groupId, paymentId);
  recordSale(ctx, a, id);
  return id;
}

interface OwedCharge {
  id: number;
  amount_cents: number;
  provider_ref: string;
}

/** Try to send back one charge that is written down as owed. True once the money is on its way. */
async function sendBackOwed(ctx: Ctx, p: OwedCharge): Promise<boolean> {
  // Claimed first, like a ticket refund, so two attempts at the same moment can't both send the money.
  // Should the server stop right here, the charge stays marked 'refunding' for a person to look into.
  const claimed = ctx.db.run(`UPDATE payments SET status = 'refunding' WHERE id = ? AND status = 'refund_owed'`, p.id).changes === 1;
  if (!claimed) return false;
  try {
    await ctx.payments.refund(p.provider_ref, p.amount_cents);
  } catch (err) {
    console.error(`Refund failed for payment ${p.id}`, err);
    ctx.db.run(`UPDATE payments SET status = 'refund_owed' WHERE id = ?`, p.id);
    return false;
  }
  ctx.db.run(`UPDATE payments SET status = 'captured', refunded_cents = amount_cents WHERE id = ?`, p.id);
  return true;
}

interface ChargeToReturn {
  userId: number;
  purpose: 'ticket' | 'group_total';
  amountCents: number;
  currency: string;
  ref: string;
  activityId: number;
  groupId?: number | null;
}

/** Write down money that has to go back to its payer. The housekeeping keeps trying until it has been sent. */
function noteOwed(ctx: Ctx, c: ChargeToReturn): number {
  return ctx.db.run(
    `INSERT INTO payments (user_id, purpose, amount_cents, status, provider, provider_ref, activity_id, group_id, created_at, currency)
     VALUES (?, ?, ?, 'refund_owed', ?, ?, ?, ?, ?, ?)`,
    c.userId, c.purpose, c.amountCents, ctx.payments.name, c.ref, c.activityId, c.groupId ?? null, nowIso(ctx), c.currency,
  ).lastId;
}

/**
 * Send back in full a charge that bought nothing, because the spot was gone by the time the card had
 * been charged. The charge is written down before the attempt, so if the processor can't be reached
 * right now the housekeeping finds it and tries again. Returns what to tell the payer about it.
 */
export async function returnCharge(ctx: Ctx, c: ChargeToReturn): Promise<string> {
  const id = noteOwed(ctx, c);
  const sent = await sendBackOwed(ctx, { id, amount_cents: c.amountCents, provider_ref: c.ref });
  return sent ? 'You have not been charged' : 'Your money is on its way back to you';
}

/** Part of the housekeeping: try again to send back every charge that is still owed. */
export async function retryOwedCharges(ctx: Ctx): Promise<void> {
  const owed = ctx.db.all<OwedCharge>(`SELECT id, amount_cents, provider_ref FROM payments WHERE status = 'refund_owed'`);
  for (const p of owed) await sendBackOwed(ctx, p);
}

/** Join an activity on your own: hold a spot, take the payment, confirm the ticket. */
export async function joinSolo(ctx: Ctx, user: UserRow, activityId: number, method: string, expected?: ExpectedTerms): Promise<number> {
  const { a, ticketId, code } = ctx.db.tx(() => {
    const a = getActivityView(ctx, activityId, user.id);
    assertTermsUnchanged(ctx, a, expected);
    assertCanJoin(ctx, a, user);
    const inGroup = ctx.db.get(
      `SELECT 1 FROM group_members gm JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ? AND g.activity_id = ? AND g.status IN ('open', 'holding')`,
      user.id, a.id,
    );
    if (inGroup) throw new HttpError(409, "You're in a group for this activity. Get in together, or leave the group to join on your own.", 'in_group');
    if (a.capacity - a.taken < 1) throw new HttpError(409, 'This activity is full.', 'full');
    // Free activities are confirmed straight away; paid ones hold the spot while the payment goes through.
    const ticketId = insertTicket(ctx, a, user.id, a.price_cents === 0 ? 'active' : 'pending', null, null);
    // The number of a cleared placeholder is handed out again, even to the same person. Its code never is,
    // so number and code together say "the placeholder of this checkout" and not somebody's later one.
    const { code } = ctx.db.get<{ code: string }>('SELECT code FROM tickets WHERE id = ?', ticketId)!;
    return { a, ticketId, code };
  });
  if (a.price_cents === 0) return ticketId;

  const currency = currencyOf(ctx, a);
  const release = () => ctx.db.run(`DELETE FROM tickets WHERE id = ? AND code = ? AND status = 'pending'`, ticketId, code);
  const charge = await ctx.payments.authorize({ amountCents: a.price_cents, currency, method, description: `OTS: ${a.title}` });
  if (!charge.ok) {
    release();
    throw new HttpError(402, charge.message, 'payment_declined');
  }
  try {
    await ctx.payments.capture(charge.ref);
  } catch (err) {
    release();
    throw err;
  }
  // From here on the money has been taken. No ticket means no money: this sends it back in full.
  const giveBack = (): Promise<string> => {
    release();
    return returnCharge(ctx, { userId: user.id, purpose: 'ticket', amountCents: a.price_cents, currency, ref: charge.ref, activityId: a.id });
  };

  // The payment took a moment, and things can have changed meanwhile. Look again before handing out the ticket.
  const confirm = (): string | null => {
    const now = getActivityView(ctx, a.id, user.id);
    if (now.status !== 'active') return 'The host cancelled this activity while you were paying.';
    if (now.ends_at <= nowIso(ctx)) return 'This activity ended while you were paying.';
    // A placeholder keeps its spot for a while only. Once it is older, everything else treats it as gone:
    // the spot can be sold again and its guest can join a group. So the checkout must treat it as gone too.
    const held = ctx.db.get<{ created_at: string }>(`SELECT created_at FROM tickets WHERE id = ? AND code = ? AND status = 'pending'`, ticketId, code);
    if (!held || held.created_at <= pendingCutoff(ctx)) return 'The payment took too long, so your spot was no longer held.';

    const paymentId = ctx.db.run(
      `INSERT INTO payments (user_id, purpose, amount_cents, status, provider, provider_ref, activity_id, created_at, currency)
       VALUES (?, 'ticket', ?, 'captured', ?, ?, ?, ?, ?)`,
      user.id, a.price_cents, ctx.payments.name, charge.ref, a.id, nowIso(ctx), currency,
    ).lastId;
    ctx.db.run(`UPDATE tickets SET status = 'active', payment_id = ? WHERE id = ?`, paymentId, ticketId);
    addLedger(ctx, { userId: user.id, kind: 'ticket', amountCents: -a.price_cents, currency, activityId: a.id, ticketId, memo: `Ticket · ${a.title}` });
    recordSale(ctx, a, ticketId);
    return null;
  };
  let lost: string | null;
  try {
    lost = ctx.db.tx(confirm);
  } catch (err) {
    // The ticket could not be written. Whatever went wrong, the money must not stay with us.
    await giveBack();
    throw err;
  }
  if (lost) throw new HttpError(409, `${lost} ${await giveBack()}.`, 'spot_lost');
  return ticketId;
}

/** Undo what recordSale booked: the host's earning and the platform's cut, in the currency the ticket was sold in. Call inside a transaction. */
function reverseSale(ctx: Ctx, t: TicketRow, a: ActivityRow): void {
  const host = t.price_cents - t.fee_cents;
  const currency = currencyOf(ctx, t);
  addLedger(ctx, { userId: a.host_id, kind: 'earning_reversal', amountCents: -host, currency, affectsBalance: true, activityId: a.id, ticketId: t.id, memo: `Ticket refunded · ${a.title}` });
  addLedger(ctx, { userId: null, kind: 'commission_reversal', amountCents: -t.fee_cents, currency, activityId: a.id, ticketId: t.id, memo: `Commission returned · ${a.title}` });
}

/**
 * Cancel one confirmed ticket and send the money back to whoever paid for it.
 * The ticket is flipped first so two simultaneous requests can't both refund it.
 */
export async function refundTicket(ctx: Ctx, t: TicketRow, a: ActivityRow): Promise<void> {
  const claimed = ctx.db.run(`UPDATE tickets SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'active'`, nowIso(ctx), t.id).changes === 1;
  if (!claimed || t.price_cents === 0) return;

  if (t.payment_id === null) {
    // A ticket handed out without a payment (the demo's sample guests) has no money to send back. But if its
    // sale was booked, the host's earning and the platform's cut have to come off the books all the same.
    const sold = ctx.db.get(`SELECT 1 FROM ledger WHERE user_id = ? AND ticket_id = ? AND kind = 'earning'`, a.host_id, t.id);
    if (sold) ctx.db.tx(() => reverseSale(ctx, t, a));
    return;
  }

  const payment = ctx.db.get<PaymentRow>('SELECT id, user_id, amount_cents, currency, provider_ref FROM payments WHERE id = ?', t.payment_id)!;
  // A refund goes back in the currency the money came in.
  const currency = currencyOf(ctx, payment);
  const bookRefund = () => {
    ctx.db.run('UPDATE payments SET refunded_cents = refunded_cents + ? WHERE id = ?', t.price_cents, payment.id);
    addLedger(ctx, { userId: payment.user_id, kind: 'refund', amountCents: t.price_cents, currency, activityId: a.id, ticketId: t.id, memo: `Refund · ${a.title}` });
    reverseSale(ctx, t, a);
  };
  // After a refund that failed: make the ticket live again, so the refund can be asked for once more.
  const putBack = (): boolean => {
    // While the refund was tried the spot was free, and someone else may have taken the last one.
    const now = getActivityView(ctx, a.id);
    if (now.capacity - now.taken < 1) return false;
    try {
      ctx.db.run(`UPDATE tickets SET status = 'active', cancelled_at = NULL WHERE id = ?`, t.id);
      return true;
    } catch {
      // The guest has booked this activity again in the meantime, and nobody holds two tickets for one activity.
      return false;
    }
  };
  try {
    await ctx.payments.refund(payment.provider_ref, t.price_cents);
  } catch (err) {
    console.error(`Refund failed for ticket ${t.id}`, err);
    if (putBack()) throw new HttpError(502, 'The refund could not be processed. Please try again.', 'refund_failed');
    // The ticket can't come back, so it stays cancelled and its money is written down as owed. It is still sent.
    ctx.db.tx(() => {
      bookRefund();
      noteOwed(ctx, { userId: payment.user_id, purpose: 'ticket', amountCents: t.price_cents, currency, ref: payment.provider_ref, activityId: a.id, groupId: t.group_id });
    });
    return;
  }

  ctx.db.tx(bookRefund);
}

/**
 * Paid tickets can be handed back for a full refund until the cut-off; free ones until the activity ends.
 * A ticket the host has checked in at the door counts as used and stays.
 */
export function isRefundable(ctx: Ctx, t: Pick<TicketRow, 'status' | 'price_cents' | 'checked_in_at'>, a: Pick<ActivityRow, 'status' | 'starts_at' | 'ends_at'>): boolean {
  if (t.status !== 'active' || a.status !== 'active') return false;
  if (t.checked_in_at !== null) return false;
  const now = ctx.now().getTime();
  if (Date.parse(a.ends_at) <= now) return false;
  return t.price_cents === 0 || now < Date.parse(a.starts_at) - ctx.config.refundCutoffMinutes * 60_000;
}

export async function cancelTicket(ctx: Ctx, user: UserRow, ticketId: number): Promise<void> {
  const t = ctx.db.get<TicketRow>('SELECT * FROM tickets WHERE id = ? AND user_id = ?', ticketId, user.id);
  if (!t) throw new HttpError(404, 'That ticket does not exist.', 'not_found');
  if (t.status !== 'active') throw new HttpError(409, 'This ticket is no longer active.', 'not_active');
  const a = getActivityView(ctx, t.activity_id, user.id);
  // Once the host has called the activity off, a ticket that is still live is one whose refund could not
  // be sent yet. Its guest is owed that money whatever the clock or the door list says, and may ask for it.
  if (a.status === 'active') {
    if (t.checked_in_at !== null) throw new HttpError(409, 'This ticket was checked in at the door, so it can no longer be cancelled.', 'checked_in');
    if (!isRefundable(ctx, t, a)) {
      const hours = ctx.config.refundCutoffMinutes / 60;
      throw new HttpError(409, `Refunds close ${hours} hours before the start, so this ticket can no longer be cancelled.`, 'refund_closed');
    }
  }
  await refundTicket(ctx, t, a);
}

export function toTicketDTO(ctx: Ctx, t: TicketRow, a: ActivityView, viewerId: number): TicketDTO {
  const groupCode = t.group_id ? (ctx.db.get<{ code: string }>('SELECT code FROM groups WHERE id = ?', t.group_id)?.code ?? null) : null;
  return {
    id: t.id,
    code: t.code,
    status: t.status === 'active' ? 'active' : 'cancelled',
    priceCents: t.price_cents,
    currency: currencyOf(ctx, t),
    checkedInAt: t.checked_in_at,
    createdAt: t.created_at,
    groupCode,
    refundable: isRefundable(ctx, t, a),
    activity: toSummary(ctx, a, viewerId),
  };
}

export function listMyTickets(ctx: Ctx, user: UserRow): TicketDTO[] {
  const rows = ctx.db.all<TicketRow>(`SELECT * FROM tickets WHERE user_id = ? AND status IN ('active', 'cancelled') ORDER BY id DESC LIMIT 200`, user.id);
  return rows.map((t) => toTicketDTO(ctx, t, getActivityView(ctx, t.activity_id, user.id), user.id));
}
