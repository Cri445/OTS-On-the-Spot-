import { connection, NoAnswer, NotSent } from './lib/connection';

/**
 * A failed API call, carrying the message the server wants the person to read. Two codes are the app's own, for a
 * call the server never answered: "offline" when it is certain that the call never left, "network" when it may
 * have arrived and only the answer was lost.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string,
  ) {
    super(message);
  }
}

export interface ApiRequest {
  method: string;
  /** Where to, below /api — query string included. */
  path: string;
  /** Data to send as JSON, or a Blob to send as it is. */
  body?: unknown;
}

export interface ApiResponse {
  status: number;
  /** The decoded JSON answer; null when there was none. */
  body: unknown;
}

/**
 * Carries one request to the API and brings back the answer. Fails only when the API can't be reached at all:
 * with NotSent when it is certain that the request never left, with anything else when nobody can tell.
 */
export type Transport = (request: ApiRequest) => Promise<ApiResponse>;

export { NotSent };

const overHttp: Transport = async ({ method, path, body }) => {
  // What would change something is not handed to a network that is not there: only then is it certain that it
  // never left. Once it has been handed over, a failure can mean that it arrived and the answer was lost,
  // whatever the browser says about its network afterwards. A browser can also be wrong about having none, so
  // a read is tried all the same, and once the server has answered one, everything is sent again.
  if (method !== 'GET' && navigator.onLine === false && connection.state().reach === 'none') throw new NotSent();
  const raw = body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': raw ? body.type : 'application/json' },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    credentials: 'same-origin',
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

let transport = overHttp;
/** Settles once the transport can carry requests. Until then a wait is not the connection's doing. */
let ready: Promise<unknown> = Promise.resolve();
let overTheNetwork = true;

/**
 * Send API calls some other way than over HTTP. The static demo uses this to answer them inside the page; its
 * server takes a moment to start, and `whenReady` says when it has.
 */
export function setTransport(next: Transport, whenReady: Promise<unknown> = Promise.resolve()): void {
  transport = next;
  ready = whenReady.catch(() => {});
  // What the browser knows about the network says nothing about a transport that does not use it.
  overTheNetwork = false;
}

// The browser hears of a lost connection before any request does, and of its return before any try comes round.
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => overTheNetwork && connection.offline());
  window.addEventListener('online', () => overTheNetwork && connection.online());
}

let authLost: (() => string | void) | null = null;

/**
 * Be told when the server answers that nobody is logged in to a call that needs
 * an account: the session ran out, or was ended somewhere else. A wrong
 * password at login is a different answer and does not count.
 *
 * The listener may answer with the words it has put on screen about it. The
 * refused call then fails with those same words, so a screen that reports its
 * own failures has nothing different to say.
 */
export function onAuthLost(listener: (() => string | void) | null): void {
  authLost = listener;
}

/** What a person reads when something they did could not be sent, or may not have arrived. */
const NEVER_LEFT = 'No connection, so that did not go through. Try again when the connection is back.';
const NO_ANSWER = "Can't reach OTS right now, so that may not have gone through. Have a look before you send it again.";

interface How {
  /** Nobody waits for this on screen: it never shows as a slow connection. */
  quiet?: boolean;
  /** Asked once: without an answer it fails, where a read would wait for the connection and be asked again. */
  once?: boolean;
}

async function send<T>(request: ApiRequest, how: How = {}): Promise<T> {
  const reading = request.method === 'GET';
  let res: ApiResponse;
  // Before the transport can carry anything, a wait is not the connection's doing and is not counted as one.
  await ready;
  try {
    // A read is asked again by itself once the connection is back. What was sent fails instead: see below.
    res = await connection.carry(() => transport(request), { sending: !reading, quiet: how.quiet, again: reading && !how.once ? request.path : undefined });
  } catch (err) {
    // Sending something twice can do it twice, so this is for whoever sent it to decide, knowing what is known.
    const neverLeft = err instanceof NoAnswer && err.neverLeft;
    throw new ApiError(0, neverLeft ? NEVER_LEFT : NO_ANSWER, neverLeft ? 'offline' : 'network');
  }
  if (res.status < 200 || res.status > 299) {
    const error = (res.body as { error?: { message?: string; code?: string } } | null)?.error;
    const told = res.status === 401 && error?.code === 'auth_required' ? authLost?.() : undefined;
    throw new ApiError(res.status, told || (error?.message ?? 'Something went wrong. Please try again.'), error?.code ?? 'error');
  }
  return res.body as T;
}

export function api<T>(path: string, init: { method?: string; body?: unknown; quiet?: boolean } = {}): Promise<T> {
  return send<T>({ method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'), path, body: init.body }, { quiet: init.quiet });
}

// How the connection finds out that the server answers again: the smallest thing there is to ask, asked once.
connection.askWith(() => send({ method: 'GET', path: '/config' }, { quiet: true, once: true }));

/** Send a picture as raw bytes. */
export function upload<T>(path: string, image: Blob): Promise<T> {
  return send<T>({ method: 'POST', path, body: image });
}

export const post = <T,>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');
