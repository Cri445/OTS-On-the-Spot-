import { PENDING_TTL_MS } from '../server/activities';
import { loadConfig } from '../server/config';
import { Db } from '../server/db';
import { ensureDemoData } from '../server/demo';
import { bundledPhoto } from './photos';
import { settleExpiredHolds } from '../server/groups';
import { DemoIdentityProvider } from '../server/identity';
import { sweepOrphanImages } from '../server/images';
import { DemoPaymentProvider } from '../server/payments';
import { iso, type Ctx } from '../server/util';
import { forgetDemoWelcome, welcomeThisVisitOnly } from '../src/lib/demo-welcome';
import { createAdapter, type Handle } from './adapter';
import { clearAllCookies, setStoredCookiesAside } from './cookies';
import { createPictureLinker, type LinkPictures } from './pictures';
import { clearSave, loadSave, writeSave, type SavedDemo } from './save';
import { exportDatabase, loadSqlite, onDatabaseWrite, restoreOnNextOpen } from './shims/sqlite';
import { ageStoredTimes } from './time-skip';

/*
 * The OTS server, started inside the page: the same database layer, routes and
 * business rules as server/index.ts, on an in-browser SQLite database.
 */

export interface Backend {
  /** Answer one API request, as the server would. */
  handle: Handle;
  /** Make the picture addresses in an API answer showable in this page. */
  linkPictures: LinkPictures;
  /** The housekeeping a server does every now and then. */
  tidyUp(): void;
  skipTime(hours: number): void;
  skippedHours(): number;
}

const SAVE_DELAY_MS = 300;
const TIDY_EVERY_MS = 20_000;

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let skippedHours = 0;
let savingStopped = false;

function saveNow(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (savingStopped) return;
  try {
    const database = exportDatabase();
    if (database) void writeSave({ database, skippedHours });
  } catch (err) {
    // Saving is a convenience; the demo carries on without it. The next change tries again.
    console.warn('The demo could not be saved just now.', err);
  }
}

/** Save once things have been quiet for a moment, so a burst of changes costs one write. */
function saveSoon(): void {
  if (savingStopped) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
}

function saveIfWaiting(): void {
  if (saveTimer !== undefined) saveNow();
}

/** Stop saving and throw away what this browser has stored of the demo's database. */
export async function forgetSavedDemo(): Promise<void> {
  savingStopped = true;
  clearTimeout(saveTimer);
  await clearSave();
}

/** The same housekeeping server/index.ts runs: return holds that ran out, clear abandoned checkouts, old sessions and unused photos. */
function tidyUp(ctx: Ctx): void {
  settleExpiredHolds(ctx).catch((err) => console.error('Hold sweep failed', err));
  const now = ctx.now();
  ctx.db.run(`DELETE FROM tickets WHERE status = 'pending' AND created_at <= ?`, iso(new Date(now.getTime() - PENDING_TTL_MS)));
  ctx.db.run('DELETE FROM sessions WHERE expires_at <= ?', iso(now));
  ctx.db.run('DELETE FROM login_challenges WHERE expires_at <= ?', iso(now));
  sweepOrphanImages(ctx);
}

/** Build the server's working parts on a database — the one left by the last visit, or a new empty one. */
async function startOn(save: SavedDemo | null): Promise<Backend> {
  if (save) restoreOnNextOpen(save.database);
  const ctx: Ctx = {
    db: new Db(':memory:'),
    config: { ...loadConfig({}), demoMode: true, rateLimit: false },
    now: () => new Date(),
    payments: new DemoPaymentProvider(),
    identity: new DemoIdentityProvider(),
    photos: bundledPhoto,
  };
  // As on a server start: a first visit gets the demo logins and a full map; a
  // returning one only gets what is missing by now.
  const seedMap = () => ensureDemoData(ctx, { allCities: true });
  await seedMap();
  skippedHours = save?.skippedHours ?? 0;

  return {
    handle: createAdapter(ctx),
    linkPictures: createPictureLinker(ctx),
    tidyUp: () => tidyUp(ctx),
    skippedHours: () => skippedHours,
    skipTime(hours) {
      if (!Number.isFinite(hours) || hours <= 0) throw new RangeError('skipTime needs a positive number of hours.');
      ageStoredTimes(ctx.db, hours);
      skippedHours += hours;
      tidyUp(ctx);
      // The map should not stay empty just because everything on it has ended.
      seedMap().catch((err) => console.error('Could not refill the map', err));
      saveNow();
    },
  };
}

export async function startBackend(): Promise<Backend> {
  await loadSqlite();
  let backend: Backend | undefined;
  const save = await loadSave();
  if (typeof save === 'object') {
    try {
      backend = await startOn(save);
    } catch (err) {
      // Whatever is wrong with it, a save that stops the demo from starting must not do so on every visit.
      console.warn('The saved demo could not be opened, so it starts afresh.', err);
      await clearSave();
    }
  }
  if (!backend) {
    if (save === 'unreachable') {
      // Storage did not answer; it may hold a good save all the same. This visit gets a demo of its own and
      // leaves alone what belongs to the saved one: the save itself (see save.ts), its login and its greeting.
      setStoredCookiesAside();
      welcomeThisVisitOnly();
    } else {
      // A new database knows none of the sessions an earlier one handed out, and nobody has been greeted on it yet.
      clearAllCookies();
      forgetDemoWelcome();
    }
    backend = await startOn(null);
  }

  onDatabaseWrite(saveSoon);
  saveSoon();
  // Leaving the page is the last chance to write down a change that is still waiting.
  addEventListener('pagehide', saveIfWaiting);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveIfWaiting());
  setInterval(backend.tidyUp, TIDY_EVERY_MS);
  return backend;
}
