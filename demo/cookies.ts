import { STORAGE_SCOPE } from './storage-scope';

/*
 * The page's own cookie jar. A real browser would keep the session cookie the
 * server sets; here the "server" is code in the same page, so the page holds
 * on to it itself — in memory, and in localStorage so a reload stays logged in.
 */

const STORAGE_KEY = `ots:demo-cookies:${STORAGE_SCOPE}`;

function readStored(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (stored && typeof stored === 'object') {
      return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }
  } catch {
    /* storage is blocked (private window, sandboxed frame) or holds something unreadable */
  }
  return {};
}

const jar = new Map<string, string>(Object.entries(readStored()));
let keeping = true;

function store(): void {
  if (!keeping) return;
  try {
    if (jar.size) localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(jar)));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* no storage: the cookies last until the page is closed */
  }
}

export function setCookie(name: string, value: string): void {
  jar.set(name, value);
  store();
}

export function clearCookie(name: string): void {
  jar.delete(name);
  store();
}

export function clearAllCookies(): void {
  jar.clear();
  store();
}

/**
 * For a visit that must leave what is stored alone: start with no cookies, and
 * keep the ones set from now on in memory only. The stored ones stay as they
 * are, for the next visit.
 */
export function setStoredCookiesAside(): void {
  keeping = false;
  jar.clear();
}

/** The Cookie header a browser would send, or undefined when the jar is empty. */
export function cookieHeader(): string | undefined {
  if (!jar.size) return undefined;
  return [...jar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');
}
