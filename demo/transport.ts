import type { Transport } from '../src/api';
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
