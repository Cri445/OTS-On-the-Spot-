import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Connection, NoAnswer, NotSent, SLOW_AFTER_MS, retryDelay, wordsFor, type Clock } from '../../src/lib/connection';

/*
 * What the app makes of its connection, tried by the clock: when an answer counts as slow, when the server
 * counts as out of reach, how often it is asked again, and what becomes of a request meanwhile. The clock is
 * turned by hand, so a test that waits half a minute takes no time.
 */

/** A clock that only moves when it is told to, and a connection that runs by it. */
function setUp() {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        const at = timers.indexOf(timer);
        if (at >= 0) timers.splice(at, 1);
      };
    },
  };
  /** Let so many milliseconds pass, with everything that falls due on the way, in order. */
  const pass = (ms: number): void => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.run();
    }
    now = until;
  };
  const connection = new Connection(clock);
  const said: string[] = [];
  connection.subscribe(() => said.push(connection.state().reach));

  // The tries to reach the server again, as the test lets them end.
  const tries: { answer(): void; fail(): void }[] = [];
  connection.askWith(
    () =>
      new Promise<void>((resolve) => {
        const wait = connection.begin(false, true);
        tries.push({
          answer() {
            connection.answered(wait);
            resolve();
          },
          fail() {
            connection.lost(wait);
            resolve();
          },
        });
      }),
  );
  return { connection, pass, said, tries, reach: () => connection.state().reach };
}

/** A request the test ends by hand. */
interface Request {
  sent: Promise<string>;
  answer(value: string): void;
  fail(reason: unknown): void;
}
function request(): Request {
  let answer!: (value: string) => void;
  let fail!: (reason: unknown) => void;
  const sent = new Promise<string>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  return { sent, answer, fail };
}

