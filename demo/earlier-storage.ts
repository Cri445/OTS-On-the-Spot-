import { STORAGE_SCOPE } from './storage-scope';

/*
 * Where the demo used to keep who is logged in and whether the visitor has
 * been greeted: beside the save, in localStorage. Both are part of the save
 * now (see backend.ts). A save that was made before that has neither in it,
 * and for such a save they are still read from here, so a returning visitor
 * comes back as who they were.
 */

const COOKIES = `ots:demo-cookies:${STORAGE_SCOPE}`;
const WELCOMED = `ots:demo-welcomed:${STORAGE_SCOPE}`;

/** The cookies an earlier version of the demo stored for this copy of it. */
export function earlierCookies(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COOKIES) ?? '{}');
    if (stored && typeof stored === 'object') {
      return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }
  } catch {
    /* storage is blocked, or holds something unreadable */
  }
  return {};
}

/** Whether an earlier version of the demo noted that it had greeted the visitor. */
export function earlierWelcome(): boolean {
  try {
    return localStorage.getItem(WELCOMED) !== null;
  } catch {
    return false;
  }
}

/** They belonged to a database that is gone: a new one must not pick them up. */
export function forgetEarlierStorage(): void {
  try {
    localStorage.removeItem(COOKIES);
    localStorage.removeItem(WELCOMED);
  } catch {
    /* no storage, nothing to forget */
  }
}
