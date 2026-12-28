import { geoOrthographic, geoPath } from 'd3-geo';
import { onGlobe, radiusAt, type GlobeView, type Star } from './globe-math';
import { theWorld, type GlobeName } from './globe-world';
import { OFFLINE_MAP_COLOURS } from './offline-map';

/*
 * Paints the globe onto a canvas: the Earth as a ball in the app's own blues,
 * lit softly from the upper left, with a thin glow of air around it, faint
 * lines of latitude and longitude, the borders, and the names of the largest
 * countries and of the oceans.
 *
 * Where the globe takes over from the flat map it is painted in the flat
 * map's own colours and without any light or shade: seen from that close it
 * is a map that happens to be curved. The further out, the more it becomes a
 * ball: the sea deepens, the shade and the glow come up (`depth` below).
 *
 * Around the ball lies a still field of stars (`paintStars`), on a canvas of
 * its own under this one: it is drawn once for a size of map and never again,
 * and the Earth covers whatever of it lies behind the disc.
 */

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const between = (a: Rgb, b: Rgb, share: number): string => `rgb(${a.map((from, i) => Math.round(from + (b[i] - from) * share)).join(', ')})`;
const faded = (colour: Rgb, alpha: number): string => `rgba(${colour.join(', ')}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;

/**
 * The colours of the globe from close up, which are those of the map the app draws itself, and from far out.
 * From far out the sea is the app's deeper baby blue (--spot-deep in styles.css).
 */
const WATER_NEAR = rgb(OFFLINE_MAP_COLOURS.water);
const WATER_FAR = rgb('#93d2ff');
const LAND_NEAR = rgb(OFFLINE_MAP_COLOURS.land);
const LAND_FAR = rgb('#f6faff');
const COAST = rgb('#3f8bf5');
const BORDER = rgb(OFFLINE_MAP_COLOURS.border);
const GRID = rgb('#2b6de0');
/** The light end and the dark end of the brand's fade, for the light on the ball, its shade and the air around it. */
const LIGHT: Rgb = [255, 255, 255];
/** The app's baby blue (--spot in styles.css): the glow is of one family with its buttons and chosen filters. */
const AIR = rgb('#b8e3ff');
const ROYAL = rgb('#1c47b3');
const NAVY = rgb('#0a1650');
const NIGHT = rgb('#050a28');

const NAME_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const COUNTRY_NAME = { size: 11.5, weight: 600, italic: false, colour: OFFLINE_MAP_COLOURS.countryName };
const SEA_NAME = { size: 11.5, weight: 500, italic: true, colour: OFFLINE_MAP_COLOURS.waterName };
/** A name is written where it faces the viewer at least this squarely; towards the edge of the disc it would run into the curve. */
const NAMES_FACE = 0.42;

const projection = geoOrthographic().clipAngle(90).precision(0.6);

const widths = new Map<string, number>();

export interface GlobePicture {
  ctx: CanvasRenderingContext2D;
  /** The size of the canvas in CSS pixels, and how many of its own pixels make one of those. */
  width: number;
  height: number;
  ratio: number;
  view: GlobeView;
  /** How much of a ball the globe is: 0 where it takes over from the flat map, 1 with the whole Earth in view. */
  depth: number;
  /** Where marks stand, as x, y and radius in CSS pixels: no name is written under one. */
  marks: ReadonlyArray<readonly [number, number, number]>;
}

export function paintGlobe({ ctx, width, height, ratio, view, depth, marks }: GlobePicture): void {
  const world = theWorld();
  const radius = radiusAt(view.zoom);
  const [cx, cy] = [width / 2, height / 2];
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  projection
    .scale(radius)
    .translate([cx, cy])
    .rotate([-view.lng, -view.lat, 0])
    // Nothing is worked out for what lies beyond the canvas: from close up that is most of the Earth.
    .clipExtent([[-2, -2], [width + 2, height + 2]]);
  const path = geoPath(projection, ctx);
  const disc = () => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
  };

  // The air: a thin glow around the ball, brightest where it touches it.
  if (depth > 0.02) {
    const glow = Math.max(10, radius * 0.085);
    const air = ctx.createRadialGradient(cx, cy, radius * 0.985, cx, cy, radius + glow);
    air.addColorStop(0, faded(AIR, 0.6 * depth));
    air.addColorStop(0.3, faded(AIR, 0.22 * depth));
    air.addColorStop(1, faded(AIR, 0));
    ctx.fillStyle = air;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + glow, 0, 2 * Math.PI);
    ctx.fill();
  }

  // The sea.
  ctx.fillStyle = between(WATER_NEAR, WATER_FAR, depth);
  disc();
  ctx.fill();

  // Lines of latitude and longitude, on the water only: the land is drawn over them.
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = faded(GRID, 0.13 + 0.09 * depth);
  ctx.beginPath();
  path(world.grid);
  ctx.stroke();

  // The land, with a fine line along its coast.
  ctx.fillStyle = between(LAND_NEAR, LAND_FAR, depth);
  ctx.strokeStyle = faded(COAST, 0.38 + 0.2 * depth);
  ctx.lineWidth = 0.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  path(world.land);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = faded(BORDER, 0.9);
  ctx.lineWidth = radius > 500 ? 0.9 : 0.6;
  ctx.beginPath();
  path(world.borders);
  ctx.stroke();

  // The names are written on the ground, so the shade falls on them as it does on the land around them.
  // The countries first: where one of their names is written, the sea goes without.
  const written: Box[] = [];
  writeNames(ctx, world.countryNames, COUNTRY_NAME, view, radius, cx, cy, width, height, marks, written);
  writeNames(ctx, world.seaNames, SEA_NAME, view, radius, cx, cy, width, height, marks, written);

  if (depth > 0.02) {
    // Light from the upper left, and shade falling away from it towards the lower right.
    const [lx, ly] = [cx - radius * 0.42, cy - radius * 0.46];
    const lit = ctx.createRadialGradient(lx, ly, 0, lx, ly, radius * 1.85);
    lit.addColorStop(0, faded(LIGHT, 0.3 * depth));
    lit.addColorStop(0.32, faded(LIGHT, 0));
    lit.addColorStop(0.55, faded(ROYAL, 0.2 * depth));
    lit.addColorStop(0.8, faded(NAVY, 0.58 * depth));
    lit.addColorStop(1, faded(NIGHT, 0.82 * depth));
    ctx.fillStyle = lit;
    disc();
    ctx.fill();
    // A ball darkens towards its edge all the way round. This comes up sooner than the light and the shade:
    // it is what bends the horizon the moment it comes into sight.
    const ball = Math.min(1, depth * 2.2);
    const round = ctx.createRadialGradient(cx, cy, radius * 0.6, cx, cy, radius);
    round.addColorStop(0, faded(ROYAL, 0));
    round.addColorStop(0.78, faded(ROYAL, 0.15 * ball));
    round.addColorStop(1, faded(NAVY, 0.44 * ball));
    ctx.fillStyle = round;
    disc();
    ctx.fill();
  }

  if (depth > 0.02) {
    // The rim of the ball catches the light.
    ctx.strokeStyle = faded(AIR, 0.75 * depth);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 0.5, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

type NameStyle = typeof COUNTRY_NAME;
/** The room a name takes up on the canvas: left, top, right, bottom. */
type Box = [number, number, number, number];

/** Write the names that have room: each needs its country or sea to be wider than itself, and a place nothing else is written or marked on. */
function writeNames(
  ctx: CanvasRenderingContext2D,
  names: ReadonlyArray<GlobeName>,
  style: NameStyle,
  view: GlobeView,
  radius: number,
  cx: number,
  cy: number,
  width: number,
  height: number,
  marks: GlobePicture['marks'],
  written: Box[],
): void {
  const font = `${style.italic ? 'italic ' : ''}${style.weight} ${style.size}px ${NAME_FONT}`;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  for (const name of names) {
    const key = `${font}|${name.text}`;
    let wide = widths.get(key);
    if (wide === undefined) widths.set(key, (wide = ctx.measureText(name.text).width));
    // A name is written only on a country or a sea that is wider than the name.
    if (name.room * radius < wide * 1.15) continue;
    const seen = onGlobe(view, name);
    if (seen.facing < NAMES_FACE) continue;
    const [x, y] = [cx + seen.x * radius, cy + seen.y * radius];
    const box: Box = [x - wide / 2 - 4, y - style.size / 2 - 3, x + wide / 2 + 4, y + style.size / 2 + 3];
    if (box[2] < 0 || box[0] > width || box[3] < 0 || box[1] > height) continue;
    if (written.some((other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1])) continue;
    if (marks.some(([mx, my, reach]) => mx > box[0] - reach && mx < box[2] + reach && my > box[1] - reach && my < box[3] + reach)) continue;
    written.push(box);
    // Towards the edge of the disc a name fades out rather than vanishing in one go.
    ctx.globalAlpha = Math.min(1, (seen.facing - NAMES_FACE) / 0.2);
    ctx.strokeStyle = OFFLINE_MAP_COLOURS.nameOutline;
    ctx.strokeText(name.text, x, y);
    ctx.fillStyle = style.colour;
    ctx.fillText(name.text, x, y);
  }
  ctx.globalAlpha = 1;
}

// ---- The stars around the Earth ----

/** The colours of the stars: the page's own light text, the app's baby blue and the middle of the logo's fade. */
const STAR_COLOURS = [rgb('#f0f7ff'), rgb('#f0f7ff'), rgb('#b8e3ff'), rgb('#9bd7ff')];

/** Paint the field of stars (`starsFor` in globe-math.ts) onto its canvas. This is done once for a size of map: nothing about the stars ever moves. */
export function paintStars(ctx: CanvasRenderingContext2D, width: number, height: number, ratio: number, stars: ReadonlyArray<Star>): void {
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const [cx, cy] = [width / 2, height / 2];
  for (const star of stars) {
    const [x, y] = [cx + star.x, cy + star.y];
    const colour = STAR_COLOURS[Math.min(STAR_COLOURS.length - 1, Math.floor(star.tint * STAR_COLOURS.length))];
    if (star.halo) {
      const reach = star.radius * star.halo;
      const halo = ctx.createRadialGradient(x, y, star.radius * 0.6, x, y, reach);
      halo.addColorStop(0, faded(colour, star.light * 0.3));
      halo.addColorStop(1, faded(colour, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, reach, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.fillStyle = faded(colour, star.light);
    ctx.beginPath();
    ctx.arc(x, y, star.radius, 0, 2 * Math.PI);
    ctx.fill();
  }
}
