import type { DemoRuntime } from '../src/lib/demo-runtime';
import { forgetSavedDemo, type Backend } from './backend';
import { clearAllCookies } from './cookies';

/** The demo controls offered to the web app. They act on the backend once it has started. */
export function createRuntime(starting: Promise<Backend>): DemoRuntime {
  let backend: Backend | undefined;
  starting.then(
    (started) => (backend = started),
    () => {
      /* reported where the page starts the backend */
    },
  );

  return {
    skipTime: (hours) => backend?.skipTime(hours),
    skippedHours: () => backend?.skippedHours() ?? 0,
    async reset() {
      await forgetSavedDemo();
      clearAllCookies();
      // Load the page anew — at the map, not at a screen of the session that is gone.
      if (location.hash) location.replace(location.pathname + location.search);
      else location.reload();
    },
  };
}
