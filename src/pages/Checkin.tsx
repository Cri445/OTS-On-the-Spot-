import { useEffect, useState } from 'react';
import { BadgeCheck, CircleAlert } from 'lucide-react';
import { Link, useParams } from 'react-router';
import type { Attendee } from '../../shared/types';
import { ApiError, errorMessage, post } from '../api';
import { Spinner, VerifiedBadge } from '../components/ui';
import { connection } from '../lib/connection';
import { LOCAL_TIME, formatTime, isLocalTime, prettyCode } from '../lib/format';

interface Result {
  attendee: Attendee;
  activityId: number;
  activityTitle: string;
  /** The clock of the place, as an activity summary carries it. */
  utcOffsetMinutes?: number | null;
  alreadyCheckedIn: boolean;
}

// One request per code, even if the screen mounts twice (as React does in development).
const requests = new Map<string, Promise<Result>>();
function checkIn(code: string, afresh = false): Promise<Result> {
  // A try that was asked for is a new request, whatever became of the one before.
  if (afresh) requests.delete(code);
  let request = requests.get(code);
  if (!request) {
    request = post<Result>('/checkin', { code });
    requests.set(code, request);
    setTimeout(() => requests.delete(code), 3000);
  }
  return request;
}

/**
 * Why a ticket was not checked in. When the server was never reached nothing is known about the ticket, and
 * the thing to do is to try again: "never left" when it is certain that the request was not sent, "no answer"
 * when it may have arrived and only the answer was lost.
 */
interface Failure {
  message: string;
  unreached: 'never left' | 'no answer' | null;
}

/**
 * Where the QR code on a ticket leads. Opened by the host, it checks the guest in.
 *
 * A door is where a connection is bad. A check-in that did not reach the server says so and offers to try
 * again, and one that never left is sent again by itself as soon as the connection is back: checking a ticket
 * in twice does no harm (the second time says "Already checked in"), and this one was not checked in even once.
 */
export function Checkin() {
  const code = useParams().code ?? '';
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Counts the tries after the first. While one is under way the screen stays as it is, with the dial on the button.
  const [tries, setTries] = useState(0);
  const [trying, setTrying] = useState(false);
  const again = (): void => {
    setTrying(true);
    setTries((n) => n + 1);
  };

  useEffect(() => {
    let live = true;
    checkIn(code, tries > 0)
      .then((r) => {
        if (!live) return;
        setResult(r);
        setFailure(null);
      })
      .catch((err) => {
        if (!live) return;
        const unreached = err instanceof ApiError && err.status === 0 ? (err.code === 'offline' ? 'never left' : 'no answer') : null;
        setFailure({ message: errorMessage(err), unreached });
        if (unreached === 'never left') void connection.whenBack().then(() => live && again());
      })
      .finally(() => live && setTrying(false));
    return () => {
      live = false;
    };
  }, [code, tries]);

  return (
    <div className="page page--narrow">
      <div className="authcard checkinresult">
        {!result && !failure && <Spinner label="Checking the ticket" size={40} />}
        {failure?.unreached && (
          <>
            <CircleAlert size={56} className="is-bad" aria-hidden />
            <h1>{failure.unreached === 'never left' ? 'Not checked in yet' : 'Check-in not confirmed'}</h1>
            <p className="muted">{failure.message}</p>
            <button type="button" className="btn btn--primary btn--block" onClick={again} disabled={trying}>
              {trying && <Spinner label="Checking the ticket" />} Try again
            </button>
          </>
        )}
        {failure && !failure.unreached && (
          <>
            <CircleAlert size={56} className="is-bad" aria-hidden />
            <h1>Not checked in</h1>
            <p className="muted">{failure.message}</p>
            <p className="fineprint">Only the host can check a ticket in. If you're a guest, show this QR code to your host.</p>
            <Link to="/hosting" className="btn btn--ghost btn--block">
              Go to my activities
            </Link>
          </>
        )}
        {result && (
          <>
            <BadgeCheck size={56} className="is-good" aria-hidden />
            <h1>{result.alreadyCheckedIn ? 'Already checked in' : 'Checked in'}</h1>
            <p className="checkinresult__name">{result.attendee.legalName ?? result.attendee.displayName}</p>
            {result.attendee.verified && <VerifiedBadge />}
            <p className="muted">
              {result.activityTitle} · ticket {prettyCode(result.attendee.code)}
              {result.alreadyCheckedIn &&
                result.attendee.checkedInAt &&
                ` · arrived ${formatTime(result.attendee.checkedInAt, result.utcOffsetMinutes)}${isLocalTime(result.attendee.checkedInAt, result.utcOffsetMinutes) ? ` ${LOCAL_TIME}` : ''}`}
            </p>
            <Link to={`/a/${result.activityId}/door`} className="btn btn--primary btn--block">
              Back to the door list
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
