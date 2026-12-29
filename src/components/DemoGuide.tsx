import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Banknote, DoorOpen, FastForward, Hourglass, IdCard, MapPin, Play, RotateCcw, Smartphone, Ticket, Users, WifiOff, type LucideIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { ActivitySummary, DemoPersonaId, GroupListItem, HostingItem, Me, TicketDTO } from '../../shared/types';
import { api, errorMessage, post } from '../api';
import { useApp } from '../app-context';
import { getDemoRuntime, type SimulatedConnection } from '../lib/demo-runtime';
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

/** A shortcut that has nothing to open right now. Its message tells the visitor why. */
class NothingToOpen extends Error {}

/**
 * A walkthrough takes a few minutes: paying, or getting a group together and
 * locking in. An activity that ends before then would cut it short with
 * "This activity is already over.", so the shortcuts only fall back on those.
 */
const TIME_TO_TRY_MS = 30 * 60_000;

/** The map as one person finds it. */
interface Standing {
  /** Whose view this is. */
  userId: number;
  /** What is on, best first: the home city's activities, then the other cities', and last what is about to end. */
  on: ActivitySummary[];
  /** The ones this person hosts, holds a ticket for or is in a group for. None of those lets them join once more. */
  theirs: Set<number>;
}

/** What each shortcut looks for on the map, and what to call it when there is none. */
const WANTED = {
  // Open to everyone and not free, so the visitor gets to pay with the demo card.
  join: { what: 'activity with a ticket to buy', fits: (a: ActivitySummary) => a.security === 'open' && a.priceCents > 0 && a.spotsLeft > 0 },
  // The visitor and two friends, and the activity should not look sold out once they are in.
  group: { what: 'activity with room for a group of three', fits: (a: ActivitySummary) => a.security === 'open' && a.priceCents > 0 && a.spotsLeft >= 4 },
  // With a spot left, so that the page turns the teenager away for his age and not for being full.
  adults: { what: '18+ activity with a free spot', fits: (a: ActivitySummary) => (a.minAge ?? 0) >= 18 && a.spotsLeft > 0 },
  sixteen: { what: '16+ activity with a free spot', fits: (a: ActivitySummary) => a.minAge === 16 && a.spotsLeft > 0 },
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
  const [standing, setStanding] = useState<Standing | null>(null);

  const current = config.demoPersonas.find((p) => p.name === user?.displayName)?.id ?? null;
  const nameOf = (id: DemoPersonaId) => config.demoPersonas.find((p) => p.id === id)?.name ?? id;

  /**
   * Look at the map as this person. A shortcut is taken as one of the personas,
   * and the visitor may have been that persona before: what they joined, the
   * groups they are in and what they put on the map themselves all turn them
   * away at the door ("You already have a spot.", "You're hosting this one.").
   * So this is asked anew for whoever the shortcut is taken as, not once for
   * whoever opened the guide.
   */
  async function standingOf(me: Me): Promise<Standing> {
    const [{ activities }, mine] = await Promise.all([
      api<{ activities: ActivitySummary[] }>('/activities'),
      api<{ tickets: TicketDTO[]; groups: GroupListItem[] }>('/tickets'),
    ]);
    const lasts = (a: ActivitySummary) => Date.parse(a.endsAt) > Date.now() + TIME_TO_TRY_MS;
    // What is around the home city comes first, so the shortcuts land where the map opens.
    const atHome = (a: ActivitySummary) => Math.abs(a.lat - config.mapCenter.lat) < 0.2 && Math.abs(a.lng - config.mapCenter.lng) < 0.3;
    return {
      userId: me.id,
      on: [...activities.filter((a) => lasts(a) && atHome(a)), ...activities.filter((a) => lasts(a) && !atHome(a)), ...activities.filter((a) => !lasts(a))],
      theirs: new Set([
        ...activities.filter((a) => a.host.id === me.id).map((a) => a.id),
        ...mine.tickets.filter((t) => t.status === 'active').map((t) => t.activity.id),
        ...mine.groups.map((g) => g.activity.id),
      ]),
    };
  }

  /** The activity a shortcut opens for the person whose map this is. When there is none, the error says why. */
  function pick(kind: keyof typeof WANTED, map: Standing, who: string): ActivitySummary {
    const { what, fits } = WANTED[kind];
    const all = map.on.filter(fits);
    const free = all.filter((a) => !map.theirs.has(a.id));
    // "Join" and "Start a group" like the same activities. The group takes the second one, so that trying one shortcut does not use up the other.
    const found = kind === 'join' ? (free.find(WANTED.group.fits) ?? free[0]) : kind === 'group' ? (free[1] ?? free[0]) : free[0];
    if (found) return found;
    const why = all.length ? `${who} is already hosting, going to or in a group for every ${what} on the map.` : `There is no ${what} on the map right now.`;
    throw new NothingToOpen(runtime ? `${why} “Start the demo over” brings back a full map.` : why);
  }

  // The first shortcut names what it opens. That is only known while the visitor is the persona it is taken as.
  // Asking for it also finds out at once when the visitor's session has run out behind the app, and not halfway through a shortcut.
  const userId = user?.id;
  useEffect(() => {
    if (!user) return;
    let gone = false;
    standingOf(user)
      .then((map) => !gone && setStanding(map))
      .catch(() => {});
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);
  let toJoin: ActivitySummary | undefined;
  if (current === 'you' && standing && standing.userId === userId) {
    try {
      toJoin = pick('join', standing, nameOf('you'));
    } catch {
      // Nothing to name. Pressing the button says why.
    }
  }

  async function become(id: DemoPersonaId): Promise<Me> {
    if (current === id && user) return user;
    const res = await post<{ user: Me }>('/demo/login-as', { persona: id });
    setUser(res.user);
    return res.user;
  }

  /** Run a shortcut: become the right person, do the thing, go to the screen it returns, close the guide. */
  async function run(key: string, as: DemoPersonaId | null, action: (me: Me) => Promise<string | void> | string | void): Promise<void> {
    setBusy(key);
    try {
      const me = as ? await become(as) : user;
      if (!me) return;
      const to = await action(me);
      if (to) navigate(to);
      onClose();
    } catch (err) {
      // Having nothing to open is no failure of the app, so it is not shown as one.
      toast(errorMessage(err), err instanceof NothingToOpen ? 'info' : 'error');
    } finally {
      setBusy(null);
    }
  }

  /** Open an activity of the kind a shortcut is about, one that still has something to show to the person it is taken as. */
  const open = (kind: keyof typeof WANTED, as: DemoPersonaId) => async (me: Me) => `/a/${pick(kind, await standingOf(me), nameOf(as)).id}`;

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

  async function startGroupWithFriends(me: Me): Promise<string> {
    // Never where the visitor has a group already: that one would be handed back, with the hold it may be under and the friends it may be full of.
    const { id } = pick('group', await standingOf(me), nameOf('you'));
    const { code } = await post<{ code: string }>(`/activities/${id}/groups`);
    await post(`/demo/groups/${code}/friends`);
    return `/g/${code}`;
  }

  async function mayasDoor(): Promise<string> {
    const { activities: hosted } = await api<{ activities: HostingItem[] }>('/hosting');
    const busiest = hosted.filter((a) => a.status === 'active' && Date.parse(a.endsAt) > Date.now()).sort((a, b) => b.sold - a.sold)[0];
    if (busiest) return `/a/${busiest.id}/door`;
    // Her activities are all over within a day or two, and a page left open that long is not given new ones.
    toast(`${nameOf('host')} has nothing coming up right now, so there is no door to run. This is everything she has hosted.`, 'info');
    return '/hosting';
  }

  function revenuePage(me: Me): string {
    // A server can name its own admins, and then the Demo login is not one of them.
    if (!me.isAdmin) throw new NothingToOpen(`${nameOf('you')} is not an admin on this server, so the revenue page stays shut.`);
    return '/admin';
  }

  function skipAhead(): void {
    runtime!.skipTime(30);
    refreshAll();
    toast('A day and a bit later: finished activities have paid out to their hosts.', 'info');
    onClose();
  }

  // The simulated connection is the demo's own, not this dialog's: it is as it was left when the guide opens again.
  const [simulated, setSimulated] = useState<SimulatedConnection>(() => runtime?.connection() ?? 'good');
  /** Switch a simulated connection on, or back to the good one. One of them at a time. */
  function simulate(which: Exclude<SimulatedConnection, 'good'>, on: boolean): void {
    const next = on ? which : 'good';
    runtime!.setConnection(next);
    setSimulated(next);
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

  const go = (key: string, label: string, as: DemoPersonaId | null, action: (me: Me) => Promise<string | void> | string | void) => (
    <button className="btn btn--ghost btn--sm" onClick={() => run(key, as, action)} disabled={busy !== null}>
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
            actions: go('join', toJoin ? `Open “${toJoin.title}”` : 'Open one', 'you', open('join', 'you')),
          })}
          {Try({
            id: 'group',
            icon: Users,
            title: 'Party up with friends',
            children: 'Start a group with two sample friends, then lock in: everyone gets a spot, or nobody is charged.',
            actions: go('group', 'Start a group', 'you', startGroupWithFriends),
          })}
          {Try({
            id: 'age',
            icon: IdCard,
            title: 'See an age limit at work',
            children: `Become ${nameOf('teen')}, who is 16 and ID-verified. The 16+ door opens for him; the 18+ door does not.`,
            actions: (
              <>
                {go('age-18', 'Try an 18+ activity', 'teen', open('adults', 'teen'))}
                {go('age-16', 'Try a 16+ one', 'teen', open('sixteen', 'teen'))}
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
            children: `Title, photos, price, who can join. A pin costs ${money(config.listingFeeCents.standard, config.currency)} of demo money, or about as much in local money elsewhere.`,
            // Whoever is logged in hosts as themselves, with or without a persona's name. Only a visitor who is nobody yet becomes one.
            actions: go('new', 'Host an activity', user ? null : 'you', () => '/host'),
          })}
          {Try({
            id: 'money',
            icon: Banknote,
            title: 'Follow the money',
            children: `Hosts keep ${100 - config.commissionBps / 100}% of each ticket once their activity is over; OTS keeps ${config.commissionBps / 100}% plus the listing fees.`,
            actions: (
              <>
                {go('wallet', `${nameOf('host')}'s wallet`, 'host', () => '/wallet')}
                {go('admin', 'What OTS earned', 'you', revenuePage)}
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

      {/* Only where the server is in the page: against a real server the connection is whatever it really is. */}
      {runtime && (
        <section className="guide__section">
          <h3>A bad connection, simulated</h3>
          <p className="fineprint">This demo answers from inside your browser, so it is never slow and never out of reach. These two switches pretend that it is, until you switch them off or load the page again.</p>
          <ul className="tries">
            <li>
              <label className="try simulate">
                <span className="try__icon" aria-hidden>
                  <Hourglass size={20} />
                </span>
                <span className="simulate__text">
                  <strong>Slow connection</strong>
                  <span>Every answer takes about two and a half seconds.</span>
                </span>
                <input type="checkbox" role="switch" className="switch" checked={simulated === 'slow'} onChange={(e) => simulate('slow', e.target.checked)} />
              </label>
            </li>
            <li>
              <label className="try simulate">
                <span className="try__icon" aria-hidden>
                  <WifiOff size={20} />
                </span>
                <span className="simulate__text">
                  <strong>No connection</strong>
                  <span>Nothing gets through until you switch this off again.</span>
                </span>
                <input type="checkbox" role="switch" className="switch" checked={simulated === 'none'} onChange={(e) => simulate('none', e.target.checked)} />
              </label>
            </li>
          </ul>
        </section>
      )}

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
            onClick={() => void runtime.reset()}
          >
            <RotateCcw size={15} aria-hidden /> Start the demo over
          </button>
        )}
      </div>
    </Modal>
  );
}
