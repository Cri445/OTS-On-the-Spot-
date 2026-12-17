import { C, rng } from './kit';

// Placeholder — replaced with the illustrated profile pictures.
export function avatarSvg(seed: number): string {
  const colours = [C.calm, C.lively, C.active, C.grass, C.water, C.blush];
  const fill = colours[Math.floor(rng(seed)() * colours.length)];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="${fill}"/><circle cx="100" cy="84" r="38" fill="${C.cream}"/><path d="M30 200a70 62 0 0 1 140 0Z" fill="${C.cream}"/></svg>`;
}
