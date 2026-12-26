// Has to stay first: the server code below counts on the globals it sets up.
import './globals';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, MemoryRouter } from 'react-router';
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
import { createTransport } from './transport';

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

setTransport(createTransport(backend));
const runtime = createRuntime(backend);
setDemoRuntime(runtime);
// Also within reach of the browser console (and of scripts/demo-smoke.cjs): otsDemo.skipTime(24)
Object.assign(window, { otsDemo: runtime });

// Addresses: "#/a/12" works on any static host; "memory" keeps the address
// bar untouched for places where the page must not change its own address.
const Router = routerKind === 'memory' ? MemoryRouter : HashRouter;

// From here on the same as src/main.tsx — keep the two in step.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <AppProvider>
        <App />
      </AppProvider>
    </Router>
  </StrictMode>,
);
