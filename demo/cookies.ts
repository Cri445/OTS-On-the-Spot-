/*
 * The page's own cookie jar. A real browser would keep the session cookie the
 * server sets; here the "server" is code in the same page, so the page holds
 * on to it itself.
 *
 * The jar lives in memory and is stored as part of the save, next to the
 * database (see backend.ts). A session cookie means something only to the
 * database that handed it out, so the two are kept, or lost, together: a tab
 * that carries on from another tab's save is logged in as that save says, and
 * a login made on a copy that was not kept goes with the copy.
 */

const jar = new Map<string, string>();
let changed: (() => void) | undefined;

export function setCookie(name: string, value: string): void {
  jar.set(name, value);
  changed?.();
}

export function clearCookie(name: string): void {
  if (jar.delete(name)) changed?.();
}

/** Every cookie in the jar, to go into the save. */
export const allCookies = (): Record<string, string> => Object.fromEntries(jar);

/** Start from the cookies that were saved with the database. */
export function restoreCookies(saved: Record<string, string>): void {
  jar.clear();
  for (const [name, value] of Object.entries(saved)) jar.set(name, value);
}

/** Call `listener` whenever a cookie is set or taken away. */
export function onCookieChange(listener: () => void): void {
  changed = listener;
}

/** The Cookie header a browser would send, or undefined when the jar is empty. */
export function cookieHeader(): string | undefined {
  if (!jar.size) return undefined;
  return [...jar].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');
}
