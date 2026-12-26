// Stands in for `node:path` in the browser: just what server/db.ts imports.

/** The folder part of a path: dirname('data/ots.db') is 'data'. */
export function dirname(path: string): string {
  const cut = path.replace(/\/+$/, '').lastIndexOf('/');
  if (cut < 0) return '.';
  return cut === 0 ? '/' : path.slice(0, cut);
}