/** Let everything that is waiting on a settled promise run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('connection: an answer within a second is never called slow, and one that takes longer is, from the second on', () => {
  const { connection, pass, reach, said } = setUp();
  assert.equal(SLOW_AFTER_MS, 1000);
  const quick = connection.begin(false);
  pass(999);
  assert.equal(reach(), 'good');
  connection.answered(quick);
  pass(5000);
  assert.deepEqual(said, [], 'an answer that came in time changed nothing on screen');

  const slow = connection.begin(false);
  pass(999);
  assert.equal(reach(), 'good', 'not before the second is over');
  pass(1);
  assert.equal(reach(), 'slow');
  assert.equal(connection.state().waitingFor, 'loading');
  pass(60_000);
  assert.equal(reach(), 'slow', 'for as long as the answer is out');
  connection.answered(slow);
  assert.equal(reach(), 'good', 'it goes when the answer comes');
  assert.deepEqual(said, ['slow', 'good']);
});

test('connection: once slow it stays slow until nothing is awaited, so a screen that asks every few seconds does not blink', () => {
  const { connection, pass, reach, said } = setUp();
  // A lobby that asks every 2.5 seconds, on a connection that takes 2.5 seconds to answer: one is always on its way.
  let onItsWay = connection.begin(false);
  pass(2400);
  for (let round = 0; round < 6; round++) {
    const next = connection.begin(false);
    pass(100);
    connection.answered(onItsWay);
    assert.equal(reach(), 'slow', `in round ${round} the request that had just left was the only one, and it had not waited a second`);
    onItsWay = next;
    pass(2400);
  }
  connection.answered(onItsWay);
  assert.equal(reach(), 'good');
  assert.deepEqual(said, ['slow', 'good'], 'said once, and taken back once');
});

test('connection: a look every few seconds that takes a second and a bit would be said and taken back every time, which is why such looks are quiet', () => {
  // The same lobby on a connection that answers in 1.3 seconds: nothing is on its way for 1.2 seconds of every 2.5.
  const round = (quiet: boolean): string[] => {
    const { connection, pass, said } = setUp();
    for (let look = 0; look < 4; look++) {
      const onItsWay = connection.begin(false, quiet);
      pass(1300);
      connection.answered(onItsWay);
      pass(1200);
    }
    return said;
  };
  assert.deepEqual(round(false), ['slow', 'good', 'slow', 'good', 'slow', 'good', 'slow', 'good'], 'looks that count as waited for blink');
  assert.deepEqual(round(true), [], 'looks nobody waits for say nothing');
});

test('connection: a request nobody waits for never makes it slow, and sending is named before loading', () => {
  const { connection, pass, reach } = setUp();
  const quiet = connection.begin(false, true);
  pass(30_000);
  assert.equal(reach(), 'good');

  const read = connection.begin(false);
  pass(1000);
  assert.equal(connection.state().waitingFor, 'loading');
  const sent = connection.begin(true);
  // The read is slow already; what is awaited now includes something sent only once that is slow as well.
  pass(1000);
  assert.equal(connection.state().waitingFor, 'sending');
  connection.answered(sent);
  assert.equal(connection.state().waitingFor, 'loading');
  connection.answered(read);
  assert.equal(reach(), 'good');
  connection.answered(quiet);
  assert.equal(reach(), 'good');
});

test('connection: the pauses between tries double from two seconds and stop at half a minute', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelay), [2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000]);
  assert.equal(retryDelay(0), 2000, 'never less than the first pause');
});

test('connection: a request without an answer means no connection, and the server is asked again by itself, later each time', () => {
  const { connection, pass, reach, tries } = setUp();
  connection.lost(connection.begin(false));
  assert.equal(reach(), 'none');
  assert.equal(connection.state().trying, false);
  // The times at which a try goes out, counted from the moment the connection was lost.
  const at: number[] = [];
  let clock = 0;
  for (let n = 0; n < 6; n++) {
    let waited = 0;
    while (tries.length === n) {
      pass(100);
      waited += 100;
      assert.ok(waited <= 30_000, `try number ${n + 1} never came`);
    }
    clock += waited;
    at.push(clock);
    assert.equal(connection.state().trying, true, 'while a try is under way the state says so');
    tries[n].fail();
    assert.equal(connection.state().trying, false);
    assert.equal(reach(), 'none');
  }
  assert.deepEqual(at, [2000, 6000, 14_000, 30_000, 60_000, 90_000]);
});

test('connection: a try that is answered brings the connection back, wakes whoever waited for it, and starts the pauses afresh', async () => {
  const { connection, pass, reach, tries, said } = setUp();
  connection.lost(connection.begin(false));
  let woken = 0;
  void connection.whenBack().then(() => woken++);
  void connection.whenBack().then(() => woken++);
  pass(2000);
  tries[0].fail();
  pass(4000);
  assert.equal(tries.length, 2);
  tries[1].answer();
  await settle();
  assert.equal(reach(), 'good');
  assert.equal(woken, 2);
  // Told of every change: lost, a try under way, the try failed, the next try under way, back.
  assert.deepEqual(said, ['none', 'none', 'none', 'none', 'good']);
  pass(120_000);
  assert.equal(tries.length, 2, 'with the connection back nobody asks any more');
  // Lost again later, the first try comes after the shortest pause again.
  connection.lost(connection.begin(false));
  pass(1999);
  assert.equal(tries.length, 2);
  pass(1);
  assert.equal(tries.length, 3);
  // With no connection lost there is nothing to wait for.
  tries[2].answer();
  let atOnce = false;
  void connection.whenBack().then(() => (atOnce = true));
  await settle();
  assert.ok(atOnce);
});

test('connection: any answer to anything means it is back, without waiting for a try', () => {
  const { connection, pass, reach, tries } = setUp();
  const stillOut = connection.begin(false);
  connection.lost(connection.begin(false));
  assert.equal(reach(), 'none');
  pass(500);
  // Even an answer the app will show as an error is an answer.
  connection.answered(stillOut);
  assert.equal(reach(), 'good');
  pass(60_000);
  assert.equal(tries.length, 0, 'the try that was coming up is called off');
});

test('connection: "Try again" asks at once, only once at a time, and a button pressed without a connection does not put the next try off', () => {
  const { connection, pass, reach, tries } = setUp();
  connection.tryAgain();
  assert.equal(tries.length, 0, 'there is nothing to try while the connection is good');
  connection.lost(connection.begin(false));
  connection.tryAgain();
  connection.tryAgain();
  assert.equal(tries.length, 1);
  assert.equal(connection.state().trying, true);
  tries[0].fail();
  // Two tries have failed by now, so the next one is due in four seconds.
  pass(3000);
  // Somebody presses "Save" three times meanwhile. Each press fails; none of them moves the next try.
  for (let i = 0; i < 3; i++) connection.lost(connection.begin(true));
  assert.equal(tries.length, 1);
  pass(1000);
  assert.equal(tries.length, 2, 'the try came when it was due');
  tries[1].answer();
  assert.equal(reach(), 'good');
});

test('connection: the browser saying it is offline counts at once, and saying it is online is worth a try at once', () => {
  const { connection, pass, reach, tries } = setUp();
  connection.online();
  assert.equal(tries.length, 0, 'online while nothing was lost is no news');
  connection.offline();
  assert.equal(reach(), 'none', 'before any request has failed');
  connection.offline();
  pass(2000);
  assert.equal(tries.length, 1, 'it is asked again by itself all the same: the browser may be wrong');
  tries[0].fail();
  pass(1000);
  connection.online();
  assert.equal(tries.length, 2, 'not after the four seconds that were left, but now');
  tries[1].fail();
  pass(1999);
  assert.equal(tries.length, 2);
  pass(1);
  assert.equal(tries.length, 3, 'and from the shortest pause again');
  tries[2].answer();
  assert.equal(reach(), 'good');
});

test('connection: a read that got no answer waits, is asked again when the connection is back, and answers whoever asked', async () => {
  const { connection, pass, reach, tries } = setUp();
  const goes: Request[] = [];
  const ask = () =>
    connection.carry(
      () => {
        const one = request();
        goes.push(one);
        return one.sent;
      },
      { sending: false, again: '/tickets' },
    );
  const first = ask();
  goes[0].fail(new Error('Failed to fetch'));
  await settle();
  assert.equal(reach(), 'none');
  assert.equal(goes.length, 1);
  // The screen asks again and again while it waits: every one of those joins the same wait and nothing is sent.
  const more = [ask(), ask(), ask()];
  await settle();
  assert.equal(goes.length, 1, 'nothing was sent while there was no connection');
  pass(2000);
  tries[0].answer();
  await settle();
  assert.equal(goes.length, 2, 'asked again once, for all four of them');
  goes[1].answer('the tickets');
  assert.deepEqual(await Promise.all([first, ...more]), ['the tickets', 'the tickets', 'the tickets', 'the tickets']);
  assert.equal(reach(), 'good');
  // Afterwards the same question is a new request again.
  const later = ask();
  assert.equal(goes.length, 3);
  goes[2].answer('more tickets');
  assert.equal(await later, 'more tickets');
});

test('connection: a read that loses the connection twice is asked a third time', async () => {
  const { connection, pass, tries } = setUp();
  const goes: Request[] = [];
  const asked = connection.carry(
    () => {
      const one = request();
      goes.push(one);
      return one.sent;
    },
    { sending: false, again: '/wallet' },
  );
  goes[0].fail(new NotSent());
  await settle();
  pass(2000);
  tries[0].answer();
  await settle();
  goes[1].fail(new NotSent());
  await settle();
  assert.equal(connection.state().reach, 'none');
  pass(2000);
  tries[1].answer();
  await settle();
  goes[2].answer('the wallet');
  assert.equal(await asked, 'the wallet');
});

test('connection: what was sent is never sent again by itself, and fails saying whether it is certain that it never left', async () => {
  const { connection, pass, reach, tries } = setUp();
  let sentTimes = 0;
  const send = (failure: unknown) =>
    connection.carry(
      () => {
        sentTimes++;
        return Promise.reject(failure);
      },
      { sending: true },
    );
  await assert.rejects(send(new NotSent()), (err) => err instanceof NoAnswer && err.neverLeft === true);
  assert.equal(reach(), 'none');
  await assert.rejects(send(new TypeError('Failed to fetch')), (err) => err instanceof NoAnswer && err.neverLeft === false);
  pass(2000);
  tries[0].answer();
  await settle();
  pass(60_000);
  assert.equal(sentTimes, 2, 'each was sent once, and not again when the connection came back');
  // A read that is asked only once (the try itself) fails the same way.
  await assert.rejects(connection.carry(() => Promise.reject(new NotSent()), { sending: false }), NoAnswer);
});

test('connection: the words for each state', () => {
  assert.equal(wordsFor({ reach: 'good', waitingFor: null, trying: false }), null);
  assert.equal(wordsFor({ reach: 'slow', waitingFor: 'loading', trying: false }), 'Still loading. The connection is slow.');
  assert.equal(wordsFor({ reach: 'slow', waitingFor: 'sending', trying: false }), 'Still sending. The connection is slow.');
  assert.equal(wordsFor({ reach: 'none', waitingFor: null, trying: false }), 'No connection. OTS will try again by itself.');
  assert.equal(wordsFor({ reach: 'none', waitingFor: null, trying: true }), 'No connection. OTS will try again by itself.', 'the same while a try is under way: the dial shows that');
});
