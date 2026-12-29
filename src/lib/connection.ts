/*
 * What the app knows about its connection to the server, in one place: whether an answer is taking long, and
 * whether the server can be reached at all. src/api.ts tells it of every request that leaves and how it ended;
 * the notice on screen (src/components/ConnectionNotice.tsx) and the screens that wait for an answer read it.
 *
 * The rules:
 *
 * - An answer that takes longer than a second is slow, and stays slow until nothing is being waited for any more.
 *   A screen that asks again every few seconds would otherwise switch its notice on and off for ever.
 * - A request that gets no answer at all means there is no connection. So does the word of whoever carries the
 *   requests: the browser, when it says it is offline.
 * - With no connection the server is asked again by itself, first after two seconds and then after twice as
 *   long each time, never more than half a minute apart. Any answer, to anything, means the connection is back.
 * - A read that got no answer loses nothing by being asked again: it waits for the connection and is then asked
 *   again by itself, so the screen that wanted it simply goes on waiting. Something that was sent is different:
 *   sending it twice can do it twice. It fails, and says whether it is certain that it never left.
 *
 * It knows nothing of the page it runs in. The clock is handed in, so that the tests can turn it by hand.
 */

/** An answer that takes longer than this is slow, in milliseconds. */
export const SLOW_AFTER_MS = 1000;
/** The first try to reach the server again comes this long after it was lost. */
const FIRST_PAUSE_MS = 2000;
/** And no two tries are further apart than this. */
const LONGEST_PAUSE_MS = 30_000;

/** How long to wait before the next try, after so many tries in a row have failed (one or more). */
export function retryDelay(failedTries: number): number {
  return Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.max(0, failedTries - 1));
}

/** Thrown by whoever carries the requests, for one that never left: there was no connection to send it over. */
export class NotSent extends Error {}

/** What a request that was sent fails with when no answer came. `neverLeft` says whether it is certain that it was not sent at all. */
export class NoAnswer extends Error {
  constructor(public readonly neverLeft: boolean) {
    super(neverLeft ? 'The request never left.' : 'No answer came.');
  }
}

/** How a request is carried. */
export interface Carried {
  /** It changes something: sent once, never again by itself. */
  sending: boolean;
  /** Nobody waits for it on screen: it never makes the connection look slow. */
  quiet?: boolean;
  /**
   * For a read: what it asks for. Without an answer it then waits for the connection and is asked again, and
   * whoever asks for the same thing meanwhile joins that wait. Left out, the read fails like something sent.
   */
  again?: string;
}

/** What a slow wait is for: something was asked for, or something was sent off. */
export type WaitingFor = 'loading' | 'sending';

export interface ConnectionState {
  /** "slow": an answer is taking long. "none": the server cannot be reached. */
  reach: 'good' | 'slow' | 'none';
  /** While slow: what is being waited for. Sending wins where both are. */
  waitingFor: WaitingFor | null;
  /** While there is no connection: a try to reach the server is under way right now. */
  trying: boolean;
}

/**
 * What there is to say about the connection, in the words the app uses everywhere; nothing while it is good.
 * Without a connection the words are the same whether a try is under way or not: tries come round by
 * themselves for as long as it lasts, and words that changed with each would be read out by a screen reader
 * every time, and would change the size of the notice they stand in. The dial shows the try.
 */
export function wordsFor(state: ConnectionState): string | null {
  if (state.reach === 'none') return 'No connection. OTS will try again by itself.';
  if (state.reach === 'slow') return state.waitingFor === 'sending' ? 'Still sending. The connection is slow.' : 'Still loading. The connection is slow.';
  return null;
}

/** Time, as the connection needs it: what it is now, and a way to be called later that can be called off. */
export interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

const wallClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** One request on its way. */
interface Wait {
  sending: boolean;
  /** Nobody is waiting for it on screen: it never makes the connection look slow. */
  quiet: boolean;
  /** It has been on its way for longer than a second. */
  slow: boolean;
  stopClock: () => void;
}

const GOOD: ConnectionState = { reach: 'good', waitingFor: null, trying: false };

export class Connection {
  private readonly waits = new Set<Wait>();
  private lostNow = false;
  private slowFor: WaitingFor | null = null;
  private trying = false;
  private failedTries = 0;
  private stopRetry: (() => void) | null = null;
  private probe: (() => Promise<unknown>) | null = null;
  private current: ConnectionState = GOOD;
  private readonly listeners = new Set<() => void>();
  private readonly waitingForBack = new Set<() => void>();
  /** The reads that wait for the connection to come back, by what they ask for. */
  private readonly resuming = new Map<string, Promise<unknown>>();

  constructor(private readonly clock: Clock = wallClock) {}

  /** What the connection is like now. The same object until something changes. */
  state(): ConnectionState {
    return this.current;
  }

  /** Be told whenever the state changes. Returns how to stop listening. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * How to ask the server whether it answers again: a small request that goes the way every request goes, and
   * so reports back through `answered` or `lost` like any other.
   */
  askWith(probe: () => Promise<unknown>): void {
    this.probe = probe;
  }

