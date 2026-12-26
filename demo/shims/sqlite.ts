import initSqlJs from 'sql.js/dist/sql-asm-memory-growth.js';
import type { Database, SqlJsStatic, SqlValue, Statement } from 'sql.js';

/*
 * Stands in for Node's built-in `node:sqlite` when the server code runs in a
 * browser. It offers the small part of that module server/db.ts uses, on top
 * of sql.js — SQLite itself, compiled to JavaScript.
 *
 * The pure-JavaScript build is used on purpose: the WebAssembly builds either
 * download a .wasm file or compile one at run time, and both are refused in
 * locked-down frames. Plain JavaScript runs anywhere the page does. Of the two
 * pure-JavaScript builds this is the one whose memory can grow — the other
 * stops for good the moment a few large photos no longer fit.
 */

let sqlite: SqlJsStatic | undefined;
let opened: DatabaseSync | undefined;
let pendingRestore: Uint8Array | undefined;
let writeListener: (() => void) | undefined;

/** Start SQLite. Has to finish before the first database is opened. */
export async function loadSqlite(): Promise<void> {
  if (sqlite) return;
  // sql.js prints a notice that this build is on its way out in favour of the
  // WebAssembly ones. We need this one (see above), so keep the console clean.
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (!String(args[0]).startsWith('sql.js: the asm.js build is deprecated')) warn.apply(console, args);
  };
  let starting: Promise<SqlJsStatic>;
  try {
    // Native SQLite functions only, as in Node — not sql.js's older extras.
    starting = initSqlJs({ useOldExtensionFunctions: false });
  } finally {
    console.warn = warn;
  }
  sqlite = await starting;
}

/** Make the next database that is opened start from these bytes (a file made by `exportDatabase`). */
export function restoreOnNextOpen(bytes: Uint8Array): void {
  pendingRestore = bytes;
}

/** The open database as the bytes of an SQLite file, or null when none is open. */
export function exportDatabase(): Uint8Array | null {
  return opened ? opened.export() : null;
}

/** Call `listener` whenever a statement has changed something in the database. */
export function onDatabaseWrite(listener: () => void): void {
  writeListener = listener;
}

type Param = SqlValue | bigint | boolean;
type Row = Record<string, SqlValue>;

const TRANSACTION_CONTROL = /^\s*(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/i;
const ADDS_NO_ROWS = /^\s*(SELECT|UPDATE|DELETE|PRAGMA)\b/i;

export class DatabaseSync {
  private readonly db: Database;
  /*
   * Compiled statements, by their SQL. Compiling is most of the cost of a
   * small query here, and the server runs the same few dozen over and over.
   * The cache is emptied before every export (see there) and fills up again
   * on demand.
   */
  private readonly compiled = new Map<string, Statement>();
  private lastRowid = 0;

  constructor(_path: string) {
    if (!sqlite) throw new Error('SQLite has not been started yet: await loadSqlite() first.');
    // Everything lives in memory whatever the path says — a page has no disk to open files on.
    const start = pendingRestore;
    pendingRestore = undefined;
    this.db = new sqlite.Database(start);
    opened = this;
  }

  exec(sql: string): void {
    this.db.run(sql);
    if (TRANSACTION_CONTROL.test(sql)) return;
    this.lastRowid = this.readLastRowid();
    writeListener?.();
  }

  prepare(sql: string): StatementSync {
    return new StatementSync(this, sql);
  }

  /** The whole database as the bytes of an SQLite file. */
  export(): Uint8Array {
    // Older sql.js releases export by closing the database and opening it
    // again, which destroys every compiled statement and resets per-connection
    // settings. Newer ones leave both alone. This works with either: nothing
    // compiled is kept across the export, and the one setting that matters —
    // foreign-key checking — is put back.
    this.forgetCompiled();
    const foreignKeys = this.db.exec('PRAGMA foreign_keys')[0]?.values[0]?.[0] === 1;
    const bytes = this.db.export();
    if (foreignKeys) this.db.run('PRAGMA foreign_keys = ON');
    return bytes;
  }

  close(): void {
    this.forgetCompiled();
    this.db.close();
    if (opened === this) opened = undefined;
  }

  /** Run a statement and collect up to `limit` of its rows. For StatementSync only. */
  query(sql: string, params: Param[], limit: number): Row[] {
    const stmt = this.compile(sql);
    const rows: Row[] = [];
    try {
      stmt.bind(params as SqlValue[]);
      while (rows.length < limit && stmt.step()) rows.push(stmt.getAsObject() as Row);
    } finally {
      // Back to its unused state, so it holds no lock and no bound values until next time.
      stmt.reset();
    }
    return rows;
  }

  /** Run a statement to the end for what it changes. For StatementSync only. */
  change(sql: string, params: Param[]): { changes: number; lastInsertRowid: number } {
    const stmt = this.compile(sql);
    try {
      stmt.bind(params as SqlValue[]);
      while (stmt.step()) {
        /* run to the end, as Node does, even if the statement returns rows */
      }
    } finally {
      stmt.reset();
    }
    const changes = this.db.getRowsModified();
    if (changes > 0) writeListener?.();
    // The last row id only moves when rows are added, so there is no need to ask after these.
    if (!ADDS_NO_ROWS.test(sql)) this.lastRowid = this.readLastRowid();
    return { changes, lastInsertRowid: this.lastRowid };
  }

  private compile(sql: string): Statement {
    let stmt = this.compiled.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.compiled.set(sql, stmt);
    }
    return stmt;
  }

  private forgetCompiled(): void {
    for (const stmt of this.compiled.values()) stmt.free();
    this.compiled.clear();
  }

  private readLastRowid(): number {
    return Number(this.query('SELECT last_insert_rowid() AS id', [], 1)[0].id);
  }
}

/**
 * One SQL statement, as handed out by prepare(). server/db.ts keeps these
 * objects for good, so they hold only the SQL text: the compiled statement is
 * looked up in the database's cache on every call, and so survives an export.
 */
export class StatementSync {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
  ) {}

  get(...params: Param[]): Row | undefined {
    return this.db.query(this.sql, params, 1)[0];
  }

  all(...params: Param[]): Row[] {
    return this.db.query(this.sql, params, Infinity);
  }

  run(...params: Param[]): { changes: number; lastInsertRowid: number } {
    return this.db.change(this.sql, params);
  }
}
