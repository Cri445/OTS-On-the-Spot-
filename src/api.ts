/** A failed API call, carrying the message the server wants the person to read. */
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

/** Carries one request to the API and brings back the answer. Fails only when the API can't be reached at all. */
export type Transport = (request: ApiRequest) => Promise<ApiResponse>;

const overHttp: Transport = async ({ method, path, body }) => {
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

/** Send API calls some other way than over HTTP. The static demo uses this to answer them inside the page. */
export function setTransport(next: Transport): void {
  transport = next;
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

async function send<T>(request: ApiRequest): Promise<T> {
  let res: ApiResponse;
  try {
    res = await transport(request);
  } catch {
    throw new ApiError(0, "Can't reach OTS right now. Check your connection and try again.", 'network');
  }
  if (res.status < 200 || res.status > 299) {
    const error = (res.body as { error?: { message?: string; code?: string } } | null)?.error;
    const told = res.status === 401 && error?.code === 'auth_required' ? authLost?.() : undefined;
    throw new ApiError(res.status, told || (error?.message ?? 'Something went wrong. Please try again.'), error?.code ?? 'error');
  }
  return res.body as T;
}

export function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  return send<T>({ method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'), path, body: init.body });
}

/** Send a picture as raw bytes. */
export function upload<T>(path: string, image: Blob): Promise<T> {
  return send<T>({ method: 'POST', path, body: image });
}

export const post = <T,>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');
