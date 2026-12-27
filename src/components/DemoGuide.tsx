import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Banknote, DoorOpen, FastForward, IdCard, MapPin, Play, RotateCcw, Smartphone, Ticket, Users, type LucideIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { ActivitySummary, DemoPersonaId, HostingItem, Me } from '../../shared/types';
import { api, errorMessage, post } from '../api';
import { forgetDemoWelcome, useApp } from '../app-context';
import { getDemoRuntime } from '../lib/demo-runtime';
import { install, useInstallState, type InstallState } from '../lib/install';
import { requestFlyTo } from '../lib/map-jump';
import { Avatar, Modal, Spinner, cx } from './ui';

/** How to put the app on the home screen, for each way a browser offers it. */
const INSTALL_HOW: Record<Exclude<InstallState, 'unavailable'>, string> = {
  installed: 'It opens like any other app, and works without a connection too.',
  offer: 'It then opens like any other app, full screen, and works without a connection too.',
  'by-hand-ios': 'In Safari, tap Share, then “Add to Home Screen”. It then opens like any other app, and works without a connection too.',
  'by-hand': 'Choose “Install” or “Add to Home Screen” in your browser’s menu. It then opens like any other app, and works without a connection too.',
};

/**
 * The demo guide: who you are right now, and one-tap ways to see every side of
 * the app — as a guest, in a group, as a 16-year-old at an 18+ door, as a host,
 * and from the platform's books. Only offered in demo mode.
 */
