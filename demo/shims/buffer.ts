// The npm package, named by its file: a bare "buffer" means Node's own module to some tools.
import { Buffer } from 'buffer/index.js';

/*
 * The server code expects Node's Buffer. In a browser the `buffer` package
 * provides one, but it predates the "base64url" encoding the server uses for
 * session tokens, so that encoding is added here.
 */

type Encodable = { toString(encoding?: string, start?: number, end?: number): string };

const plainToString = Buffer.prototype.toString;
Buffer.prototype.toString = function (this: Encodable, encoding?: string, start?: number, end?: number): string {
  if (encoding !== 'base64url') return plainToString.call(this, encoding, start, end);
  return plainToString.call(this, 'base64', start, end).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// Reading needs no work of its own: the package's base64 reader already accepts the URL-safe alphabet.
const plainFrom = Buffer.from as (value: unknown, encodingOrOffset?: unknown, length?: number) => Buffer;
Buffer.from = ((value: unknown, encodingOrOffset?: unknown, length?: number) =>
  plainFrom.call(Buffer, value, encodingOrOffset === 'base64url' ? 'base64' : encodingOrOffset, length)) as typeof Buffer.from;

export { Buffer };
