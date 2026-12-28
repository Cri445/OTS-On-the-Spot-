/*
 * What somebody has typed into a form and not sent yet, kept for as long as
 * the browser tab lives. A form can be taken from under their hands: the
 * session ends, and they are sent to log in and back; or the page loads anew
 * by itself, as the static demo does when another tab has saved something
 * newer. The form then opens with what was typed.
 *
 * Only the host form and the profile form keep a draft. Nothing typed into a
 * login form is ever kept: no password, no code.
 *
 * Where the browser refuses storage, as inside a sandboxed frame, nothing is
 * kept and the forms work as they do without drafts.
 */

// A form lays its draft over what it would show without one, so a field that was added since the draft was written
// does no harm. Count this up when a field changes its kind or its meaning: drafts of the version before are then not read.
const VERSION = 1;

// One site can hold several copies of the static demo, which the browser gives the same storage (see demo/storage-scope.ts).
const COPY = import.meta.env.VITE_STATIC_DEMO === '1' ? location.pathname.replace(/[^/]*$/, '') : '';
const PREFIX = `ots:draft:${VERSION}:${COPY}:`;

// A draft belongs to the account that typed it. `form` names the form, such as "profile".
const keyOf = (owner: number, form: string): string => `${PREFIX}${owner}:${form}`;

/** The draft this account left of a form in this tab, or null. */
export function readDraft<T extends object>(owner: number, form: string): T | null {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(keyOf(owner, form)) ?? 'null');
    if (kept && typeof kept === 'object') return kept as T;
  } catch {
    /* no storage, or something unreadable in it: there is no draft */
  }
  return null;
}

export function writeDraft(owner: number, form: string, values: object): void {
  try {
    sessionStorage.setItem(keyOf(owner, form), JSON.stringify(values));
  } catch {
    /* no storage, or no room left in it: the form carries on without a draft */
  }
}

/** Forget a draft: the form was sent, or what was typed has been thrown away. */
export function dropDraft(owner: number, form: string): void {
  try {
    sessionStorage.removeItem(keyOf(owner, form));
  } catch {
    /* no storage, nothing to forget */
  }
}

/** Forget every draft in this tab, whoever typed it. */
export function dropAllDrafts(): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith('ots:draft:')) sessionStorage.removeItem(key);
    }
  } catch {
    /* no storage, nothing to forget */
  }
}
