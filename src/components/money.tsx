import { Fragment, type ReactNode } from 'react';
import { currencyName } from '../../shared/money';
import { useApp } from '../app-context';
import './money.css';

/*
 * Figures that exist once for each currency: a host's balances, what the
 * platform has made. An activity is priced in the money of the country its
 * pin is in, so one person can earn francs in Zürich and dollars in New York,
 * and those are never added up. Each currency gets its own set of figures.
 */

interface InCurrency {
  currency: string;
}

/**
 * One block for every currency. With one currency there is nothing to tell
 * apart: the block is shown as it is, with no heading. With several, each
 * stands under the name of its currency.
 */
export function PerCurrency<T extends InCurrency>({ sets, children }: { sets: T[]; children: (set: T) => ReactNode }) {
  if (sets.length <= 1) return <>{sets.map((set) => <Fragment key={set.currency}>{children(set)}</Fragment>)}</>;
  return (
    <>
      {sets.map((set) => (
        <section key={set.currency} className="moneyset" data-currency={set.currency}>
          <h2 className="moneyset__title">
            {capitalised(currencyName(set.currency, 'en'))} <span className="moneyset__code">{set.currency}</span>
          </h2>
          {children(set)}
        </section>
      ))}
    </>
  );
}

/**
 * The same figure in every currency there is, where there is room for one
 * value only: "$9.50", or "CHF 38" above "$9.50". Each amount is a line of
 * its own, and nothing is added up.
 */
export function Amounts<T extends InCurrency>({ sets, of }: { sets: T[]; of: (set: T) => number }) {
  const { money } = useApp();
  if (sets.length === 1) return <>{money(of(sets[0]), sets[0].currency)}</>;
  return (
    <span className="amounts">
      {sets.map((set) => (
        <span key={set.currency} data-currency={set.currency}>
          {money(of(set), set.currency)}
        </span>
      ))}
    </span>
  );
}

/** "CHF 38", "CHF 38 and $9.50", "CHF 38, ¥3,514 and $9.50": amounts that are named side by side, not summed. */
export function listAmounts(amounts: string[]): string {
  if (amounts.length <= 1) return amounts.join('');
  return `${amounts.slice(0, -1).join(', ')} and ${amounts[amounts.length - 1]}`;
}

const capitalised = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);
