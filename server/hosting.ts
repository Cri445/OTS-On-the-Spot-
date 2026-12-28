import type { ActivityDetail, AdminMoney, AdminStats, Attendee, HostingItem, LedgerEntry, PublicProfile, WalletBalance, WalletDTO } from '../shared/types';
import { toPublicUser, type UserRow } from './auth';
import { addLedger, clockOfPlace, getActivityView, toSummary, type ActivityView } from './activities';
import { isTooYoung, refundTicket, retryOwedCharges, toTicketDTO, type TicketRow } from './booking';
import { imageUrl } from './images';
import { closeGroupsOf, viewerGroup } from './groups';
import { currencyOf, currencySql, say } from './money';
import { HttpError, iso, nowIso, type Ctx } from './util';

export function getActivityDetail(ctx: Ctx, id: number, viewer?: UserRow): ActivityDetail {
  const a = getActivityView(ctx, id, viewer?.id);
  const isHost = viewer?.id === a.host_id;
  const ticketRow = viewer
    ? ctx.db.get<TicketRow>(`SELECT * FROM tickets WHERE activity_id = ? AND user_id = ? AND status = 'active'`, a.id, viewer.id)
    : undefined;
  const going = ctx.db.all<{ display_name: string; avatar_color: string; avatar_image: string | null }>(
    `SELECT u.display_name, u.avatar_color, u.avatar_image FROM tickets t JOIN users u ON u.id = t.user_id
     WHERE t.activity_id = ? AND t.status = 'active' ORDER BY t.id`,
    a.id,
  );
  const seesNames = isHost || Boolean(ticketRow);
  return {
    ...toSummary(ctx, a, viewer?.id),
    description: a.description,
    hideExact: Boolean(a.hide_exact),
    goingCount: going.length,
    going: seesNames ? going.map((g) => ({ displayName: g.display_name, avatarColor: g.avatar_color, avatarUrl: imageUrl(g.avatar_image) })) : null,
    photos: (JSON.parse(a.photos) as string[]).map((id) => ({ id, url: imageUrl(id)! })),
    refundableUntil: iso(new Date(Date.parse(a.starts_at) - ctx.config.refundCutoffMinutes * 60_000)),
    viewer: {
      isHost,
      tooYoung: Boolean(viewer?.id_verified_at) && !isHost && isTooYoung(a, viewer!),
      ticket: ticketRow && viewer ? toTicketDTO(ctx, ticketRow, a, viewer.id) : null,
      group: viewer && !isHost ? viewerGroup(ctx, viewer.id, a.id) : null,
    },
  };
}

function hostedActivity(ctx: Ctx, host: UserRow, id: number): ActivityView {
  const a = getActivityView(ctx, id, host.id);
  if (a.host_id !== host.id) throw new HttpError(403, 'Only the host can do that.', 'forbidden');
  return a;
}

/** Tickets of an activity that have not been cancelled and refunded yet. */
const liveTickets = (ctx: Ctx, activityId: number): TicketRow[] =>
  ctx.db.all<TicketRow>(`SELECT * FROM tickets WHERE activity_id = ? AND status = 'active'`, activityId);

/**
 * The host calls it off: every guest gets a full refund and the pin comes off the map.
 * If a refund could not be sent, calling it off again sends the ones that are still owed.
 */
export async function cancelActivity(ctx: Ctx, host: UserRow, id: number): Promise<void> {
  const a = hostedActivity(ctx, host, id);
  if (a.status === 'active') {
    if (a.ends_at <= nowIso(ctx)) throw new HttpError(409, 'This activity is already over.', 'ended');
    // Flip the status first so nobody can join while the refunds go out.
    ctx.db.run(`UPDATE activities SET status = 'cancelled', cancelled_at = ? WHERE id = ?`, nowIso(ctx), a.id);
    ctx.db.run(`DELETE FROM tickets WHERE activity_id = ? AND status = 'pending'`, a.id);
    await closeGroupsOf(ctx, a.id);
  } else if (liveTickets(ctx, a.id).length === 0) {
    throw new HttpError(409, 'This activity is already cancelled.', 'cancelled');
  }

  const tickets = liveTickets(ctx, a.id);
  let failed = 0;
  for (const t of tickets) {
    try {
      await refundTicket(ctx, t, a);
    } catch {
      failed++;
    }
  }
  if (failed) throw new HttpError(502, `The activity is cancelled, but ${failed} refund(s) could not be processed yet.`, 'refund_failed');
}

