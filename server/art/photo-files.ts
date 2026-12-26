import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PhotoSource } from '../util';

/*
 * The photographs that go with the sample content, read from disk.
 *
 * They sit next to this file while developing (server/art/photos) and next to
 * the bundled server once built (dist-server/photos — `npm run build` copies
 * them). A scene without a photograph simply keeps its drawing.
 */
const FOLDER = join(import.meta.dirname, 'photos');

export const photosFromDisk: PhotoSource = (name) => {
  // Names come from the list of scenes, never from a request — but a file name is all this takes.
  if (!/^[a-z0-9-]+$/.test(name)) return undefined;
  try {
    return readFileSync(join(FOLDER, `${name}.webp`));
  } catch {
    return undefined;
  }
};
