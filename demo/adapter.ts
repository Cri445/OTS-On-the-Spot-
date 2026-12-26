import type { Request, Response } from 'express';
import { sessionMiddleware } from '../server/auth';
import { buildRouter } from '../server/routes';
import { HttpError, type Ctx } from '../server/util';
import { clearCookie, cookieHeader, setCookie } from './cookies';
import { parseBytes, type DemoRouter, type RoutedRequest } from './shims/express';

/*
 * The bridge between the web app and the server code living in the same page:
 * it turns "POST /activities/3/join with this body" into the request and
 * response objects the route handlers expect, runs them, and hands back what
 * they answered. It does the job of server/app.ts, minus the network.
 */

export interface DemoResponse {
  status: number;
  /** Decoded JSON — or the bytes themselves when `contentType` says it is something else. */
  body: unknown;
  contentType?: string;
}

/** Answer one API request. `body` is JSON data, or a Blob for a picture upload. */
export type Handle = (method: string, pathAndQuery: string, body?: unknown) => Promise<DemoResponse>;

// The same limit server/app.ts gives its JSON reader.
const JSON_LIMIT = parseBytes('100kb');

const tooLarge = () => Object.assign(new Error('Request entity too large'), { status: 413 });

class DemoRequest implements RoutedRequest {
  params: Record<string, string> = {};
  headers: Record<string, string | undefined> = { cookie: cookieHeader() };
  body?: unknown;
  rawBody?: Uint8Array;
  /** Filled in by the session check when the cookie belongs to someone. */
  user?: unknown;
  readonly secure = location.protocol === 'https:';

  constructor(
    readonly method: string,
    readonly path: string,
    readonly query: Record<string, string | string[]>,
  ) {}

  get(name: string): string | undefined {
    return this.headers[name.toLowerCase()];
  }
}

class DemoReply {
  statusCode = 200;
  body: unknown = null;
  contentType?: string;
  sent = false;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(data: unknown): this {
    // Through text and back, so the app receives exactly what would have crossed the network.
    this.body = JSON.parse(JSON.stringify(data ?? null));
    this.sent = true;
    return this;
  }

  send(data: unknown): this {
    if (!(data instanceof Uint8Array) && typeof data !== 'string') return this.json(data);
    this.body = data;
    this.contentType ??= typeof data === 'string' ? 'text/html' : 'application/octet-stream';
    this.sent = true;
    return this;
  }

  set(name: string, value: string): this {
    if (name.toLowerCase() === 'content-type') this.contentType = value;
    return this;
  }

  type(mime: string): this {
    this.contentType = mime;
    return this;
  }

  cookie(name: string, value: string): this {
    setCookie(name, value);
    return this;
  }

  clearCookie(name: string): this {
    clearCookie(name);
    return this;
  }
}

/** "?tags=a&tags=b&free=1" → { tags: ['a', 'b'], free: '1' }, the way Express presents it. */
function parseQuery(search: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(search.keys())) {
    const values = search.getAll(key);
    query[key] = values.length > 1 ? values : values[0];
  }
  return query;
}

async function readBody(req: DemoRequest, body: unknown): Promise<void> {
  if (body === undefined) return;
  if (body instanceof Blob) {
    // An upload: left as bytes for the route's own reader, which checks type and size.
    req.headers['content-type'] = body.type;
    req.rawBody = new Uint8Array(await body.arrayBuffer());
    return;
  }
  const text = JSON.stringify(body);
  if (new TextEncoder().encode(text).length > JSON_LIMIT) throw tooLarge();
  req.headers['content-type'] = 'application/json';
  req.body = JSON.parse(text);
}

/** The same answers server/app.ts gives when a request fails. */
function failure(err: unknown): DemoResponse {
  const answer = (status: number, message: string, code: string): DemoResponse => ({ status, body: { error: { message, code } } });
  if (err instanceof HttpError) return answer(err.status, err.message, err.code);
  const status = (err as { status?: number } | null)?.status;
  if (status === 413) return answer(413, 'That upload is too large.', 'too_large');
  if (status === 400) return answer(400, 'That request could not be read.', 'bad_request');
  console.error(err);
  return answer(500, 'Something went wrong on our side. Please try again.', 'server_error');
}

export function createAdapter(ctx: Ctx): Handle {
  // In this build "express" is demo/shims/express.ts, so this is its router.
  const router = buildRouter(ctx) as unknown as DemoRouter;
  const attachUser = sessionMiddleware(ctx);

  return async function handle(method, pathAndQuery, body) {
    const reply = new DemoReply();
    try {
      const url = new URL(pathAndQuery, 'http://ots.invalid');
      const req = new DemoRequest(method.toUpperCase(), url.pathname, parseQuery(url.searchParams));
      await readBody(req, body);
      attachUser(req as unknown as Request, reply as unknown as Response, () => {});
      if (!(await router.dispatch(req, reply))) throw new HttpError(404, 'Not found', 'not_found');
      if (!reply.sent) throw new Error(`${req.method} ${req.path} finished without sending an answer`);
    } catch (err) {
      return failure(err);
    }
    return { status: reply.statusCode, body: reply.body, contentType: reply.contentType };
  };
}