/**
 * Part of the housekeeping: a ticket that is still live on a cancelled activity is a refund that
 * could not be sent when the host called it off. Try each of them again, so "not yet" comes true
 * without anyone having to ask. The same goes for charges that bought nothing and are owed back.
 */
export async function retryOwedRefunds(ctx: Ctx): Promise<void> {
  await retryOwedCharges(ctx);
  const owed = ctx.db.all<TicketRow>(
    `SELECT t.* FROM tickets t JOIN activities a ON a.id = t.activity_id WHERE a.status = 'cancelled' AND t.status = 'active'`,
  );
  for (const t of owed) {
    try {
      await refundTicket(ctx, t, getActivityView(ctx, t.activity_id));
    } catch {
      /* still out of reach; the next round tries again */
    }
  }
}

/** The door list: who has a ticket, and who has arrived. */
export function listAttendees(ctx: Ctx, host: UserRow, id: number): Attendee[] {
  const a = hostedActivity(ctx, host, id);
  const rows = ctx.db.all<TicketRow & { display_name: string; avatar_color: string; avatar_image: string | null; id_verified_at: string | null; legal_name: string | null; group_code: string | null }>(
    `SELECT t.*, u.display_name, u.avatar_color, u.avatar_image, u.id_verified_at, u.legal_name, g.code AS group_code
     FROM tickets t JOIN users u ON u.id = t.user_id LEFT JOIN groups g ON g.id = t.group_id
     WHERE t.activity_id = ? AND t.status = 'active' ORDER BY t.id`,
    a.id,
  );
  return rows.map((r) => ({
    ticketId: r.id,
    code: r.code,
    displayName: r.display_name,
    avatarColor: r.avatar_color,
    avatarUrl: imageUrl(r.avatar_image),
    verified: Boolean(r.id_verified_at),
    // Legal names are only shared for ID-required activities — guests are told so before they join.
    legalName: a.security === 'verified' ? r.legal_name : null,
    groupCode: r.group_code,
    priceCents: r.price_cents,
    currency: currencyOf(ctx, r),
    checkedInAt: r.checked_in_at,
    joinedAt: r.created_at,
  }));
}

export function setCheckedIn(ctx: Ctx, host: UserRow, activityId: number, ticketId: number, checkedIn: boolean): void {
  const a = hostedActivity(ctx, host, activityId);
  const changed = ctx.db.run(
    `UPDATE tickets SET checked_in_at = ? WHERE id = ? AND activity_id = ? AND status = 'active'`,
    checkedIn ? nowIso(ctx) : null, ticketId, a.id,
  ).changes;
  if (!changed) throw new HttpError(404, 'That ticket is not on this door list.', 'not_found');
}

/** Check someone in by the code on their ticket (typed in, or from the QR link). */
export function checkInByCode(
  ctx: Ctx,
  host: UserRow,
  rawCode: string,
): { attendee: Attendee; activityId: number; activityTitle: string; utcOffsetMinutes: number | null; alreadyCheckedIn: boolean } {
  const code = rawCode.replace(/[^a-z0-9]/gi, '').toUpperCase();
  const t = ctx.db.get<TicketRow>('SELECT * FROM tickets WHERE code = ?', code);
  // Same answer for "no such code" and "someone else's event", so codes can't be probed.
  const a = t ? getActivityView(ctx, t.activity_id, host.id) : undefined;
  if (!t || !a || a.host_id !== host.id) throw new HttpError(404, 'No ticket with that code for an activity you host.', 'not_found');
  if (t.status !== 'active') throw new HttpError(409, 'That ticket was cancelled.', 'not_active');
  const already = t.checked_in_at !== null;
  if (!already) ctx.db.run('UPDATE tickets SET checked_in_at = ? WHERE id = ?', nowIso(ctx), t.id);
  const attendee = listAttendees(ctx, host, a.id).find((x) => x.ticketId === t.id)!;
  // With the clock of the place, so that the hour somebody arrived is written the way the door list writes it.
  return { attendee, activityId: a.id, activityTitle: a.title, utcOffsetMinutes: clockOfPlace(a), alreadyCheckedIn: already };
}

/** A member's public page: who they are and what they're hosting. Never includes e-mail, legal name or age. */
export function getPublicProfile(ctx: Ctx, userId: number, viewerId?: number): PublicProfile {
  const user = ctx.db.get<UserRow>('SELECT * FROM users WHERE id = ?', userId);
  if (!user) throw new HttpError(404, 'That member does not exist.', 'not_found');
  const ids = ctx.db.all<{ id: number }>(`SELECT id FROM activities WHERE host_id = ? AND status = 'active' AND ends_at > ? ORDER BY starts_at LIMIT 50`, userId, nowIso(ctx));
  return {
    user: toPublicUser(user),
    bio: user.bio,
    memberSince: user.created_at,
    activities: ids.map(({ id }) => toSummary(ctx, getActivityView(ctx, id, viewerId), viewerId)),
  };
}

