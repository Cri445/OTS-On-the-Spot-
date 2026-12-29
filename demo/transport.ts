import { NotSent, type Transport } from '../src/api';
import { connection } from '../src/lib/connection';
import type { SimulatedConnection } from '../src/lib/demo-runtime';
import type { Backend } from './backend';

/** Sends the web app's API calls to the server code in this page instead of over the network. */
export function createTransport(backend: Promise<Backend>): Transport {
  return async ({ method, path, body }) => {
    let server: Backend;
    try {
      server = await backend;
    } catch {
      const message = "The demo couldn't start in this browser. Reload the page to try again.";
      return { status: 500, body: { error: { message, code: 'demo_unavailable' } } };
    }
    const answer = await server.handle(method, path, body);
    // Everything the app asks for is JSON; anything else (a picture's bytes) is passed on untouched.
    return { status: answer.status, body: answer.contentType ? answer.body : server.linkPictures(answer.body) };
  };
}

/*
 * The server of this demo is in the page and answers at once, so a slow or a lost connection can never be seen
 * here. To show what the app does with one, the demo guide can switch a simulated one on: every call is then
 * held up, or fails, on its way to the server in the page, exactly where a real network would do it. Nothing
 * else of the app knows that it is not real.
 */

/** How long an answer takes on the simulated slow connection, in milliseconds. */
const SLOW_ANSWER_MS = 2500;

/** The simulated connection, and the transport that goes over it. */
export interface Simulation {
  transport: Transport;
  now(): SimulatedConnection;
  set(next: SimulatedConnection): void;
}

/** Put a connection that can be made slow, or taken away, in front of a transport. It starts as `start`. */
export function simulateConnection(carry: Transport, start: SimulatedConnection = 'good'): Simulation {
  let now: SimulatedConnection = 'good';
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const gone = () => now === 'none';

  const set = (next: SimulatedConnection): void => {
    const before = now;
    now = next;
    // What a browser does when the network goes and comes back: it says so, before any request has found out.
    if (next === 'none' && before !== 'none') connection.offline();
    if (next !== 'none' && before === 'none') connection.online();
  };
  set(start);

  return {
    now: () => now,
    set,
    async transport(request) {
      if (gone()) throw new NotSent();
      if (now === 'slow') await pause(SLOW_ANSWER_MS);
      // The connection may have gone while this one was on its way.
      if (gone()) throw new NotSent();
      return carry(request);
    },
  };
}

/** What the address asks the demo to start with: "?connection=slow" or "?connection=none", for trying how the app starts on one. */
export function connectionAskedFor(search: string): SimulatedConnection {
  const asked = new URLSearchParams(search).get('connection');
  return asked === 'slow' || asked === 'none' ? asked : 'good';
}
