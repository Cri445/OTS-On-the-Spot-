import { STORAGE_SCOPE } from './storage-scope';

/*
 * Keeps the demo between visits: the whole database goes into IndexedDB.
 *
 * Everything here is best effort. Private windows and sandboxed frames refuse
 * storage, sometimes by throwing and sometimes by never answering, and the
 * demo has to work regardless — it then simply starts afresh on every visit.
 */

export interface SavedDemo {
  /** The database as the bytes of an SQLite file. */
  database: Uint8Array;
  /** How far the demo's time has been skipped ahead, in hours. */
  skippedHours: number;
  /**
   * The page's cookies (see cookies.ts). They name sessions only this database
   * knows, so they are stored with it. A save from before they were kept here
   * has none (see earlier-storage.ts).
   */
  cookies?: Record<string, string>;
  /** Whether the visitor has been greeted on this demo (see src/lib/demo-welcome.ts). Missing in an older save, like the cookies. */
  welcomed?: boolean;
}

interface StoredSave extends SavedDemo {
  format: number;
  build: string;
}

/** Bump when the shape of what is stored changes. */
const SAVE_FORMAT = 1;

/*
 * A fingerprint of the server code and sample data this page was built from
 * (worked out in vite.demo.config.ts). A save made by a build with a different
 * one may not match the current tables or samples, so it is thrown away.
 */
export const BUILD: string = import.meta.env.VITE_DEMO_DATA_VERSION ?? 'dev';

const DATABASE = `ots-demo:${STORAGE_SCOPE}`;
const STORE = 'saves';
const KEY = 'latest';
/*
 * Next to the save sits a stamp: a short text that changes whenever a tab
 * saves something new (backend.ts says what counts as new). Several tabs can
 * show the same demo, each on its own copy of the database, and the stamp is
 * how a tab notices that the save is no longer the one it started from. It is
 * kept apart from the save so that looking at it does not mean reading
 * megabytes.
 */
const STAMP_KEY = 'stamp';
/*
 * The stamp is also noted in localStorage. Unlike the store, that can be read
 * on the spot, which is all a page has time for as it closes (see writeSave).
 */
const STAMP_NOTE = `ots:demo-stamp:${STORAGE_SCOPE}`;
const PATIENCE_MS = 2000;

let connecting: Promise<IDBDatabase> | undefined;
let connection: IDBDatabase | undefined;
/** The stamp of the save this page's database continues from: the one it loaded, or the last one it wrote. */
let stamp: string | undefined;
/*
 * Set when storage failed to hand over the save as the page started. From then
 * on this page writes nothing: storage may only have been slow, and its answer
 * can still arrive, but by then the demo runs on a new database that must not
 * take the place of the saved one.
 */
let givenUp = false;

function connect(): Promise<IDBDatabase> {
  connecting ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve((connection = request.result));
    request.onerror = () => reject(request.error);
  });
  return connecting;
}

/**
 * Run some steps against the store as one piece of work that happens entirely
 * or not at all, and wait until it is safely done. `steps` hands back a
 * function that is asked for the outcome at the end.
 */
function inStore<T>(db: IDBDatabase, mode: IDBTransactionMode, steps: (store: IDBObjectStore, done: () => void) => () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    // `done` says that no more steps will follow. Without it a write made as the page closes would be dropped.
    const outcome = steps(tx.objectStore(STORE), () => tx.commit?.());
    tx.oncomplete = () => resolve(outcome());
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Storage gave up'));
  });
}

/** Give storage a moment to answer, then carry on without it. */
function patiently<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Storage did not answer')), PATIENCE_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function isCurrentSave(value: unknown): value is StoredSave {
  const save = value as Partial<StoredSave> | null | undefined;
  return (
    !!save &&
    save.format === SAVE_FORMAT &&
    save.build === BUILD &&
    save.database instanceof Uint8Array &&
    // Nothing at all opens as a new, empty database, which would pass for the saved demo with everyone gone from it.
    save.database.length > 0 &&
    typeof save.skippedHours === 'number'
  );
}

const isCookies = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && Object.values(value).every((cookie) => typeof cookie === 'string');

function noteStamp(value: string | undefined): void {
  try {
    if (value === undefined) localStorage.removeItem(STAMP_NOTE);
    else localStorage.setItem(STAMP_NOTE, value);
  } catch {
    /* no such storage here: a closing page then saves without looking */
  }
}

/** Whether the note names the stamp this page continues from. Where there is no telling, it counts as yes. */
function noteAgrees(): boolean {
  try {
    return (localStorage.getItem(STAMP_NOTE) ?? undefined) === stamp;
  } catch {
    return true;
  }
}

/**
 * The demo as it was left on the last visit. 'none' means there is nothing to
 * continue from; 'unreachable' means storage did not say, so whatever it holds
 * has to be left as it is.
 */
