/*
 * The static demo logs a first-time visitor in as the Demo persona, so nothing
 * is locked on arrival. That it has done so is remembered, so that someone
 * who then logs out on purpose stays logged out.
 *
 * The memory belongs to the demo's database. demo/backend.ts stores it as part
 * of the save and hands it back when a page starts on that save, in whichever
 * tab. A page that starts on a new database has greeted nobody yet.
 */

let welcomed = false;

/** Whether to greet the visitor now. Asking counts: the next call says no. */
export function takeDemoWelcome(): boolean {
  if (welcomed) return false;
  welcomed = true;
  return true;
}

/** Whether the visitor of this demo has been greeted, to go into the save. */
export const demoWelcomed = (): boolean => welcomed;

/** Carry on from a saved demo: whether its visitor had been greeted. */
export function setDemoWelcomed(value: boolean): void {
  welcomed = value;
}
