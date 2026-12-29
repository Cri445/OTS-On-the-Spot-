// Has to stay first: the server code below counts on the globals it sets up.
import './globals';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, MemoryRouter, useLocation } from 'react-router';
import '@fontsource-variable/bricolage-grotesque';
import 'leaflet/dist/leaflet.css';
import '../src/styles.css';
import { setTransport } from '../src/api';
import { App } from '../src/App';
import { AppProvider } from '../src/app-context';
import { routerKind } from '../src/lib/app-url';
import { setDemoRuntime } from '../src/lib/demo-runtime';
import { startBackend } from './backend';
import { createRuntime } from './runtime';
import { connectionAskedFor, createTransport, simulateConnection } from './transport';

/*
 * The static demo: the complete app with no server behind it. The API the web
 * app talks to runs inside this page (see backend.ts), so the folder this
 * builds into can be put on any static host.
 */

/** Resolves once the browser has had the chance to draw what is on screen. */
function afterNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    // A tab in the background draws nothing, so don't wait on a frame for ever.
    const timer = setTimeout(resolve, 150);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(resolve, 0);
    });
  });
}

// Starting the backend keeps the browser busy for a moment. Let the loading
// screen and the opening animation appear first; the app's first API calls
// simply wait until the backend is up.
const backend = afterNextPaint().then(startBackend);
backend.catch((err) => console.error('The demo backend failed to start', err));

const transport = createTransport(backend);
// The app's calls go over a connection that the demo guide can make slow or take away (see transport.ts). While the
// backend is still starting, a wait is the demo's own doing and not that connection's.
const simulation = simulateConnection(transport, connectionAskedFor(window.location.search));
setTransport(simulation.transport, backend);
const runtime = createRuntime(backend, simulation);
setDemoRuntime(runtime);
// Also within reach of the browser console (and of scripts/demo-smoke.cjs): otsDemo.skipTime(24). The checks
// that hold the screen against what the server in this page answers read it with otsDemo.ask('/activities'), which
// goes straight to that server whatever the simulated connection is like.
const ask = (path: string) => transport({ method: 'GET', path }).then((answer) => answer.body);
Object.assign(window, { otsDemo: { ...runtime, ask } });

/*
 * Some hosts that show the page in a sandboxed frame reload it under the
 * visitor when a new version is published, and offer a hook to carry a little
 * state across. We carry the screen they were on.
 */
interface Carried {
  path?: string;
}
interface HostReload {
  data?: Carried;
  ready?: (start: (data: Carried) => void) => void;
  snapshot?: (take: () => Carried) => void;
}
const hostReload = (window as { claude?: { hot?: HostReload } }).claude?.hot;

/*
 * Such a frame has no storage, so the demo that comes back after the reload is
 * a new one: the visitor is the Demo persona again, and a group, a ticket or
 * an activity from before is not in it. Only the screens every new demo has
 * are carried; from anywhere else the visitor comes back to the map.
 */
const IN_EVERY_DEMO = /^\/(tickets|hosting|wallet|profile|admin|host)?(\?.*)?$/;
const carriable = (path: string | undefined): string => (path && IN_EVERY_DEMO.test(path) ? path : '/');

function RememberScreen() {
  const location = useLocation();
  useEffect(() => {
    hostReload?.snapshot?.(() => ({ path: carriable(location.pathname + location.search) }));
  }, [location]);
  return null;
}

// Addresses: "#/a/12" works on any static host; "memory" keeps the address
// bar untouched for places where the page must not change its own address.
function start(carried: Carried): void {
  const app = (
    <AppProvider>
      <App />
    </AppProvider>
  );
  // From here on the same as src/main.tsx — keep the two in step.
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {routerKind === 'memory' ? (
        <MemoryRouter initialEntries={[carriable(carried.path)]}>
          <RememberScreen />
          {app}
        </MemoryRouter>
      ) : (
        <HashRouter>{app}</HashRouter>
      )}
    </StrictMode>,
  );
}

if (hostReload?.ready) hostReload.ready((carried) => start(carried ?? {}));
else start(hostReload?.data ?? {});

/*
 * As a folder on a web host the demo keeps a copy of itself in the browser
 * (sw.js, see vite.demo.config.ts), so that it opens without a connection and
 * can sit on a phone's home screen. The one-file copy and the build for
 * sandboxed frames link no install manifest and get none. Neither does a copy
 * served from the developer's own machine, where a kept copy would only hide
 * the next build; "?offline-copy" in the address asks for it all the same,
 * which is how scripts/demo-smoke.cjs tries it.
 */
function keepOfflineCopy(): void {
  if (!('serviceWorker' in navigator) || !document.querySelector('link[rel="manifest"]')) return;
  const ownMachine = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  if (window.location.protocol !== 'https:' && !ownMachine) return;
  if (ownMachine && !new URLSearchParams(window.location.search).has('offline-copy')) return;
  const register = () => {
    // Without it the demo works as before, so a refusal is nothing to report.
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
keepOfflineCopy();
