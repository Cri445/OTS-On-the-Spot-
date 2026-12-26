import { Buffer } from './buffer';
import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { scrypt as nobleScrypt } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';

/*
 * Stands in for `node:crypto` when the server code runs in a browser. It has
 * exactly the functions the server imports, with the same results as Node's —
 * except scrypt's work factor, see below.
 */

type Bytes = Uint8Array;
type Data = string | Bytes;

const toBytes = (data: Data): Bytes => (typeof data === 'string' ? new TextEncoder().encode(data) : data);

/** The part of Node's Hash and Hmac objects the server uses: feed data in, read the digest once. */
class Digest {
  constructor(private readonly hash: { update(data: Bytes): unknown; digest(): Bytes }) {}

  update(data: Data): this {
    this.hash.update(toBytes(data));
    return this;
  }

  digest(): Buffer;
  digest(encoding: string): string;
  digest(encoding?: string): Buffer | string {
    const out = Buffer.from(this.hash.digest());
    return encoding ? out.toString(encoding) : out;
  }
}

const ALGORITHMS = { sha1, sha256 };

function algorithm(name: string) {
  const found = ALGORITHMS[name.toLowerCase() as keyof typeof ALGORITHMS];
  if (!found) throw new Error(`Digest method not supported: ${name}`);
  return found;
}

export const createHash = (name: string): Digest => new Digest(algorithm(name).create());

export const createHmac = (name: string, key: Data): Digest => new Digest(hmac.create(algorithm(name), toBytes(key)));

export function randomBytes(size: number): Buffer {
  const out = Buffer.alloc(size);
  // The browser hands out at most 65 536 random bytes per call.
  for (let at = 0; at < size; at += 65_536) crypto.getRandomValues(out.subarray(at, Math.min(size, at + 65_536)));
  return out;
}

/** A whole number picked evenly from [min, max) — or from [0, min) when called with one argument. */
export function randomInt(min: number, max?: number): number {
  const low = max === undefined ? 0 : min;
  const span = (max ?? min) - low;
  if (!Number.isSafeInteger(low) || !Number.isSafeInteger(span) || span <= 0 || span > 2 ** 32) {
    throw new RangeError('randomInt needs a whole-number range of at most 2^32 values');
  }
  // Throw away draws from the uneven tail so every value stays equally likely.
  const limit = 2 ** 32 - (2 ** 32 % span);
  const draw = new Uint32Array(1);
  do crypto.getRandomValues(draw);
  while (draw[0] >= limit);
  return low + (draw[0] % span);
}

export function randomUUID(): string {
  // Built by hand: crypto.randomUUID() only exists on pages served securely.
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/*
 * Node's default cost is N = 16384, which takes a phone a noticeable moment in
 * plain JavaScript. Here the hash only guards accounts that live in this one
 * browser, so a light setting keeps signing up and logging in instant.
 */
const SCRYPT_COST = { N: 1024, r: 8, p: 1 };

export function scrypt(password: Data, salt: Data, keyLength: number, callback: (err: Error | null, key: Buffer) => void): void {
  // Node always answers later, never before scrypt() has returned.
  queueMicrotask(() => {
    let key: Buffer;
    try {
      key = Buffer.from(nobleScrypt(toBytes(password), toBytes(salt), { ...SCRYPT_COST, dkLen: keyLength }));
    } catch (err) {
      callback(err instanceof Error ? err : new Error(String(err)), Buffer.alloc(0));
      return;
    }
    callback(null, key);
  });
}

/** Compare two byte strings in a time that depends on their length only. */
export function timingSafeEqual(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
