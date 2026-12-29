import type { DemoRuntime } from '../src/lib/demo-runtime';
import { forgetSavedDemo, type Backend } from './backend';
import type { Simulation } from './transport';

/** The demo controls offered to the web app. They act on the backend once it has started. */
export function createRuntime(starting: Promise<Backend>, simulation: Simulation): DemoRuntime {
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
      // The login and the greeting go with the save: the page that loads next finds none and begins a new demo.
      await forgetSavedDemo();
      // Load the page anew — at the map, not at a screen of the session that is gone.
      if (location.hash) location.replace(location.pathname + location.search);
      else location.reload();
    },
    connection: simulation.now,
    setConnection: simulation.set,
  };
}
