import { C, W, n, rng } from './kit';

// Small drawing helpers shared by the venue scenes: every shape is one short
// SVG element, so a scene reads as a list of the things in it.

export const op = (value: number): string => ` opacity="${value}"`;

/** Path data with every number rounded, so the SVG text stays short. */
export const d = (parts: TemplateStringsArray, ...values: number[]): string =>
  String.raw({ raw: parts }, ...values.map(n));

export const pick = <T>(list: readonly T[], i: number): T => list[i % list.length] as T;

export function rect(x: number, y: number, w: number, h: number, fill: string, r = 0, extra = ''): string {
  const corner = r ? ` rx="${n(r)}"` : '';
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${corner} fill="${fill}"${extra}/>`;
}

export function dot(cx: number, cy: number, r: number, fill: string, extra = ''): string {
  return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${fill}"${extra}/>`;
}

export function oval(cx: number, cy: number, rx: number, ry: number, fill: string, extra = ''): string {
  return `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}"${extra}/>`;
}

export function shape(path: string, fill: string, extra = ''): string {
  return `<path d="${path}" fill="${fill}"${extra}/>`;
}

/** An open line with round ends: strings, stands, cables — and limbs, which are just thick lines. */
export function line(path: string, colour: string, width: number, extra = ''): string {
  return `<path d="${path}" fill="none" stroke="${colour}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
}

export function turn(deg: number, cx: number, cy: number, body: string): string {
  return `<g transform="rotate(${deg} ${n(cx)} ${n(cy)})">${body}</g>`;
}

/** Path data for a plain box, so many boxes (windows, towers) can share one path. */
export const box = (x: number, y: number, w: number, h: number): string => d`M${x} ${y}h${w}v${h}h${-w}z`;

/** Path data for a full circle, for the same reason. */
export const ring = (x: number, y: number, r: number): string =>
  d`M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** A scattering of stars over the top of a night sky. */
export function stars(count: number, depth: number, seed: number): string {
  const r = rng(seed);
  let path = '';
  for (let i = 0; i < count; i++) path += ring(r() * W, r() * depth, 2 + r() * 2.5);
  return shape(path, C.cream, op(0.75));
}

/** A faceless standing figure with its feet at (x, y): a round head on a rounded body. */
export function person(x: number, y: number, h: number, body: string, head: string): string {
  const w = h * 0.17;
  return (
    shape(d`M${x - w} ${y}V${y - h * 0.75 + w}a${w} ${w} 0 0 1 ${2 * w} 0V${y}Z`, body) +
    dot(x, y - h * 0.88, h * 0.12, head)
  );
}

/** An arm thrown up in the air for a person(); side is -1 for their left, 1 for their right. */
export function armUp(x: number, y: number, h: number, side: number, sleeve: string): string {
  return line(d`M${x + side * h * 0.12} ${y - h * 0.66}L${x + side * h * 0.3} ${y - h * 0.98}`, sleeve, h * 0.09);
}

/** A bent arm holding a cup, for a person(). */
export function drink(x: number, y: number, h: number, side: number, sleeve: string): string {
  const hx = x + side * h * 0.29;
  const hy = y - h * 0.6;
  return (
    line(d`M${x + side * h * 0.12} ${y - h * 0.5}L${hx} ${hy}`, sleeve, h * 0.085) +
    rect(hx - h * 0.04, hy - h * 0.14, h * 0.08, h * 0.12, C.spot, 3)
  );
}
