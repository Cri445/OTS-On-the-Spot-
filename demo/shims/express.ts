import { Buffer } from './buffer';

/*
 * Stands in for Express when the server's routes run in a browser. It covers
 * what server/routes.ts uses and nothing more: a router with get/post/put/
 * patch/delete and ":name" path parameters, and the raw-body reader.
 *
 * The request and response objects themselves are made in demo/adapter.ts.
 */

/** The parts of a request this router reads or fills in. */
export interface RoutedRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  headers: Record<string, string | undefined>;
  body?: unknown;
  /** The request payload before any reader has looked at it. */
  rawBody?: Uint8Array;
}

export type Next = (err?: unknown) => void;
export type Handler = (req: RoutedRequest, res: unknown, next: Next) => unknown;

interface Route {
  method: string;
  pattern: RegExp;
  names: string[];
  handlers: Handler[];
}

/** "/groups/:code/join" → a pattern for the path plus the names of its parameters. */
function compilePath(path: string): { pattern: RegExp; names: string[] } {
  const names: string[] = [];
  const source = path
    .split('/')
    .map((part) => {
      if (!part.startsWith(':')) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(part.slice(1));
      return '([^/]+)';
    })
    .join('/');
  // Like Express: upper or lower case, with or without a slash at the end.
  return { pattern: new RegExp(`^${source}/?$`, 'i'), names };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw Object.assign(new Error('Malformed path'), { status: 400 });
  }
}

export class DemoRouter {
  private readonly routes: Route[] = [];

  get = (path: string, ...handlers: Handler[]) => this.add('GET', path, handlers);
  post = (path: string, ...handlers: Handler[]) => this.add('POST', path, handlers);
  put = (path: string, ...handlers: Handler[]) => this.add('PUT', path, handlers);
  patch = (path: string, ...handlers: Handler[]) => this.add('PATCH', path, handlers);
  delete = (path: string, ...handlers: Handler[]) => this.add('DELETE', path, handlers);

  private add(method: string, path: string, handlers: Handler[]): this {
    this.routes.push({ method, ...compilePath(path), handlers });
    return this;
  }

  /**
   * Run the handlers of the first route that fits. Resolves to false when no
   * route answered. Whatever a handler throws — or passes to next() — is
   * thrown from here.
   */
  async dispatch(req: RoutedRequest, res: unknown): Promise<boolean> {
    for (const route of this.routes) {
      if (route.method !== req.method) continue;
      const match = route.pattern.exec(req.path);
      if (!match) continue;
      req.params = Object.fromEntries(route.names.map((name, i) => [name, decode(match[i + 1])]));
      if (await answeredBy(route.handlers, req, res)) return true;
    }
    return false;
  }
}

/** Run a route's handlers in turn. Resolves to false when every one of them passed the request on with next(). */
async function answeredBy(handlers: Handler[], req: RoutedRequest, res: unknown): Promise<boolean> {
  for (const handler of handlers) {
    let passedOn = false;
    let failure: { err: unknown } | undefined;
    await handler(req, res, (err) => {
      if (err === undefined) passedOn = true;
      else failure = { err };
    });
    if (failure) throw failure.err;
    if (!passedOn) return true;
  }
  return false;
}

export const Router = (): DemoRouter => new DemoRouter();

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** "4mb" → 4194304. */
export function parseBytes(limit: number | string): number {
  if (typeof limit === 'number') return limit;
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(limit.trim());
  if (!match) throw new Error(`Not a size: ${limit}`);
  return Math.floor(Number(match[1]) * UNITS[(match[2] ?? 'b').toLowerCase()]);
}

/** The reader for uploads sent as plain bytes: puts them on req.body as a Buffer when the content type is on the list. */
function raw(options: { type: string | string[]; limit?: number | string }): Handler {
  const types = [options.type].flat().map((t) => t.toLowerCase());
  const limit = parseBytes(options.limit ?? '100kb');
  return (req, _res, next) => {
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (req.rawBody && types.includes(type)) {
      if (req.rawBody.length > limit) throw Object.assign(new Error('Request entity too large'), { status: 413 });
      req.body = Buffer.from(req.rawBody);
    }
    next();
  };
}

export default { Router, raw };
