import { PENDING_TTL_MS } from '../server/activities';
import { loadConfig } from '../server/config';
import { Db } from '../server/db';
import { ensureDemoData } from '../server/demo';
import { ensureDemoWorld } from '../server/demo-world';
import { bundledPhoto } from './photos';
import { settleExpiredHolds } from '../server/groups';
import { retryOwedRefunds } from '../server/hosting';
import { DemoIdentityProvider } from '../server/identity';
import { sweepOrphanImages } from '../server/images';
import { DemoPaymentProvider } from '../server/payments';
import { iso, type Ctx } from '../server/util';
import { demoWelcomed, setDemoWelcomed } from '../src/lib/demo-welcome';
import { dropAllDrafts } from '../src/lib/drafts';
import { createAdapter, type Handle } from './adapter';
import { allCookies, onCookieChange, restoreCookies } from './cookies';
import { earlierCookies, earlierWelcome, forgetEarlierStorage } from './earlier-storage';
import { hearOtherTabs, tellOtherTabs } from './other-tabs';
import { createPictureLinker, type LinkPictures } from './pictures';
import { clearSave, loadSave, savedStamp, storageWorks, writeSave, type SavedDemo } from './save';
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
/**
 * The save that is on its way to storage, until storage has said what became of it. It first asks the store for
 * the stamp and writes only once that is answered, so until then nothing of it is in storage's hands, and a page
 * that goes away in between takes it along (see saveIfWaiting).
 */
let onItsWay: { news: boolean; overtaken: boolean } | undefined;

/*
 * Several tabs can show this same demo. Each runs it on its own copy of the
 * database, but they share one save, and the rules below keep an older copy
 * from ever being written over a newer one:
 *
 * - A save that holds something the app asked for (a request that changes
 *   things, such as joining or logging in) gets a new stamp. A tab whose copy
 *   is from before that stamp does not save any more (see save.ts); it reloads
 *   and carries on from the newer save.
 * - Once the visitor has done something in this tab, such a save is also
 *   announced, so the other tabs reload at once rather than when they next
 *   try to save. A tab nobody has touched since it loaded announces nothing:
 *   it may have just reloaded for this very reason, and two tabs must never
 *   keep each other reloading.
 * - The first save of a demo that began in this tab (nothing was saved yet, or
 *   the visitor started the demo over) is announced whoever touched what. It
 *   takes the place of whatever the other tabs are showing, and a tab that
 *   reloads onto it begins no demo of its own, so this cannot go round.
 * - What a tab changes by itself (sample activities topped up at the start,
 *   housekeeping) is saved without a new stamp. Every tab makes those changes
 *   anyway, so nothing is lost when a save from another tab replaces them.
 *
 * Who is logged in (the cookies) and whether the visitor has been greeted are
 * stored in the save with the database, not beside it. So a tab that reloads
 * onto another tab's save takes all three from it, and what a tab did on a
 * copy that was not kept, logging in and out included, goes with that copy.
 */
let unsavedNews = false;
let changesBeingMade = 0;
let touched = false;
/** Set while this tab runs a demo it began itself that the other tabs have not been told about. */
let ownDemoUntold = false;
let started = false;
let heardWhileStarting: string | undefined;

for (const kind of ['pointerdown', 'keydown', 'click']) {
  addEventListener(kind, (event) => event.isTrusted && (touched = true), { capture: true, passive: true });
}

/** Another tab's save is newer than this tab's copy: carry on from that save. */
function follow(): void {
  if (savingStopped) return;
  savingStopped = true;
  clearTimeout(saveTimer);
  location.reload();
}

/** A tab with no storage has nothing to follow: a reload would only cost it the demo it holds in memory. */
const isBehind = (stamp: string): boolean => storageWorks() && stamp !== savedStamp();

hearOtherTabs((stamp) => {
  if (!started) heardWhileStarting = stamp;
  else if (isBehind(stamp)) follow();
});

