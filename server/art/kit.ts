// Shared kit for the illustrated sample pictures (venue scenes and profile
// pictures) used by demo mode. Everything here is plain SVG text built from
// code: no image files, no downloads, and the same picture every time.

/** The pictures' palette — scenes should draw from these so they sit well together. (`spot` is the pictures' sunny yellow: suns, balls, lamps. The brand's own blues are `brand` and `navy`.) */
export const C = {
  ink: '#070c2e',
  inkSoft: '#232a4d',
  night: '#141a45',
  brand: '#9bd7ff',
  navy: '#0a1650',
  paper: '#f2f6fc',
  cream: '#fff3d6',
  white: '#ffffff',
  spot: '#ffd400',
  spotDeep: '#eeb800',
  calm: '#0b8f9c',
  calmLight: '#8fd6dc',
  calmWash: '#def4f5',
  lively: '#7446f2',
  livelyLight: '#b7a2ff',
  livelyWash: '#ece6ff',
  active: '#e8481f',
  activeLight: '#ff9d7e',
  activeWash: '#ffe8e0',
  grass: '#5fae5a',
  grassDeep: '#3f8a4a',
  sand: '#f1d9a0',
  wood: '#b9783f',
  woodDeep: '#8a5529',
  sky: '#bfe6f5',
  water: '#4aa8d8',
  blush: '#ff8fa3',
} as const;

export const W = 1200;
export const H = 800;

/**
 * Wrap scene content in the standard canvas: 1200 × 800, cropped to fill
 * whatever box it is shown in. Keep the subject near the centre — the same
 * picture is shown as a wide page header and as a small square thumbnail.
 */
export function frame(body: string, background: string = C.paper, defs = ''): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">` +
    (defs ? `<defs>${defs}</defs>` : '') +
    `<rect width="${W}" height="${H}" fill="${background}"/>${body}</svg>`
  );
}

/** A top-to-bottom gradient definition for skies and floors. Use at most one or two per scene. */
export function gradient(id: string, top: string, bottom: string): string {
  return `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`;
}

/** Repeatable pseudo-random numbers in [0, 1). Never use Math.random: pictures must not change between runs. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Round to one decimal so the SVG text stays small. */
export const n = (value: number): string => String(Math.round(value * 10) / 10);
