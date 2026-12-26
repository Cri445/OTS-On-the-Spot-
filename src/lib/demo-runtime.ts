// The static demo runs the whole server inside the page (see demo/). This is
// how screens reach its controls — and how they can tell it is that demo at
// all: against a real server there is no runtime.

export interface DemoRuntime {
  /**
   * Move the demo's clock forward, so activities end and earnings become payable.
   *
   * The page itself keeps showing the real time: skipping makes everything the
   * demo has stored that much older instead (an activity that was starting in
   * 3 hours started 27 hours ago after skipTime(30)). Screens that are open
   * keep what they loaded, so have them load their data again afterwards —
   * without reloading the page: where the browser refuses storage, a reload
   * starts the demo afresh.
   */
  skipTime(hours: number): void;
  /** Hours the clock has been moved forward so far. */
  skippedHours(): number;
  /** Throw away everything done in this browser and start the demo afresh. */
  reset(): Promise<void>;
}

let current: DemoRuntime | null = null;

/** The demo's controls, or null when the app talks to a real server. */
export const getDemoRuntime = (): DemoRuntime | null => current;

export function setDemoRuntime(runtime: DemoRuntime): void {
  current = runtime;
}
