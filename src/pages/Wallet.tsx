import { useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Banknote, Wallet as WalletIcon } from 'lucide-react';
import { Link } from 'react-router';
import type { LedgerEntry, WalletDTO } from '../../shared/types';
import { api, errorMessage, post } from '../api';
import { useApp } from '../app-context';
import { PerCurrency } from '../components/money';
import { DemoNote, Empty, LoadState, Spinner, Stat, cx } from '../components/ui';
import { formatDateTime } from '../lib/format';
import { getDemoRuntime } from '../lib/demo-runtime';
import { useLoad } from '../lib/use-load';

const KIND_LABEL: Record<string, string> = {
  earning: 'Ticket sold',
  earning_reversal: 'Ticket refunded',
  payout: 'Payout',
  ticket: 'Ticket bought',
  refund: 'Refund',
  listing_fee: 'Listing fee',
  commission: 'Commission',
  commission_reversal: 'Commission returned',
};

export function EntryList({ entries }: { entries: LedgerEntry[] }) {
  const { money } = useApp();
  return (
    <ul className="entries">
      {entries.map((e) => (
        <li key={e.id}>
          <span className={cx('entries__icon', e.amountCents >= 0 ? 'is-in' : 'is-out')} aria-hidden>
            {e.amountCents >= 0 ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
          </span>
          <div>
            <strong>{KIND_LABEL[e.kind] ?? e.kind}</strong>
            {/* Two pieces, so that a long memo is cut short and the date is not. The dot between them is drawn by the stylesheet; the space is for whoever has the row read out. */}
            <span className="muted entries__about">
              <span className="entries__memo">{e.memo.replace(/^[^·]*· /, '') || '—'}</span>{' '}
              <span className="entries__when">{formatDateTime(e.createdAt)}</span>
            </span>
          </div>
          <span className={cx('entries__amount', e.amountCents >= 0 && 'is-in')}>
            {e.amountCents >= 0 ? '+' : '−'}
            {money(Math.abs(e.amountCents), e.currency)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What hosting has earned, what can be paid out, and every charge and refund on the account. */
export function Wallet() {
  const { money, config, toast, refreshAll } = useApp();
  const runtime = getDemoRuntime();
  // The currency that is being paid out, while it is.
  const [busy, setBusy] = useState<string | null>(null);
  const { data: wallet, error, loading, reload, setData } = useLoad(() => api<{ wallet: WalletDTO }>('/wallet').then((r) => r.wallet), []);

  if (!wallet) {
    return (
      <div className="page">
        <LoadState loading={loading} error={error} onRetry={reload} />
      </div>
    );
  }

  /** A payout is one amount of one currency: francs earned in Zürich and dollars earned in New York go out one by one. */
  async function payout(currency: string) {
    setBusy(currency);
    try {
      const res = await post<{ amountCents: number; currency: string; wallet: WalletDTO }>('/wallet/payout', { currency });
      setData(res.wallet);
      toast(`${money(res.amountCents, res.currency)} is on its way to your bank.`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  }

  // One button for every currency with money waiting. With none, the one button there always was, switched off.
  const ready = wallet.balances.filter((b) => b.availableCents > 0);
  const payable = ready.length > 0 ? ready : wallet.balances.slice(0, 1);
  const payoutButtons = payable.map((b) => (
    <button key={b.currency} className="btn btn--primary" onClick={() => payout(b.currency)} disabled={busy !== null || b.availableCents <= 0}>
      {busy === b.currency ? <Spinner /> : <Banknote size={18} aria-hidden />} Pay out {b.availableCents > 0 ? money(b.availableCents, b.currency) : ''}
    </button>
  ));

  return (
    <div className="page">
      <h1 className="pagetitle">Wallet</h1>

      <PerCurrency sets={wallet.balances}>
        {(b) => (
          <div className="stats">
            <Stat label="Ready to pay out" value={money(b.availableCents, b.currency)} hint="From activities that have ended" tone="spot" />
            <Stat label="Pending" value={money(b.pendingCents, b.currency)} hint="Released when the activity ends" />
            <Stat label="Paid out" value={money(b.paidOutCents, b.currency)} hint={`${money(b.earnedCents, b.currency)} earned in total`} />
          </div>
        )}
      </PerCurrency>

      <div className="payout">
        <div>
          <strong>Pay out to your bank</strong>
          <p className="muted">
            You keep {100 - config.commissionBps / 100}% of every ticket. Earnings are held until the activity is over, so guests can be refunded if plans change.
            {wallet.balances.length > 1 && ' Each currency is paid out by itself, in the money it was earned in.'}
          </p>
        </div>
        {payoutButtons.length > 1 ? <div className="payout__buttons">{payoutButtons}</div> : payoutButtons}
      </div>
      {config.simulated.payments && (
        <DemoNote label={config.demoMode ? undefined : 'Simulated payouts.'}>
          Payouts are recorded but no money is transferred. A live version would send them through a payment processor.
          {runtime && wallet.balances.some((b) => b.pendingCents > 0) && (
            <>
              {' '}
              Don't want to wait for the activity to end?{' '}
              <button
                className="link"
                onClick={() => {
                  runtime.skipTime(30);
                  refreshAll();
                }}
              >
                Skip ahead a day
              </button>
            </>
          )}
        </DemoNote>
      )}

      <section>
        <h2>Activity</h2>
        {wallet.entries.length === 0 ? (
          <Empty icon={WalletIcon} title="Nothing here yet">
            <p>Ticket purchases, listing fees, earnings and refunds will show up here.</p>
            <Link to="/host" className="btn btn--primary">
              Host an activity
            </Link>
          </Empty>
        ) : (
          <EntryList entries={wallet.entries} />
        )}
      </section>
    </div>
  );
}
