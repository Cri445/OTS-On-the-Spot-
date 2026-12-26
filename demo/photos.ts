import type { PhotoSource } from '../server/util';

/*
 * The photographs for the sample content. A server reads them from disk; here
 * they are built into the page itself, so the demo stays a plain set of files
 * (or a single one) with nothing to fetch.
 */
const built = import.meta.glob<string>('../server/art/photos/*.webp', { eager: true, query: '?inline', import: 'default' });

const byName = new Map(Object.entries(built).map(([path, dataUrl]) => [path.slice(path.lastIndexOf('/') + 1, -'.webp'.length), dataUrl]));

export const bundledPhoto: PhotoSource = (name) => {
  const dataUrl = byName.get(name);
  if (!dataUrl) return undefined;
  const text = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
};