export function listHosting(ctx: Ctx, host: UserRow): HostingItem[] {
  const ids = ctx.db.all<{ id: number }>('SELECT id FROM activities WHERE host_id = ? ORDER BY starts_at DESC LIMIT 200', host.id);
  return ids.map(({ id }) => {
    const a = getActivityView(ctx, id, host.id);
    const s = ctx.db.get<{ sold: number; checked: number; gross: number; fees: number }>(
      `SELECT COUNT(*) AS sold, COUNT(checked_in_at) AS checked, COALESCE(SUM(price_cents), 0) AS gross, COALESCE(SUM(fee_cents), 0) AS fees
       FROM tickets WHERE activity_id = ? AND status = 'active'`,
      id,
    )!;
    // Every live ticket of an activity is in the activity's currency: place and price are locked from the first one on.
    return { ...toSummary(ctx, a, host.id), sold: s.sold, checkedIn: s.checked, grossCents: s.gross, netCents: s.gross - s.fees };
  });
}

interface LedgerRow {
  id: number;
  kind: string;
  amount_cents: number;
  currency: string | null;
  affects_balance: number;
  memo: string;
  activity_id: number | null;
  created_at: string;
}

const toEntry = (ctx: Ctx, r: LedgerRow): LedgerEntry => ({
  id: r.id,
  kind: r.kind,
  amountCents: r.amount_cents,
  currency: currencyOf(ctx, r),
  affectsBalance: Boolean(r.affects_balance),
  memo: r.memo,
  activityId: r.activity_id,
  createdAt: r.created_at,
});

/**
 * A host's money, one set of figures for each currency they have listed or
 * earned in: francs and dollars are never added up. What they paid as a guest
 * is in the entries only. Earnings are "available" only once
 * their activity has taken place. Until it ends they stay "pending", because
 * guests can still be refunded. The earnings of a cancelled activity are never
 * paid out: each is taken back when its ticket is refunded, and one whose
 * refund is still owed stays pending until then.
 */
export function getWallet(ctx: Ctx, user: UserRow): WalletDTO {
  const rows = ctx.db.all<{ currency: string; balance: number; pending: number; earned: number; paid_out: number }>(
    `SELECT ${currencySql('l')} AS currency,
       SUM(CASE WHEN l.affects_balance = 1 THEN l.amount_cents ELSE 0 END) AS balance,
       SUM(CASE WHEN l.kind IN ('earning', 'earning_reversal') AND NOT (a.status = 'active' AND a.ends_at <= ?) THEN l.amount_cents ELSE 0 END) AS pending,
       SUM(CASE WHEN l.kind IN ('earning', 'earning_reversal') THEN l.amount_cents ELSE 0 END) AS earned,
       -SUM(CASE WHEN l.kind = 'payout' THEN l.amount_cents ELSE 0 END) AS paid_out
     FROM ledger l LEFT JOIN activities a ON a.id = l.activity_id
     WHERE l.user_id = ? AND (l.affects_balance = 1 OR l.kind IN ('earning', 'earning_reversal', 'payout', 'listing_fee'))
     GROUP BY 1 ORDER BY MAX(l.id) DESC`,
    ctx.config.currency, nowIso(ctx), user.id,
  );
  const balances: WalletBalance[] = rows.map((r) => ({ currency: r.currency, availableCents: r.balance - r.pending, pendingCents: r.pending, paidOutCents: r.paid_out, earnedCents: r.earned }));
  // Somebody who has earned nothing yet still gets figures to look at.
  if (balances.length === 0) balances.push({ currency: ctx.config.currency, availableCents: 0, pendingCents: 0, paidOutCents: 0, earnedCents: 0 });
  const entries = ctx.db.all<LedgerRow>('SELECT * FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 100', user.id);
  return { balances, entries: entries.map((e) => toEntry(ctx, e)) };
}

/**
 * Pay out everything that's available in one currency. Without a currency it
 * pays out the one there is money in, and asks which when there are several:
 * a payout is one amount of one currency. In demo mode this just records it;
 * a real build would move the money here.
 */
