import { useEffect, useId, useRef, useState, type FormHTMLAttributes, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { BadgeCheck, CloudOff, ShieldCheck, X, type LucideIcon } from 'lucide-react';
import { tagLabel, vibeOf } from '../../shared/catalog';
import { CategoryGlyph, VibeGlyph } from './glyphs';
import { LoadingDial } from './Logo';
import type { ActivitySummary } from '../../shared/types';
import { connection, wordsFor } from '../lib/connection';
import { plural } from '../lib/format';
import { useConnection, usePressed, useSaysItHere } from '../lib/use-connection';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

interface AvatarProps {
  name: string;
  color: string;
  /** Their profile picture; without one we show their initial on their colour. */
  src?: string | null;
  size?: number;
}

export function Avatar({ name, color, src, size = 36 }: AvatarProps) {
  return (
    <span className="avatar" style={{ background: color, width: size, height: size, fontSize: size * 0.42 }} aria-hidden>
      {src ? <img src={src} alt="" loading="lazy" /> : name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

/** Shorthand for the common case of showing a member. */
export function UserAvatar({ user, size }: { user: { displayName: string; avatarColor: string; avatarUrl: string | null }; size?: number }) {
  return <Avatar name={user.displayName} color={user.avatarColor} src={user.avatarUrl} size={size} />;
}

/**
 * The sign that something is being waited for, with its name for a screen reader: the dial of the logo at work
 * (see LoadingDial). 18 pixels beside the words of a button; larger where it stands alone.
 */
export function Spinner({ label = 'Loading', size = 18 }: { label?: string; size?: number }) {
  return (
    <span className="spinner" role="status" aria-label={label}>
      <LoadingDial size={size} />
    </span>
  );
}

/**
 * A wait that has the page to itself: the dial, and under it a line that says what the connection is like once
 * there is something to say (an answer that takes longer than a second, or no connection at all). The line has
 * its place from the start, so nothing moves when the words come. Until then it holds `calm`, which only a
 * screen reader hears and someone who asked for less motion sees: for them the dial stands still, and the words
 * have to say that something is loading.
 *
 * With no connection the wait goes on: what was asked for is asked again by itself when the connection is back
 * (see send in api.ts), and "Try again" asks at once.
 */
export function Waiting({ calm = 'Loading…', size = 56, className }: { calm?: string; size?: number; className?: string }) {
  const state = useConnection();
  useSaysItHere();
  const [pressed, press] = usePressed();
  const words = wordsFor(state);
  const lost = state.reach === 'none';
  return (
    <div className={cx('waiting', className)} role="status">
      <LoadingDial size={size} resting={lost && !state.trying && !pressed} />
      <p className="waiting__words">{words ?? <span className="waiting__calm">{calm}</span>}</p>
      {lost && (
        <button
          type="button"
          className="btn btn--onink btn--sm"
          onClick={() => {
            press();
            connection.tryAgain();
          }}
        >
          Try again
        </button>
      )}
    </div>
  );
}

export function VerifiedBadge({ children = 'ID verified' }: { children?: ReactNode }) {
  return (
    <span className="verified">
      <BadgeCheck size={14} aria-hidden /> {children}
    </span>
  );
}

export function VibeChip({ vibe }: { vibe: string }) {
  const v = vibeOf(vibe);
  return (
    <span className={`tag tag--${v.id}`}>
      <VibeGlyph id={v.id} size={13} /> {v.label}
    </span>
  );
}

/** The little row of labels that describes an activity at a glance. */
export function ActivityTags({ a, max = 3 }: { a: ActivitySummary; max?: number }) {
  return (
    <div className="tags">
      <VibeChip vibe={a.vibe} />
      {a.security === 'verified' && (
        <span className="tag tag--secure">
          <ShieldCheck size={13} aria-hidden /> ID only
        </span>
      )}
      {a.minAge !== null && <span className="tag tag--age">{a.minAge}+</span>}
      {a.tags.slice(0, max).map((t) => (
        <span key={t} className="tag">
          {tagLabel(t)}
        </span>
      ))}
    </div>
  );
}

export function CategoryIcon({ a, size = 'md' }: { a: Pick<ActivitySummary, 'category' | 'vibe'>; size?: 'md' | 'lg' }) {
  return (
    <span className={`caticon caticon--${a.vibe} caticon--${size}`} aria-hidden>
      <CategoryGlyph id={a.category} size={size === 'lg' ? 38 : 24} />
    </span>
  );
}

export function SpotsBar({ a }: { a: Pick<ActivitySummary, 'capacity' | 'spotsLeft'> }) {
  const taken = a.capacity - a.spotsLeft;
  const pct = Math.round((taken / a.capacity) * 100);
  const label = a.spotsLeft === 0 ? 'Full' : a.spotsLeft <= 3 ? `Only ${plural(a.spotsLeft, 'spot')} left` : `${plural(a.spotsLeft, 'spot')} left`;
  return (
    <div className={cx('spots', a.spotsLeft === 0 && 'is-full', a.spotsLeft > 0 && a.spotsLeft <= 3 && 'is-low')}>
      <div className="spots__bar" role="img" aria-label={`${taken} of ${a.capacity} spots taken`}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="spots__label">{label}</span>
    </div>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty__icon" aria-hidden>
        <Icon size={28} />
      </div>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

/** Standard "still loading / failed to load" body for a page. `children` are other ways out, shown below "Try again". */
export function LoadState({ loading, error, onRetry, children }: { loading: boolean; error: string | null; onRetry: () => void; children?: ReactNode }) {
  if (error) {
    return (
      <Empty icon={CloudOff} title="That didn't load">
        <p>{error}</p>
        <button className="btn btn--primary" onClick={onRetry}>
          Try again
        </button>
        {children}
      </Empty>
    );
  }
  if (loading) return <Waiting className="page-loading" />;
  return null;
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'spot' | 'ink' }) {
  return (
    <div className={cx('stat', tone && `stat--${tone}`)}>
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
      {hint && <div className="stat__hint">{hint}</div>}
    </div>
  );
}

interface FormProps extends Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit' | 'onClick' | 'action' | 'method'> {
  /** What sending the form does. Called once per press, after the browser has checked the fields. */
  onSubmit: () => void | Promise<void>;
}

/**
 * Every form of the app is one of these. It never lets the browser submit:
 * inside a sandboxed frame, which is how some hosts show the demo, the browser
 * refuses to, and says nothing to the page about it. So the press on the
 * submit button is taken here instead. Enter in a field comes the same way:
 * the browser turns it into a click on the form's first submit button, unless
 * that button is disabled. A form therefore needs a submit button.
 */
export function Form({ onSubmit, noValidate, children, ...rest }: FormProps) {
  // Set while a handler that returned a promise is still at work, so a second press cannot send the same thing again.
  const busy = useRef(false);

  function run() {
    if (busy.current) return;
    const work = onSubmit();
    if (!(work instanceof Promise)) return;
    busy.current = true;
    void work.finally(() => (busy.current = false));
  }

  function onClick(e: MouseEvent<HTMLFormElement>) {
    const form = e.currentTarget;
    const pressed = e.target instanceof Element ? e.target.closest('button, input') : null;
    if (!(pressed instanceof HTMLButtonElement || pressed instanceof HTMLInputElement)) return;
    // For React a dialog opened from inside the form is inside it, wherever on the page it is drawn. Its buttons are not this form's.
    if (pressed.form !== form || (pressed.type !== 'submit' && pressed.type !== 'image') || e.defaultPrevented) return;
    e.preventDefault();
    if (pressed.matches(':disabled')) return;
    // The browser's own messages for a field that is required or malformed, as when it submits a form itself.
    if (!noValidate && !form.reportValidity()) return;
    run();
  }

  return (
    <form
      {...rest}
      noValidate={noValidate}
      onClick={onClick}
      onSubmit={(e) => {
        // Only reached when a script asks the browser to submit. The fields are checked by then, and the page must not be loaded anew.
        e.preventDefault();
        run();
      }}
    >
      {children}
    </form>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Everything inside a dialog that Tab can stop at, in order. Hidden things (a file input behind a button) don't count. */
const tabStops = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);

/**
 * What every dialog owes the keyboard: focus moves into it when it opens, Tab
 * and Shift+Tab stay inside it, Escape closes it, and focus goes back to
 * whatever opened it. The page behind does not scroll meanwhile.
 */
export function useDialog(panel: RefObject<HTMLElement | null>, onEscape: () => void): void {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // Noted while rendering: a field inside that asks for focus (autoFocus) has already taken it by the time the effect runs.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const start = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    // Leave focus with a field that asked for it; otherwise the dialog itself takes it.
    start.current ??= el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : el;
    if (!el.contains(document.activeElement)) start.current.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return escape.current();
      if (e.key !== 'Tab') return;
      const stops = tabStops(el);
      const active = document.activeElement;
      const first = stops[0] ?? el;
      const last = stops[stops.length - 1] ?? el;
      // Step in from outside, and wrap around at either end, so Tab never reaches the page behind.
      const leaving = !el.contains(active) || (e.shiftKey ? active === first || active === el : active === last);
      if (!leaving) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('no-scroll');
      opener?.focus?.();
    };
  }, [panel, opener]);
}

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** False for a dialog that must be answered with its own button: no X, and Escape or a press beside it does nothing. */
  dismissable?: boolean;
}

export function Modal({ title, onClose, children, footer, dismissable = true }: ModalProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useDialog(panel, () => dismissable && onClose());

  // Drawn straight under <body>, so no sticky or transformed part of the page can end up on top of it.
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // The browser answers a press on something that takes no focus by taking focus away from whatever has it. That
        // would be the button that opened the dialog, which gets focus back as the dialog closes, or the dialog itself if it stays.
        e.preventDefault();
        if (dismissable) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel}>
        <header className="modal__head">
          <h2 id={titleId}>{title}</h2>
          {dismissable && (
            <button className="iconbtn" onClick={onClose} aria-label="Close">
              <X size={20} />
            </button>
          )}
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Shown wherever money or ID checks are simulated, so nobody mistakes the demo
 * for the real thing. `label` replaces the opening words where something is
 * simulated although demo mode is off.
 */
export function DemoNote({ children, label = 'Demo mode.' }: { children: ReactNode; label?: string }) {
  return (
    <p className="demo-note">
      <strong>{label}</strong> {children}
    </p>
  );
}
