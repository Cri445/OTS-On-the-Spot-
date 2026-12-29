import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CircleAlert, Copy, Crown, Ghost, Hourglass, PartyPopper, Share2, Ticket, UserMinus, Users } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import type { GroupDTO, PayMode } from '../../shared/types';
import { ApiError, api, errorMessage, post } from '../api';
import { useApp } from '../app-context';
import { whenLine } from '../components/ActivityCard';
import { PaymentSheet } from '../components/PaymentSheet';
import { VerifyIdModal } from '../components/VerifyIdModal';
import { CategoryIcon, DemoNote, Empty, LoadState, Spinner, UserAvatar, VerifiedBadge, cx } from '../components/ui';
import { appUrl, linksStayInThisBrowser, routerKind } from '../lib/app-url';
import { copyText } from '../lib/clipboard';
import { plural, startElsewhere } from '../lib/format';
import { useNow } from '../lib/use-load';
import { shareLink } from './ActivityPage';

const countdown = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The lobby where a group gathers before getting in together. Refreshes itself while people join and pay. */
export function GroupLobby() {
  const code = useParams().code!.toUpperCase();
  const { user, config, money, toast } = useApp();
  const navigate = useNavigate();
  const now = useNow(1000);
  const [group, setGroup] = useState<GroupDTO>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'leader' | 'share' | 'verify' | null>(null);
  const lastStatus = useRef<string | undefined>(undefined);
  const settled = group?.status === 'confirmed' || group?.status === 'cancelled';
  // Goes up whenever this screen changes the group itself. An answer to a question asked before that describes
  // the group as it was, and must not replace what the change brought back.
  const version = useRef(0);
  const [attempt, setAttempt] = useState(0);

  /**
   * Ask for the group as it is now. Returns false when the server says there is no point in asking again.
   * `unasked` is for the look this screen takes by itself every few seconds: nobody waits for that one, so it
   * never shows as a slow connection. On a connection that answers in a second and a bit, the notice would
   * otherwise come and go with every look for as long as the lobby is open.
   */
  async function refresh(live: () => boolean = () => true, unasked = false): Promise<boolean> {
    const asked = version.current;
    try {
      const res = await api<{ group: GroupDTO }>(`/groups/${code}`, { quiet: unasked });
      if (live() && asked === version.current) {
        setGroup(res.group);
        setError(null);
      }
    } catch (err) {
      if (live() && asked === version.current) setError(errorMessage(err));
      // A link that is wrong stays wrong; only a hiccup on the way is worth another try. "Too many requests" is
      // such a hiccup: the group is still there, and whoever waits for friends to pay must hear when they have.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) return false;
    }
    return true;
  }

  useEffect(() => {
    let stop = false;
    let id: ReturnType<typeof setInterval> | undefined;
    const tick = async (unasked: boolean) => {
      if (!(await refresh(() => !stop, unasked))) clearInterval(id);
    };
    // The first look is what the visitor came for; the ones after it keep the screen fresh behind their back.
    void tick(false);
    // Once the group is confirmed or dissolved there is nothing left to watch.
    if (!settled) id = setInterval(() => void tick(true), 2500);
    return () => {
      stop = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, settled, user?.verified, attempt]);

  // Tell people when the state changes under them.
  useEffect(() => {
    const previous = lastStatus.current;
    lastStatus.current = group?.status;
    if (!previous || !group || previous === group.status) return;
    if (previous === 'holding' && group.status === 'open') toast('The hold was released. Nobody has been charged.', 'info');
    if (group.status === 'confirmed' && group.viewer.isMember) toast("You're all in!");
  }, [group, toast]);

  if (!group) {
    return (
      <div className="page">
        <LoadState
          loading={!error}
          error={error}
          onRetry={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}
        >
          {linksStayInThisBrowser && <p>This demo runs inside your browser, so a group started in another browser can't be opened here.</p>}
          <Link to="/" className="btn btn--ghost">
            Back to the map
          </Link>
        </LoadState>
      </div>
    );
  }

  const { activity: a, members, viewer } = group;
  const free = a.priceCents === 0;
  const inviteUrl = appUrl(`/g/${group.code}`);
  const leader = members.find((m) => m.isLeader)?.user;
  const me = members.find((m) => m.user.id === user?.id);
  const unpaid = members.filter((m) => !m.paid).length;
  const ready = group.blockers.length === 0;

  /** Send a change to the group and swap in the fresh state the server sends back. */
  async function change(path: string, body: unknown = {}): Promise<void> {
    version.current++;
    try {
      const res = await post<{ group?: GroupDTO }>(path, body);
      if (res.group) setGroup(res.group);
    } finally {
      version.current++;
    }
  }

  /** Run a group action; a failure is shown as a message. */
  async function act(name: string, path: string, body: unknown = {}): Promise<boolean> {
    setBusy(name);
    try {
      await change(`/groups/${group!.code}/${path}`, body);
      return true;
    } catch (err) {
      toast(errorMessage(err), 'error');
      if (termsChanged(err)) void refresh();
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** Demo helpers for a visitor on their own: sample friends join the group, or pay their shares. */
  async function demoHelp(action: 'friends' | 'settle') {
    setBusy(action);
    try {
      await change(`/demo/groups/${group!.code}/${action}`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  }

  // Locking in is agreeing to a price and to guest rules. The server is told which ones this screen showed,
  // and refuses if the host has changed them since; the lobby then shows the new ones.
  const expected = { priceCents: a.priceCents, currency: a.currency, security: a.security, minAge: a.minAge };
  const termsChanged = (err: unknown) => err instanceof ApiError && err.code === 'terms_changed';

  async function lock(payMode?: PayMode) {
    await act('lock', 'lock', { payMode, expected });
  }

  async function leave() {
    if (await act('leave', 'leave')) {
      toast(viewer.isLeader ? 'Group dissolved.' : 'You left the group.', 'info');
      navigate(`/a/${a.id}`);
    }
  }

  // These two reject on failure so the payment sheet can show why (e.g. a declined card).
  async function payForAll(paymentMethod: string) {
    try {
      await change(`/groups/${group!.code}/lock`, { payMode: 'leader', paymentMethod, expected });
    } catch (err) {
      if (!termsChanged(err)) throw err;
      // Nothing was charged. Close the sheet so the new price and rules are in front of the leader before they pay.
      toast(errorMessage(err), 'error');
      await refresh();
    }
    setSheet(null);
  }

  async function payShare(paymentMethod: string) {
    await change(`/groups/${group!.code}/pay`, { paymentMethod });
    setSheet(null);
  }

  let action;
  if (group.status === 'cancelled') {
    action = (
      <Empty icon={Ghost} title="This group was dissolved">
        <p>You can still join on your own, or start a new group.</p>
        <Link to={`/a/${a.id}`} className="btn btn--primary">
          Back to the activity
        </Link>
      </Empty>
    );
  } else if (group.status === 'confirmed' && !viewer.isMember) {
    // Someone who opens the invite after the group got in has no ticket and was never charged.
    action = (
      <Empty icon={Users} title="This group is complete">
        <p>{leader?.displayName ?? 'The group'} and friends have their tickets already, so nobody else can join this group. You can still go on your own, or start a group yourself.</p>
        <Link to={`/a/${a.id}`} className="btn btn--primary">
          See the activity
        </Link>
      </Empty>
    );
  } else if (group.status === 'confirmed') {
    action = (
      <div className="lobby__done">
        <div className="lobby__confetti" aria-hidden>
          <PartyPopper size={34} />
        </div>
        <h2>You're all in</h2>
        <p>{plural(members.length, 'ticket')} — one for each of you.</p>
        <Link to="/tickets" className="btn btn--primary btn--lg">
          <Ticket size={18} aria-hidden /> View my ticket
        </Link>
      </div>
    );
  } else if (!viewer.isMember) {
    action = (
      <div className="lobby__action">
        <h2>{leader?.displayName} invited you</h2>
        <p className="muted">Join the group and you all get in together — or nobody is charged.</p>
        <button className="btn btn--primary btn--block btn--lg" onClick={() => act('join', 'join')} disabled={busy !== null || group.status !== 'open'}>
          {busy === 'join' ? <Spinner /> : <Users size={18} aria-hidden />} Join the group
        </button>
        {group.status === 'holding' && <p className="fineprint">This group is locking in its spots right now, so it can't take new members.</p>}
      </div>
    );
  } else if (group.status === 'holding') {
    const left = Date.parse(group.holdExpiresAt ?? '') - now;
    action = (
      <div className="lobby__action">
        <div className="holdclock" role="timer" aria-live="off">
          <Hourglass size={20} aria-hidden />
          <div>
            <strong>{countdown(left)}</strong>
            <span>Your {members.length} spots are held</span>
          </div>
        </div>
        {viewer.paid ? (
          <p className="muted">
            <Check size={16} aria-hidden /> You've paid. Waiting for {plural(unpaid, 'more person', 'more people')} — nothing is charged until everyone has.
          </p>
        ) : (
          <button className="btn btn--primary btn--block btn--lg" onClick={() => setSheet('share')}>
            Pay my share · {money(group.shareCents, group.currency)}
          </button>
        )}
        {viewer.isLeader && (
          <button className="btn btn--text" onClick={() => act('release', 'release')} disabled={busy !== null}>
            {busy === 'release' && <Spinner />} Release the hold
          </button>
        )}
        <p className="fineprint">If someone doesn't pay before the clock runs out, the spots are released and nobody is charged.</p>
      </div>
    );
  } else if (viewer.isLeader) {
    action = (
      <div className="lobby__action">
        <h2>{ready ? 'Ready when you are' : 'Almost there'}</h2>
        {group.blockers.length > 0 && (
          <ul className="blockers">
            {group.blockers.map((b) => (
              <li key={b}>
                <CircleAlert size={16} aria-hidden /> {b}
              </li>
            ))}
          </ul>
        )}
        {free ? (
          <button className="btn btn--primary btn--block btn--lg" onClick={() => lock()} disabled={!ready || busy !== null}>
            {busy === 'lock' && <Spinner />} Get all {members.length} of us in
          </button>
        ) : (
          <div className="payoptions">
            <button className="payoption" onClick={() => lock('split')} disabled={!ready || busy !== null}>
              <strong>Everyone pays their own</strong>
              <span>
                {money(group.shareCents, group.currency)} each. Spots are held for {config.groupHoldMinutes} minutes while everyone pays.
              </span>
            </button>
            <button className="payoption" onClick={() => setSheet('leader')} disabled={!ready || busy !== null}>
              <strong>I'll pay for everyone</strong>
              <span>{money(group.totalCents, group.currency)} on your card. Everyone's in straight away.</span>
            </button>
          </div>
        )}
        <p className="fineprint">
          {members.length < 2 ? 'Everyone in the group gets a spot, or nobody does.' : members.length === 2 ? 'Both of you get a spot, or neither does.' : `All ${members.length} of you get a spot, or none of you do.`} Nobody is left outside.
        </p>
      </div>
    );
  } else {
    action = (
      <div className="lobby__action">
        <h2>Waiting for {leader?.displayName}</h2>
        <p className="muted">
          {leader?.displayName} locks in the spots once everyone's here.{free ? '' : ` Your share will be ${money(group.shareCents, group.currency)} unless they cover the group.`}
        </p>
        {me?.issues.includes('Needs to verify ID') && (
          <button className="btn btn--primary btn--block" onClick={() => setSheet('verify')}>
            Verify my ID
          </button>
        )}
      </div>
    );
  }

  const canInvite = group.status === 'open' && viewer.isMember;
  // Said once more on the sheet somebody pays on, where the hour is that of the place and not their own.
  const elsewhere = startElsewhere(a);

  return (
    <div className="page">
      <div className="pagebar">
        <Link to={`/a/${a.id}`} className="backlink">
          <ArrowLeft size={18} aria-hidden /> Activity
        </Link>
      </div>

      <div className="lobby">
        <Link to={`/a/${a.id}`} className="lobby__activity">
          <CategoryIcon a={a} />
          <div>
            <span className="eyebrow">Partying up for</span>
            <h1>{a.title}</h1>
            {/* Three pieces: where the line is too long it breaks between two of them, and not after "5" in "5 spots left". */}
            <p className="muted lobby__facts">
              <span>{whenLine(a, now).text} ·</span> <span>{free ? 'Free' : `${money(a.priceCents, a.currency)} each`} ·</span> <span>{plural(a.spotsLeft, 'spot')} left</span>
            </p>
          </div>
        </Link>

        {canInvite && (
          <section className="invite">
            <h2>Invite your friends</h2>
            {linksStayInThisBrowser ? (
              <DemoNote>
                {routerKind === 'memory'
                  ? 'This demo runs inside this page, so there is no link to send to friends.'
                  : 'This demo runs inside your browser, so this link opens only here — not on a friend\'s phone.'}{' '}
                Sample friends can join instead.
              </DemoNote>
            ) : (
              <p className="muted">Send them this link. They join the group, then you all get in together.</p>
            )}
            {/* Where the address bar says nothing about the screen there is no link to show at all. */}
            {routerKind !== 'memory' && (
              <div className="invite__row">
                <input className="input" readOnly value={inviteUrl} aria-label="Invite link" onFocus={(e) => e.target.select()} />
                <button
                  className="btn btn--ghost"
                  onClick={async () => {
                    if (await copyText(inviteUrl)) toast('Invite link copied.');
                    else toast("Couldn't copy the link. Select it and copy it by hand.", 'error');
                  }}
                >
                  <Copy size={16} aria-hidden /> Copy
                </button>
                {!linksStayInThisBrowser && typeof navigator.share === 'function' && (
                  <button className="btn btn--ghost" onClick={() => shareLink(inviteUrl, `Join my group for ${a.title}`, toast)}>
                    <Share2 size={16} aria-hidden /> Share
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        <section>
          <h2>
            {plural(members.length, 'person', 'people')} in the group <small>up to {config.maxGroupSize}</small>
          </h2>
          <ul className="members">
            {members.map((m) => (
              <li key={m.user.id} className={cx(m.issues.length > 0 && 'has-issue')}>
                <UserAvatar user={m.user} />
                <div className="members__who">
                  <strong>
                    {m.user.displayName}
                    {m.user.id === user?.id && <span className="muted"> (you)</span>}
                  </strong>
                  <div className="members__badges">
                    {m.isLeader && (
                      <span className="tag tag--featured">
                        <Crown size={12} aria-hidden /> Leader
                      </span>
                    )}
                    {m.user.verified && <VerifiedBadge />}
                    {m.issues.map((issue) => (
                      <span key={issue} className="tag tag--danger">
                        {issue}
                      </span>
                    ))}
                  </div>
                </div>
                {group.status === 'holding' && <span className={cx('paystate', m.paid && 'is-paid')}>{m.paid ? 'Paid' : 'Waiting…'}</span>}
                {group.status === 'open' && viewer.isLeader && !m.isLeader && (
                  <button className="iconbtn" onClick={() => act('remove', 'remove', { userId: m.user.id })} aria-label={`Remove ${m.user.displayName}`} title="Remove from group">
                    <UserMinus size={18} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        {config.demoMode && viewer.isMember && group.status === 'open' && members.length < 3 && (
          <DemoNote>
            On your own? Sample friends can join so you can see how a group gets in together.{' '}
            <button className="link" onClick={() => demoHelp('friends')} disabled={busy !== null}>
              Add sample friends
            </button>
          </DemoNote>
        )}
        {config.demoMode && viewer.isMember && group.status === 'holding' && group.payMode === 'split' && members.some((m) => !m.paid && m.user.id !== user?.id) && (
          <DemoNote>
            Waiting on sample friends?{' '}
            <button className="link" onClick={() => demoHelp('settle')} disabled={busy !== null}>
              Have them pay their share
            </button>
          </DemoNote>
        )}

        {action}

        {viewer.isMember && group.status === 'open' && (
          <button className="btn btn--text btn--danger" onClick={leave} disabled={busy !== null}>
            {busy === 'leave' && <Spinner />} {viewer.isLeader ? 'Dissolve the group' : 'Leave the group'}
          </button>
        )}
      </div>

      {sheet === 'leader' && (
        <PaymentSheet
          title="Pay for the group"
          lines={members.map((m) => ({ label: `1 spot · ${m.user.displayName}`, cents: group.shareCents }))}
          currency={group.currency}
          note={elsewhere ? <p className="clocknote">{elsewhere}</p> : undefined}
          onPay={payForAll}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'share' && (
        <PaymentSheet
          title="Pay your share"
          lines={[{ label: `1 spot · ${a.title}`, cents: group.shareCents }]}
          currency={group.currency}
          note={
            <>
              {elsewhere && <p className="clocknote">{elsewhere}</p>}
              <p>Your card is only charged once everyone in the group has paid.</p>
            </>
          }
          onPay={payShare}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'verify' && <VerifyIdModal onClose={() => setSheet(null)} />}
    </div>
  );
}