export async function loadSave(): Promise<SavedDemo | 'none' | 'unreachable'> {
  try {
    const found = await patiently(
      connect().then((db) =>
        inStore(db, 'readonly', (store) => {
          const save: IDBRequest<unknown> = store.get(KEY);
          const mark: IDBRequest<unknown> = store.get(STAMP_KEY);
          return () => ({ stored: save.result, mark: mark.result });
        }),
      ),
    );
    stamp = typeof found.mark === 'string' ? found.mark : undefined;
    // The note can fall out of step, when a page is closed halfway through a save for one. The store is what counts.
    if (!noteAgrees()) noteStamp(stamp);
    if (isCurrentSave(found.stored)) {
      const { database, skippedHours, cookies, welcomed } = found.stored;
      return { database, skippedHours, cookies: isCookies(cookies) ? cookies : undefined, welcomed: typeof welcomed === 'boolean' ? welcomed : undefined };
    }
    // Left behind by an older build, or damaged: clear it out rather than keep megabytes nobody will read.
    if (found.stored !== undefined) await clearSave();
    return 'none';
  } catch {
    // No storage here, or none that answered in time.
    givenUp = true;
    return 'unreachable';
  }
}

/** Whether this page has storage it can save to. */
export const storageWorks = (): boolean => Boolean(connection) && !givenUp;

/** The stamp of the save this page's database continues from, if there is one yet. */
export const savedStamp = (): string | undefined => stamp;

const newStamp = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * What became of a save. 'behind': not stored, because another tab has saved
 * since this page last read or wrote the save, and this page's copy is the
 * older one. 'unsaved': not stored, because storage is not there for this page.
 */
export type SaveOutcome = 'saved' | 'behind' | 'unsaved';

interface SaveOptions {
  /** Give the save a new stamp, which tells other tabs it holds something new. Without it the stamp stays as it is. */
  restamp: boolean;
  /**
   * For a save made as the page closes. Looking in the store whether another
   * tab has saved in between takes a moment the page no longer has, so it
   * goes by the note of the stamp instead, which it can read at once.
   */
  closing?: boolean;
}

let warned = false;

/**
 * A save that looks in the store before it writes, for as long as storage has not answered its look. Until then
 * nothing of it is written, and whatever comes after it waits in line behind it. `setAside` says that the save of a
 * closing page has taken its place.
 */
interface Look {
  work: IDBTransaction;
  setAside: boolean;
}
let looking: Look | undefined;

export async function writeSave(save: SavedDemo, { restamp, closing = false }: SaveOptions): Promise<SaveOutcome> {
  // No storage here (loadSave found that out when the page started): nothing to do, nothing to report.
  if (!connection || givenUp) return 'unsaved';
  if (closing && !noteAgrees()) return 'behind';
  const before = stamp;
  let handedOver: string | undefined;
  let look: Look | undefined;
  if (closing && looking) {
    // An earlier save is still waiting for its look. The page will be gone before storage answers it, and this save
    // would wait behind it and be lost with it (on a busy machine that is what happened to a change made a third of
    // a second before a reload). So that one is called off, and this one, which holds all of it, is first in line.
    looking.setAside = true;
    try {
      looking.work.abort();
    } catch {
      /* storage has answered meanwhile and that save is being written: this one follows it */
    }
    looking = undefined;
  }
  try {
    const stored: StoredSave = { ...save, format: SAVE_FORMAT, build: BUILD };
    const saved = await inStore(connection, 'readwrite', (store, done) => {
      let put = false;
      const putIt = (): void => {
        store.put(stored, KEY);
        // The very first save needs a stamp in any case.
        if (restamp || stamp === undefined) {
          handedOver = stamp = newStamp();
          store.put(stamp, STAMP_KEY);
        }
        if (!noteAgrees()) noteStamp(stamp);
        put = true;
        done();
      };
      if (closing) {
        // Handed to storage before this function first pauses, so a save made as the page closes still gets through.
        putIt();
      } else {
        const mine = (look = looking = { work: store.transaction, setAside: false });
        const mark: IDBRequest<unknown> = store.get(STAMP_KEY);
        mark.onsuccess = () => {
          if (looking === mine) looking = undefined;
          if (mark.result === stamp) putIt();
        };
      }
      return () => put;
    });
    return saved ? 'saved' : 'behind';
  } catch (err) {
    if (looking === look) looking = undefined;
    // Called off for the save of a closing page: nothing went wrong, and that save says what became of the demo.
    if (look?.setAside) return 'unsaved';
    // Nothing was stored, so the stamp in storage is still the one from before.
    if (handedOver !== undefined && stamp === handedOver) {
      const noted = noteAgrees();
      stamp = before;
      if (noted) noteStamp(stamp);
    }
    if (!warned) {
      warned = true;
      console.warn('The demo could not be saved in this browser. It keeps working, but will start afresh next time.', err);
    }
    return 'unsaved';
  }
}

export async function clearSave(): Promise<void> {
  try {
    await patiently(
      connect().then((db) =>
        inStore(db, 'readwrite', (store, done) => {
          store.clear();
          done();
          return () => undefined;
        }),
      ),
    );
    stamp = undefined;
    noteStamp(stamp);
  } catch {
    /* nothing was stored, or storage is unavailable */
  }
}
