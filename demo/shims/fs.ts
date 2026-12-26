// Stands in for `node:fs` in the browser. server/db.ts only creates the folder
// for a database file, and the in-browser database has no file.

export function mkdirSync(_path: string, _options?: { recursive?: boolean }): void {
  throw new Error('There is no file system in the browser.');
}
