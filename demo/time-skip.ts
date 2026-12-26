import type { Db } from '../server/db';

/*
 * "Skip ahead 30 hours" without touching the clock.
 *
 * Faking the time would put the app at odds with the real world: the dates on
 * screen, the date pickers and — worst — the codes from a visitor's
 * authenticator app all follow the real clock. So instead of moving "now"
 * forward, every time stored in the database is moved the same distance into
 * the past. For the app the effect is identical: activities end, holds run
 * out, earnings become payable.
 */

// What Date.prototype.toISOString() writes, which is how the server stores every point in time.
const ISO_INSTANT = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z';

/**
 * Every column that can hold text. Times are found by what they look like, not
 * by what their column is called, so a column added to the schema later is
 * covered without anyone remembering this file.
 */
function textColumns(db: Db): { table: string; column: string }[] {
  const tables = db.all<{ name: string }>(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`);
  return tables.flatMap(({ name: table }) =>
    db
      .all<{ name: string; type: string }>('SELECT name, type FROM pragma_table_info(?)', table)
      .filter(({ type }) => !/INT|REAL|FLOA|DOUB|BLOB/i.test(type))
      .map(({ name: column }) => ({ table, column })),
  );
}

/** Make everything in the database `hours` older. */
export function ageStoredTimes(db: Db, hours: number): void {
  const shift = `-${Math.round(hours * 3600)} seconds`;
  db.tx(() => {
    for (const { table, column } of textColumns(db)) {
      db.run(
        `UPDATE "${table}" SET "${column}" = strftime('%Y-%m-%dT%H:%M:%fZ', "${column}", ?) WHERE "${column}" GLOB '${ISO_INSTANT}'`,
        shift,
      );
    }
  });
}
