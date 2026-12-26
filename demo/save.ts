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
const BUILD: string = import.meta.env.VITE_DEMO_DATA_VERSION ?? 'dev';

const DATABASE = `ots-demo:${STORAGE_SCOPE}`;
const STORE = 'saves';
const KEY = 'latest';
const PATIENCE_MS = 2000;

let connecting: Promise<IDBDatabase> | undefined;
let connection: IDBDatabase | undefined;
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

/** Run one step against the store and wait until it is safely written. */
function inStore<T>(db: IDBDatabase, mode: IDBTransactionMode, step: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = step(tx.objectStore(STORE));
    // Don't wait for the result before committing: a write made as the page closes would be dropped otherwise.
    if (mode === 'readwrite') tx.commit?.();
    tx.oncomplete = () => resolve(request.result);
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
    typeof save.skippedHours === 'number'
  );
}

/**
 * The demo as it was left on the last visit. 'none' means there is nothing to
 * continue from; 'unreachable' means storage did not say, so whatever it holds
 * has to be left as it is.
 */
export async function loadSave(): Promise<SavedDemo | 'none' | 'unreachable'> {
  try {
    const stored: unknown = await patiently(connect().then((db) => inStore(db, 'readonly', (store) => store.get(KEY))));
    if (isCurrentSave(stored)) return { database: stored.database, skippedHours: stored.skippedHours };
    // Left behind by an older build: clear it out rather than keep megabytes nobody will read.
    if (stored !== undefined) await clearSave();
    return 'none';
  } catch {
    // No storage here, or none that answered in time.
    givenUp = true;
    return 'unreachable';
  }
}

let warned = false;

export async function writeSave(save: SavedDemo): Promise<void> {
  // No storage here (loadSave found that out when the page started): nothing to do, nothing to report.
  if (!connection || givenUp) return;
  try {
    const stored: StoredSave = { ...save, format: SAVE_FORMAT, build: BUILD };
    // Handed to storage before this function first pauses, so a save made as the page closes still gets through.
    await inStore(connection, 'readwrite', (store) => store.put(stored, KEY));
  } catch (err) {
    if (warned) return;
    warned = true;
    console.warn('The demo could not be saved in this browser. It keeps working, but will start afresh next time.', err);
  }
}

export async function clearSave(): Promise<void> {
  try {
    await patiently(connect().then((db) => inStore(db, 'readwrite', (store) => store.delete(KEY))));
  } catch {
    /* nothing was stored, or storage is unavailable */
  }
}