  /**
   * Carry one request: `go` sends it and settles with the answer, or fails when none came. Everything the rules
   * at the top say about a request happens here.
   */
  async carry<T>(go: () => Promise<T>, how: Carried): Promise<T> {
    // A screen that keeps itself fresh asks the same thing over and over. With no connection all of those are one wait.
    const waiting = how.again === undefined ? undefined : this.resuming.get(how.again);
    if (waiting) return waiting as Promise<T>;
    const wait = this.begin(how.sending, how.quiet);
    let answer: T;
    try {
      answer = await go();
    } catch (err) {
      this.lost(wait);
      const key = how.again;
      if (key === undefined) throw new NoAnswer(err instanceof NotSent);
      let again = this.resuming.get(key);
      if (!again) {
        again = this.whenBack().then(() => {
          this.resuming.delete(key);
          return this.carry(go, how);
        });
        this.resuming.set(key, again);
      }
      return again as Promise<T>;
    }
    this.answered(wait);
    return answer;
  }

  /** A request leaves. What comes back is handed to `answered` or `lost` when it has ended. */
  begin(sending: boolean, quiet = false): object {
    const wait: Wait = { sending, quiet, slow: false, stopClock: () => {} };
    if (!quiet) {
      wait.stopClock = this.clock.after(SLOW_AFTER_MS, () => {
        wait.slow = true;
        this.settle();
      });
    }
    this.waits.add(wait);
    return wait;
  }

  /** The server answered, whatever it said: it can be reached. */
  answered(wait: object): void {
    this.end(wait);
    if (this.lostNow) this.back();
    else this.settle();
  }

  /** No answer came: the server cannot be reached. It is asked again by itself after a while. */
  lost(wait: object): void {
    this.end(wait);
    // The first request to fail, or a try to reach the server again that failed, sets the time of the next try.
    // Anything else that fails while there is no connection (a button pressed all the same) leaves that time alone.
    if (!this.lostNow || this.trying) {
      this.failedTries++;
      this.lostNow = true;
      this.trying = false;
      this.retryIn(retryDelay(this.failedTries));
    }
    this.settle();
  }

  /** Whoever carries the requests says there is no connection now, before any request has found out. */
  offline(): void {
    if (this.lostNow) return;
    this.lostNow = true;
    this.failedTries = 1;
    this.retryIn(retryDelay(this.failedTries));
    this.settle();
  }

  /** The same voice says the connection is there again: worth a try at once, and from the shortest pause again. */
  online(): void {
    if (!this.lostNow) return;
    this.failedTries = 0;
    this.tryAgain();
  }

  /** Ask the server now whether it answers again, without waiting for the next try to come round. */
  tryAgain(): void {
    if (!this.lostNow || this.trying || !this.probe) return;
    this.stopRetry?.();
    this.stopRetry = null;
    this.trying = true;
    this.settle();
    // How it went comes in through `answered` or `lost`. Should the probe end without either, this is not left hanging.
    const over = (): void => {
      if (!this.trying) return;
      this.trying = false;
      if (this.lostNow) this.retryIn(retryDelay(Math.max(1, this.failedTries)));
      this.settle();
    };
    this.probe().then(over, over);
  }

  /** Settles when the connection is back; at once if it is not lost. */
  whenBack(): Promise<void> {
    if (!this.lostNow) return Promise.resolve();
    return new Promise((resolve) => this.waitingForBack.add(resolve));
  }

  private end(wait: object): void {
    const known = wait as Wait;
    known.stopClock();
    this.waits.delete(known);
  }

  private back(): void {
    this.lostNow = false;
    this.trying = false;
    this.failedTries = 0;
    this.stopRetry?.();
    this.stopRetry = null;
    this.settle();
    const waiting = [...this.waitingForBack];
    this.waitingForBack.clear();
    for (const resume of waiting) resume();
  }

  private retryIn(ms: number): void {
    this.stopRetry?.();
    this.stopRetry = this.clock.after(ms, () => {
      this.stopRetry = null;
      this.tryAgain();
    });
  }

  /** Work out what there is to say from what is on its way, and tell the listeners if it is not what was said before. */
  private settle(): void {
    const awaited = [...this.waits].filter((wait) => !wait.quiet);
    const slow = awaited.filter((wait) => wait.slow);
    // Once slow, it is slow until nothing is awaited any more. What for is whatever is awaited now.
    if (awaited.length === 0) this.slowFor = null;
    else if (slow.length > 0 || this.slowFor) this.slowFor = (slow.length > 0 ? slow : awaited).some((wait) => wait.sending) ? 'sending' : 'loading';
    const next: ConnectionState = this.lostNow
      ? { reach: 'none', waitingFor: null, trying: this.trying }
      : this.slowFor
        ? { reach: 'slow', waitingFor: this.slowFor, trying: false }
        : GOOD;
    if (next.reach === this.current.reach && next.waitingFor === this.current.waitingFor && next.trying === this.current.trying) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** The connection of this page. */
export const connection = new Connection();
