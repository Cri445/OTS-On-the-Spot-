import { connection, wordsFor } from '../lib/connection';
import { useConnection, usePressed, useSaidOnScreen } from '../lib/use-connection';
import { LoadingDial } from './Logo';

/**
 * Says what the connection is like when it is slow or gone, with the dial: the one notice for it, whatever the
 * wait is for. It floats over the page where the app's other messages do, so nothing moves when it comes and
 * goes, and a press goes through it to whatever is underneath; only "Try again" takes a press. A wait that has
 * room for the words itself (a page that is still loading) says them there, and then this stays away.
 *
 * It belongs inside a part of the page that is announced to screen readers when its content changes.
 */
export function ConnectionNotice() {
  const state = useConnection();
  const saidOnScreen = useSaidOnScreen();
  const [pressed, press] = usePressed();
  const words = wordsFor(state);
  if (!words || saidOnScreen) return null;
  const lost = state.reach === 'none';
  return (
    <div className="connection">
      {/* Without a connection the dial rests, and is at work only while a try is under way. */}
      <LoadingDial size={18} resting={lost && !state.trying && !pressed} />
      <span>{words}</span>
      {lost && (
        <button
          type="button"
          className="connection__again"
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