export function DemoGuide({ onClose }: { onClose: () => void }) {
  const { config, user, setUser, toast, playIntro, refreshAll, money } = useApp();
  const navigate = useNavigate();
  const runtime = getDemoRuntime();
  const [busy, setBusy] = useState<string | null>(null);
  const [activities, setActivities] = useState<ActivitySummary[]>([]);

  useEffect(() => {
    api<{ activities: ActivitySummary[] }>('/activities')
      .then((r) => setActivities(r.activities))
      .catch(() => {});
  }, []);

  const current = config.demoPersonas.find((p) => p.name === user?.displayName)?.id ?? null;
  const nameOf = (id: DemoPersonaId) => config.demoPersonas.find((p) => p.id === id)?.name ?? id;

  // Prefer what is around the home city, so the shortcuts land where the map opens.
  const home = activities.filter((a) => Math.abs(a.lat - config.mapCenter.lat) < 0.2 && Math.abs(a.lng - config.mapCenter.lng) < 0.3);
  const pool = home.length ? home : activities;
  // Each shortcut is taken as one of the personas, and nobody can join what they host themselves:
  // an activity the visitor has put on the map as that persona is left out.
  const notHostedBy = (id: DemoPersonaId) => (a: ActivitySummary) => a.host.displayName !== nameOf(id);
  const roomy = pool.filter((a) => a.priceCents > 0 && a.security === 'open' && a.spotsLeft >= 4).filter(notHostedBy('you'));
  const toJoin = roomy[0];
  const toGroup = roomy[1] ?? roomy[0];
  const adultsOnly = pool.filter(notHostedBy('teen')).find((a) => (a.minAge ?? 0) >= 18 && a.spotsLeft > 0);
  const sixteenUp = pool.filter(notHostedBy('teen')).find((a) => a.minAge === 16 && a.spotsLeft > 0);

  async function become(id: DemoPersonaId): Promise<void> {
    if (current === id) return;
    const res = await post<{ user: Me }>('/demo/login-as', { persona: id });
    setUser(res.user);
  }

  /** Run a shortcut: become the right person, do the thing, go to the screen it returns, close the guide. */
  async function run(key: string, as: DemoPersonaId | null, action: () => Promise<string | void> | string | void): Promise<void> {
    setBusy(key);
    try {
      if (as) await become(as);
      const to = await action();
      if (to) navigate(to);
      onClose();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function switchTo(id: DemoPersonaId): Promise<void> {
    setBusy(`persona-${id}`);
    try {
      await become(id);
      toast(`You're now ${nameOf(id)}.`, 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function startGroupWithFriends(): Promise<string> {
    const { code } = await post<{ code: string }>(`/activities/${toGroup!.id}/groups`);
    await post(`/demo/groups/${code}/friends`);
    return `/g/${code}`;
  }

  async function mayasDoor(): Promise<string> {
    const { activities: hosted } = await api<{ activities: HostingItem[] }>('/hosting');
    const busiest = hosted.filter((a) => a.status === 'active' && Date.parse(a.endsAt) > Date.now()).sort((a, b) => b.sold - a.sold)[0];
    return busiest ? `/a/${busiest.id}/door` : '/hosting';
  }

  function skipAhead(): void {
    runtime!.skipTime(30);
    refreshAll();
    toast('A day and a bit later: finished activities have paid out to their hosts.', 'info');
    onClose();
  }

  const installState = useInstallState();

  async function putOnHomeScreen(): Promise<void> {
    if (await install()) toast('OTS is on your home screen.', 'ok');
  }

  const Try = ({ id, icon: Icon, title, children, actions }: { id: string; icon: LucideIcon; title: string; children: ReactNode; actions: ReactNode }) => (
    <li className="try" key={id}>
      <span className="try__icon" aria-hidden>
        <Icon size={20} />
      </span>
      <div className="try__text">
        <strong>{title}</strong>
        <p>{children}</p>
        {actions ? <div className="try__actions">{actions}</div> : null}
      </div>
    </li>
  );

  const go = (key: string, label: string, as: DemoPersonaId | null, action: () => Promise<string | void> | string | void, enabled = true) => (
    <button className="btn btn--ghost btn--sm" onClick={() => run(key, as, action)} disabled={busy !== null || !enabled}>
      {busy === key ? <Spinner /> : null}
      {label} <ArrowRight size={15} aria-hidden />
    </button>
  );

  return (
    <Modal title="Demo guide" onClose={onClose}>
      <p className="lede">
        Everything here is simulated: no real money moves and no real ID is checked.{runtime ? ' It all runs in this browser — nothing you do leaves it.' : ''} Become someone, then try a side of the app.
      </p>

      <section className="guide__section">
        <h3>Who are you?</h3>
        <ul className="personas">
          {config.demoPersonas.map((p) => (
            <li key={p.id}>
              <button className={cx('persona', current === p.id && 'is-on')} onClick={() => switchTo(p.id)} disabled={busy !== null} aria-pressed={current === p.id}>
                <Avatar name={p.name} color="#0a1650" src={p.avatarUrl} size={44} />
                <span>
                  <strong>
                    {p.name}
                    {current === p.id && <span className="tag tag--featured">You</span>}
                  </strong>
                  <small>{p.blurb}</small>
                </span>
                {busy === `persona-${p.id}` && <Spinner />}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="guide__section">
        <h3>Things to try</h3>
        <ul className="tries">
          {Try({
            id: 'join',
            icon: Ticket,
            title: 'Join an activity',
            children: 'Pick a spot on the map, pay with the demo card and get a ticket with a QR code.',
            actions: go('join', toJoin ? `Open “${toJoin.title}”` : 'Open one', 'you', () => (toJoin ? `/a/${toJoin.id}` : '/'), Boolean(toJoin)),
          })}
          {Try({
            id: 'group',
            icon: Users,
            title: 'Party up with friends',
            children: 'Start a group with two sample friends, then lock in: everyone gets a spot, or nobody is charged.',
            actions: go('group', 'Start a group', 'you', startGroupWithFriends, Boolean(toGroup)),
          })}
          {Try({
            id: 'age',
            icon: IdCard,
            title: 'See an age limit at work',
            children: `Become ${nameOf('teen')}, who is 16 and ID-verified. The 16+ door opens for him; the 18+ door does not.`,
            actions: (
              <>
                {go('age-18', 'Try an 18+ activity', 'teen', () => `/a/${adultsOnly!.id}`, Boolean(adultsOnly))}
                {go('age-16', 'Try a 16+ one', 'teen', () => `/a/${sixteenUp!.id}`, Boolean(sixteenUp))}
              </>
            ),
          })}
          {Try({
            id: 'host',
            icon: DoorOpen,
            title: 'Run the door as a host',
            children: `Become ${nameOf('host')}. Her activities already have guests: check them in by name, code or QR, and download the list.`,
            actions: go('host', 'Open her door list', 'host', mayasDoor),
          })}
          {Try({
            id: 'new',
            icon: MapPin,
            title: 'Put your own plans on the map',
            children: `Title, photos, price, who can join. A pin costs ${money(config.listingFeeCents.standard)} — of demo money.`,
            actions: go('new', 'Host an activity', current ? null : 'you', () => '/host'),
          })}
          {Try({
            id: 'money',
            icon: Banknote,
            title: 'Follow the money',
            children: `Hosts keep ${100 - config.commissionBps / 100}% of each ticket once their activity is over; OTS keeps ${config.commissionBps / 100}% plus the listing fees.`,
            actions: (
              <>
                {go('wallet', `${nameOf('host')}'s wallet`, 'host', () => '/wallet')}
                {go('admin', 'What OTS earned', 'you', () => '/admin')}
                {runtime && (
                  <button className="btn btn--ghost btn--sm" onClick={skipAhead} disabled={busy !== null}>
                    <FastForward size={15} aria-hidden /> Skip ahead a day
                  </button>
                )}
              </>
            ),
          })}
          {/* Only for the demo that runs in the browser, which keeps a copy of itself there, and only where that copy can be installed at all: not the one-file copy, not inside a frame. */}
          {runtime &&
            installState !== 'unavailable' &&
            Try({
              id: 'install',
              icon: Smartphone,
              title: installState === 'installed' ? 'OTS is on your home screen' : 'Keep OTS on your home screen',
              children: INSTALL_HOW[installState],
              actions:
                installState === 'offer' ? (
                  <button className="btn btn--ghost btn--sm" onClick={putOnHomeScreen}>
                    Install OTS <ArrowRight size={15} aria-hidden />
                  </button>
                ) : null,
            })}
        </ul>
      </section>

      {config.demoCities.length > 0 && (
        <section className="guide__section">
          <h3>Other cities</h3>
          <div className="chipwrap">
            {config.demoCities.map((c) => (
              <button
                key={c.id}
                className="chip"
                onClick={() => {
                  requestFlyTo(c);
                  navigate('/');
                  onClose();
                }}
              >
                {c.name}
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="guide__foot">
        <button
          className="btn btn--text"
          onClick={() => {
            onClose();
            playIntro();
          }}
        >
          <Play size={15} aria-hidden /> Replay the opening
        </button>
        {runtime && (
          <button
            className="btn btn--text btn--danger"
            onClick={() => {
              forgetDemoWelcome();
              void runtime.reset();
            }}
          >
            <RotateCcw size={15} aria-hidden /> Start the demo over
          </button>
        )}
      </div>
    </Modal>
  );
}
