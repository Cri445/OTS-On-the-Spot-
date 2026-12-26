import { C, rng } from './kit';

// Illustrated profile pictures for the sample members of demo mode: a friendly
// flat portrait built from a seed, so the same member always gets the same
// face. They are only ever shown as circles, from 112 px down to 30 px.

const SKIN = ['#f6d7bd', '#eec39a', '#d9a273', '#b97a4e', '#8d5a36', '#5f3b24'];
const HAIR = { black: '#1d1a1a', brown: '#4a2f1d', chestnut: '#7a4a26', ginger: '#b4411f', blond: '#d8a657', grey: '#9a9aa2', white: '#ece7da' };
const NATURAL = [HAIR.black, HAIR.black, HAIR.brown, HAIR.brown, HAIR.chestnut, HAIR.ginger, HAIR.blond, HAIR.grey, HAIR.white];
const DYED = [C.lively, C.blush, C.calm];
const BACKDROPS = [C.calmLight, C.livelyLight, C.activeLight, C.spot, C.sky, C.blush, C.grass, C.calm, C.lively];
const TOPS = [C.ink, C.white, C.calm, C.lively, C.active, C.spot, C.grassDeep, C.night, C.cream];
const STYLES = ['short', 'long', 'curly', 'bun', 'bald', 'afro', 'bob', 'beanie', 'quiff'] as const;

/** Backdrops a hair colour would disappear against. */
const CLASHES: Record<string, string[]> = {
  [HAIR.blond]: [C.spot, C.activeLight],
  [HAIR.white]: [C.sky, C.spot, C.calmLight],
  [HAIR.grey]: [C.sky, C.calmLight, C.livelyLight],
  [HAIR.ginger]: [C.activeLight, C.blush],
  [C.lively]: [C.lively, C.livelyLight],
  [C.blush]: [C.blush, C.activeLight],
  [C.calm]: [C.calm, C.calmLight, C.grass],
};

/** Hair for one style: what sits behind the head and what sits on top of it. */
function hair(style: (typeof STYLES)[number], colour: string, accent: string): { back: string; front: string } {
  const cap = `<path d="M62 92Q58 46 100 46Q142 46 138 92Q130 68 100 68Q70 68 62 92Z" fill="${colour}"/>`;
  switch (style) {
    case 'short':
      return { back: '', front: cap };
    case 'long':
      return { back: `<rect x="54" y="52" width="92" height="118" rx="42" fill="${colour}"/>`, front: cap };
    case 'curly':
      return {
        back: `<path d="M56 96a14 14 0 1 0 0-.1zM116 96a14 14 0 1 0 0-.1z" fill="${colour}"/>`,
        front: `<path d="M52 70a19 19 0 1 0 38 0a19 19 0 1 0-38 0zM72 56a20 20 0 1 0 40 0a20 20 0 1 0-40 0zM96 56a20 20 0 1 0 40 0a20 20 0 1 0-40 0zM112 70a19 19 0 1 0 38 0a19 19 0 1 0-38 0z" fill="${colour}"/>`,
      };
    case 'bun':
      return { back: `<circle cx="100" cy="38" r="17" fill="${colour}"/>`, front: cap };
    case 'bald':
      return { back: '', front: '' };
    case 'afro':
      return { back: `<circle cx="100" cy="76" r="56" fill="${colour}"/>`, front: '' };
    case 'bob':
      return { back: `<rect x="56" y="50" width="88" height="86" rx="38" fill="${colour}"/>`, front: `<path d="M64 84Q62 50 100 50Q138 50 136 84Q118 72 100 72Q82 72 64 84Z" fill="${colour}"/>` };
    case 'beanie':
      return {
        back: '',
        front: `<path d="M60 84Q58 40 100 40Q142 40 140 84Z" fill="${accent}"/><rect x="56" y="76" width="88" height="16" rx="8" fill="${C.ink}" opacity=".25"/><circle cx="100" cy="36" r="10" fill="${accent}"/>`,
      };
    case 'quiff':
      return { back: '', front: `<path d="M62 94Q54 44 106 42Q146 44 138 90Q124 62 92 68Q72 72 62 94Z" fill="${colour}"/>` };
  }
}

export function avatarSvg(seed: number): string {
  const r = rng(seed * 7919 + 13);
  const from = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;

  const skin = from(SKIN);
  const style = from(STYLES);
  // On the darkest skin tones brown hair vanishes, so keep to black or something bright.
  const deep = SKIN.indexOf(skin) >= 4;
  const hairColour = r() < 0.12 ? from(DYED) : deep ? from([HAIR.black, HAIR.black, HAIR.black, HAIR.white]) : from(NATURAL);
  const top = from(TOPS);
  const visibleHair = style === 'bald' || style === 'beanie' ? '' : hairColour;
  const backdrops = BACKDROPS.filter((b) => b !== top && !(CLASHES[visibleHair] ?? []).includes(b));
  const backdrop = from(backdrops);
  const accent = from([C.active, C.lively, C.calm, C.spot, C.ink].filter((c) => c !== backdrop));
  const { back, front } = hair(style, hairColour, accent);

  const glasses = r() < 0.24;
  const earrings = r() < 0.2;
  const collar = r() < 0.35;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">` +
    `<rect width="200" height="200" fill="${backdrop}"/>` +
    back +
    `<path d="M28 200a72 60 0 0 1 144 0Z" fill="${top}"/>` +
    (collar ? `<path d="M78 146l22 22l22-22l-6-8h-32Z" fill="${C.ink}" opacity=".18"/>` : '') +
    `<rect x="85" y="116" width="30" height="38" rx="14" fill="${skin}"/>` +
    `<rect x="85" y="124" width="30" height="14" fill="${C.ink}" opacity=".12"/>` +
    `<circle cx="64" cy="96" r="8" fill="${skin}"/><circle cx="136" cy="96" r="8" fill="${skin}"/>` +
    (earrings ? `<circle cx="63" cy="107" r="4.5" fill="${C.spot}"/><circle cx="137" cy="107" r="4.5" fill="${C.spot}"/>` : '') +
    `<ellipse cx="100" cy="92" rx="36" ry="40" fill="${skin}"/>` +
    front +
    `<circle cx="86" cy="96" r="3.8" fill="${C.ink}"/><circle cx="114" cy="96" r="3.8" fill="${C.ink}"/>` +
    `<path d="M88 111q12 9 24 0" fill="none" stroke="${C.ink}" stroke-width="3.2" stroke-linecap="round"/>` +
    (glasses
      ? `<path d="M74 96a12 12 0 1 0 24 0a12 12 0 1 0-24 0zM102 96a12 12 0 1 0 24 0a12 12 0 1 0-24 0zM98 96h4M74 94l-9-3M126 94l9-3" fill="none" stroke="${C.ink}" stroke-width="3"/>`
      : '') +
    `</svg>`
  );
}