export function requestPayout(ctx: Ctx, user: UserRow, currency?: string): { amountCents: number; currency: string } {
  return ctx.db.tx(() => {
    const ready = getWallet(ctx, user).balances.filter((b) => b.availableCents > 0);
    if (currency === undefined && ready.length > 1) {
      const amounts = ready.map((b) => say(b.availableCents, b.currency)).join(' and ');
      throw new HttpError(409, `You have ${amounts} ready. Pay out one currency at a time.`, 'choose_currency');
    }
    const balance = currency === undefined ? ready[0] : ready.find((b) => b.currency === currency);
    if (!balance) throw new HttpError(409, 'There is nothing available to pay out yet.', 'nothing_available');
    addLedger(ctx, { userId: user.id, kind: 'payout', amountCents: -balance.availableCents, currency: balance.currency, affectsBalance: true, memo: 'Payout to your bank' });
    return { amountCents: balance.availableCents, currency: balance.currency };
  });
}

// Which tickets the platform's figures count: every one that was sold. The guests a sample activity is put on the
// map with were never sold a ticket (no payment, no commission), so they are the one thing left out. A ticket for a
// sample activity that somebody bought since counts like any other: its commission is in the ledger, and the sales
// figure shown next to the commission has to agree with it.
const SOLD = `JOIN activities a ON a.id = t.activity_id JOIN users h ON h.id = a.host_id JOIN users b ON b.id = t.user_id
  WHERE NOT (h.is_demo = 1 AND b.is_demo = 1 AND t.group_id IS NULL)`;

/** What the platform itself has made: listing fees plus its cut of every ticket, for each currency by itself. */
export function getAdminStats(ctx: Ctx): AdminStats {
  const n = (sql: string, ...params: (string | number)[]) => ctx.db.get<{ n: number }>(sql, ...params)!.n;
  const money = new Map<string, AdminMoney>();
  const of = (currency: string): AdminMoney => {
    if (!money.has(currency)) money.set(currency, { currency, listingFeesCents: 0, commissionCents: 0, ticketVolumeCents: 0, payoutsCents: 0 });
    return money.get(currency)!;
  };
  const booked = ctx.db.all<{ currency: string; fees: number; commission: number; payouts: number }>(
    `SELECT ${currencySql('ledger')} AS currency,
       SUM(CASE WHEN user_id IS NULL AND kind = 'listing_fee' THEN amount_cents ELSE 0 END) AS fees,
       SUM(CASE WHEN user_id IS NULL AND kind IN ('commission', 'commission_reversal') THEN amount_cents ELSE 0 END) AS commission,
       -SUM(CASE WHEN kind = 'payout' THEN amount_cents ELSE 0 END) AS payouts
     FROM ledger WHERE user_id IS NULL OR kind = 'payout'
     GROUP BY 1 ORDER BY MAX(id) DESC`,
    ctx.config.currency,
  );
  for (const row of booked) Object.assign(of(row.currency), { listingFeesCents: row.fees, commissionCents: row.commission, payoutsCents: row.payouts });
  const sold = ctx.db.all<{ currency: string; volume: number }>(
    `SELECT ${currencySql('t')} AS currency, SUM(t.price_cents) AS volume FROM tickets t ${SOLD} AND t.status = 'active' GROUP BY 1`,
    ctx.config.currency,
  );
  // Free tickets are no sales: they bring no currency onto the page by themselves.
  for (const row of sold) if (row.volume > 0 || money.has(row.currency)) of(row.currency).ticketVolumeCents = row.volume;
  if (money.size === 0) of(ctx.config.currency);
  return {
    money: [...money.values()],
    users: n('SELECT COUNT(*) AS n FROM users WHERE is_demo = 0'),
    verifiedUsers: n('SELECT COUNT(*) AS n FROM users WHERE is_demo = 0 AND id_verified_at IS NOT NULL'),
    activities: n('SELECT COUNT(*) AS n FROM activities a JOIN users h ON h.id = a.host_id WHERE h.is_demo = 0'),
    upcomingActivities: n(`SELECT COUNT(*) AS n FROM activities a JOIN users h ON h.id = a.host_id WHERE h.is_demo = 0 AND a.status = 'active' AND a.ends_at > ?`, nowIso(ctx)),
    ticketsSold: n(`SELECT COUNT(*) AS n FROM tickets t ${SOLD} AND t.status = 'active'`),
    recent: ctx.db.all<LedgerRow>('SELECT * FROM ledger WHERE user_id IS NULL ORDER BY id DESC LIMIT 30').map((e) => toEntry(ctx, e)),
  };
}
