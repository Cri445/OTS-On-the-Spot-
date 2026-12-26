/*
 * The static demo logs a first-time visitor in as the Demo persona, so nothing
 * is locked on arrival. That it has done so is noted in the browser, so that
 * someone who then logs out on purpose stays logged out.
 *
 * The note goes with the demo's saved database: whenever the demo starts on a
 * new database (see demo/backend.ts) it is dropped, and the visitor is greeted
 * again.
 */

// One site can hold several copies of the demo. Like everything else the demo
// stores (see demo/storage-scope.ts), the note is kept per copy.
const noteKey = (): string => `ots:demo-welcomed:${location.pathname.replace(/[^/]*$/, '')}`;

/** For a visit that leaves the stored note alone: whether its one greeting is still to come. */
let owedThisVisit: boolean | null = null;

/** Whether to greet the visitor now. Asking counts: the next call says no. */
export function takeDemoWelcome(): boolean {
  if (owedThisVisit !== null) {
    const owed = owedThisVisit;
    owedThisVisit = false;
    return owed;
  }
  try {
    if (localStorage.getItem(noteKey())) return false;
    localStorage.setItem(noteKey(), '1');
  } catch {
    /* no storage: greet them anyway, every time */
  }
  return true;
}

/**
 * Greet the visitor on this visit whatever the note says, and leave the note
 * as it is. For a demo that runs beside its saved database instead of on it.
 */
export function welcomeThisVisitOnly(): void {
  owedThisVisit = true;
}

/** Greet the visitor (and log them in as Demo) again the next time the demo starts. */
export function forgetDemoWelcome(): void {
  try {
    localStorage.removeItem(noteKey());
  } catch {
    /* no storage, nothing to forget */
  }
}
