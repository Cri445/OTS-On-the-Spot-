import { TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import { localAmount } from '../../shared/money';
import type { AdminStats } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../app-context';
import { PerCurrency, listAmounts } from '../components/money';
import { DemoNote, Empty, LoadState, Stat } from '../components/ui';
import { useLoad } from '../lib/use-load';
import { EntryList } from './Wallet';

/** What OTS itself earns: listing fees plus its cut of every ticket. */
export function Admin() {
  const { money, config } = useApp();
  const { data: s, error, loading, reload } = useLoad(() => api<{ stats: AdminStats }>('/admin/stats').then((r) => r.stats), []);

  if (!s) {
    return (
      <div className="page">
        {/* A member who is not an admin stays one however often they try again: the link is the way on. */}
        <LoadState loading={loading} error={error} onRetry={reload}>
          <Link to="/" className="btn btn--ghost">
            Back to the map
          </Link>
        </LoadState>
      </div>
    );
  }

  /** What a listing costs where this currency is used: OTS's own price there, not an exchange rate. */
  const feeIn = (currency: string, cents: number) => localAmount(cents, config.currency, currency);
  // What went out to hosts, named currency by currency. With nothing paid out yet, a zero in the first.
  const payouts = s.money.filter((m) => m.payoutsCents > 0);
  const paidOut = listAmounts((payouts.length > 0 ? payouts : s.money.slice(0, 1)).map((m) => money(m.payoutsCents, m.currency)));

  return (
    <div className="page">
      <span className="eyebrow">Admin</span>
      <h1 className="pagetitle">Platform revenue</h1>
      {config.demoMode ? (
        <DemoNote>
          These figures come from simulated payments. The guests a sample activity on the map starts out with aren't counted. Every ticket bought since is, and so are Maya's three
          activities with the sample guests on her door lists, so there is something to see.
        </DemoNote>
      ) : (
        config.simulated.payments && <DemoNote label="Simulated payments.">No real money has moved. These figures come from the stand-in that is used until a payment provider is connected.</DemoNote>
      )}

      {/* Revenue in francs and revenue in dollars are two figures, never one: a set for every currency there is money in. */}
      <PerCurrency sets={s.money}>
        {(m) => (
          <div className="stats">
            <Stat label="OTS revenue" value={money(m.listingFeesCents + m.commissionCents, m.currency)} hint="Listing fees + commission" tone="ink" />
            <Stat
              label="Listing fees"
              value={money(m.listingFeesCents, m.currency)}
              hint={`${money(feeIn(m.currency, config.listingFeeCents.standard), m.currency)} standard · ${money(feeIn(m.currency, config.listingFeeCents.featured), m.currency)} featured`}
            />
            <Stat label={`Commission (${config.commissionBps / 100}%)`} value={money(m.commissionCents, m.currency)} hint={`on ${money(m.ticketVolumeCents, m.currency)} of ticket sales`} />
          </div>
        )}
      </PerCurrency>
      <div className="stats">
        <Stat label="Members" value={s.users} hint={`${s.verifiedUsers} ID-verified`} />
        <Stat label="Activities listed" value={s.activities} hint={`${s.upcomingActivities} on the map now`} />
        <Stat label="Tickets sold" value={s.ticketsSold} hint={`${paidOut} paid out to hosts`} />
      </div>

      <section>
        <h2>Latest revenue</h2>
        {s.recent.length === 0 ? (
          <Empty icon={TrendingUp} title="No revenue yet">
            <p>Host an activity or buy a ticket and it shows up here.</p>
          </Empty>
        ) : (
          <EntryList entries={s.recent} />
        )}
      </section>
    </div>
  );
}