function saveNow(pageClosing = false): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (savingStopped) return;
  // One save at a time. A second one that set out while the first was still waiting for the store stood in line
  // behind it, and the save of a closing page behind both: it can call off the one it knows of (see below), not
  // two, so it waited for the older one until the page was gone and both changes were lost. What has changed
  // meanwhile waits here for its turn, where the save of a closing page finds it.
  if (onItsWay && !pageClosing) return saveSoon();
  try {
    const database = exportDatabase();
    if (!database) return;
    // A save made as the page closes goes ahead of one that is still on its way and may never arrive. It holds all
    // that one held and more, so what was news in that one is news in this one, and that one has nothing left to say.
    const overtaken = pageClosing ? onItsWay : undefined;
    if (overtaken) {
      overtaken.overtaken = true;
      onItsWay = undefined;
    }
    const news = unsavedNews || Boolean(overtaken?.news);
    unsavedNews = false;
    const save: SavedDemo = { database, skippedHours, cookies: allCookies(), welcomed: demoWelcomed() };
    const worthTelling = (news && touched) || ownDemoUntold;
    const stampBefore = savedStamp();
    const mine = pageClosing ? undefined : (onItsWay = { news, overtaken: false });
    const writing = writeSave(save, { restamp: news, closing: pageClosing });
    // A page that closes is usually gone before storage answers, and the other tabs would keep showing the old demo
    // (and the old login) until they next save. Its save and the new stamp are handed to storage before writeSave
    // first pauses, so it can tell them now. They read the save only after this write, which is ahead of them in line.
    const handedOver = pageClosing ? savedStamp() : undefined;
    const toldAlready = worthTelling && handedOver !== undefined && handedOver !== stampBefore;
    if (toldAlready) tellOtherTabs(handedOver);
    void writing.then((outcome) => {
      if (mine && onItsWay === mine) onItsWay = undefined;
      // The page was put aside, not closed, and the save made at that moment went ahead of this one. Whatever
      // storage says of this one now, "another save came first" included, is about that save of this same page.
      if (mine?.overtaken) return;
      if (outcome === 'behind' && !pageClosing) return follow();
      // Not stored, so still news for the save that does get through.
      if (outcome !== 'saved') unsavedNews ||= news;
      // A page that was put aside rather than closed asks the store itself in a moment, and follows then.
      if (outcome === 'behind') return saveSoon();
      const stamp = savedStamp();
      if (outcome !== 'saved' || !stamp) return;
      if (worthTelling && !toldAlready) tellOtherTabs(stamp);
      ownDemoUntold = false;
    });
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

/**
 * The page is going away, or being put aside: write down now what is not safely in storage yet. That is a change
 * still waiting for its quiet moment, and just as much a save that set out a moment ago and has not been answered.
 * On a busy machine storage takes a while to answer, and a page reloaded in that while used to come back as it was
 * before the change: whoever the visitor had just become was the earlier person again.
 */
function saveIfWaiting(): void {
  if (saveTimer !== undefined || onItsWay) saveNow(true);
}

function onWrite(): void {
  if (changesBeingMade > 0) unsavedNews = true;
  saveSoon();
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
  retryOwedRefunds(ctx).catch((err) => console.error('Refund retry failed', err));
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
    // This database is the visitor's alone, so the personas stay the way the visitor left them.
    privateDemo: true,
  };
  // As on a server start: a first visit gets the demo logins and a full map; a
  // returning one only gets what is missing by now.
  const seedMap = async (): Promise<void> => {
    await ensureDemoData(ctx, { allCities: true });
    // The four demo cities have their samples. The rest of the world gets some too, a different set for every new demo.
    ensureDemoWorld(ctx);
  };
  await seedMap();
  skippedHours = save?.skippedHours ?? 0;

  const handle = createAdapter(ctx);
  return {
    async handle(method, pathAndQuery, body) {
      // Reading can change things too (a hold that ran out is settled when its group is looked at), but only as housekeeping.
      const changing = method.toUpperCase() !== 'GET';
      if (changing) changesBeingMade++;
      try {
        return await handle(method, pathAndQuery, body);
      } finally {
        if (changing) changesBeingMade--;
      }
    },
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
      unsavedNews = true;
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
      // The login and the greeting are part of the demo that was saved.
      restoreCookies(save.cookies ?? earlierCookies());
      setDemoWelcomed(save.welcomed ?? earlierWelcome());
    } catch (err) {
      // Whatever is wrong with it, a save that stops the demo from starting must not do so on every visit.
      console.warn('The saved demo could not be opened, so it starts afresh.', err);
      await clearSave();
    }
  }
  if (!backend) {
    // A new database knows none of the sessions an earlier one handed out, and nobody has been greeted on it
    // yet: the page starts with no cookies and the greeting still to give. Where storage did not answer it may
    // hold a good save all the same, and nothing of this visit is written there (see save.ts).
    if (save !== 'unreachable') {
      forgetEarlierStorage();
      // What was half typed into a form belonged to people and activities of the old database.
      dropAllDrafts();
    }
    backend = await startOn(null);
    ownDemoUntold = true;
  }

  started = true;
  if (heardWhileStarting !== undefined && isBehind(heardWhileStarting)) follow();
  onDatabaseWrite(onWrite);
  // Logging in or out always comes with a change to the database. Should it ever not, the save still has to hear of it.
  onCookieChange(() => {
    unsavedNews = true;
    saveSoon();
  });
  saveSoon();
  // Leaving the page is the last chance to write down a change that is still waiting.
  addEventListener('pagehide', saveIfWaiting);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveIfWaiting());
  setInterval(backend.tidyUp, TIDY_EVERY_MS);
  return backend;
}
