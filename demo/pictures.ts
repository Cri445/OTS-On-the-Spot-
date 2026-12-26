import { loadImage } from '../server/images';
import type { Ctx } from '../server/util';

/*
 * The API hands out picture addresses like /api/images/<id>, which the app
 * puts straight into <img src>. No server answers those here, so each one is
 * swapped for an address the browser can show by itself: an object URL made
 * from the picture's bytes in the database.
 */

const PICTURE_ADDRESS = /^\/api\/images\/([0-9a-f]{32})$/;

export type LinkPictures = <T>(data: T) => T;

export function createPictureLinker(ctx: Ctx): LinkPictures {
  // A picture never changes once stored, so one object URL per id is enough.
  const links = new Map<string, string>();

  function link(address: string): string {
    const id = PICTURE_ADDRESS.exec(address)?.[1];
    if (!id) return address;
    let url = links.get(id);
    if (!url) {
      const image = loadImage(ctx, id);
      if (!image) return address;
      url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: image.mime }));
      links.set(id, url);
    }
    return url;
  }

  function relink(value: unknown): unknown {
    if (typeof value === 'string') return value.startsWith('/api/images/') ? link(value) : value;
    if (Array.isArray(value)) return value.map(relink);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, relink(inner)]));
    return value;
  }

  /** A copy of an API answer with every picture address in it made showable. */
  return <T,>(data: T): T => relink(data) as T;
}
