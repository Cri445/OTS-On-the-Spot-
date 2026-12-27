import L from 'leaflet';

/*
 * The sketch map: a stand-in for real map tiles, drawn in the browser.
 *
 * It shows an invented city — blocks, streets, avenues, parks and a river — so
 * the map is never an empty rectangle when real tiles cannot load (offline, or
 * on a network that blocks the tile server). The same kind of city covers the
 * whole Earth; it has nothing to do with what is really there.
 *
 * Everything is worked out from position alone: streets sit on a grid in world
 * coordinates and every choice is a hash of its place on that grid. So a spot
 * looks the same on every visit, neighbouring tiles line up without knowing
 * about each other, and zooming in shows the same streets bigger.
 */

export const SKETCH_ATTRIBUTION = 'Sketch map — not real streets';

/** Quiet colours, so the price pins stay the loudest thing on the map. */
const COLOURS = {
  land: '#f1efe7',
  building: '#e6e2d6',
  park: '#d3e6c1',
  water: '#bcd9ea',
  street: '#ffffff',
  streetEdge: '#dcd8cc',
  avenue: '#fbe9a8',
  avenueEdge: '#e6d08a',
};

// Distances are in "units": one unit is one screen pixel at zoom 17, a little over a metre.
const UNIT_ZOOM = 17;
const BLOCK = { u: 210, v: 290 };
const AVENUE_EVERY = { column: 5, row: 4 };
const RIVER = { every: 15_000, width: 560, swing: 620, wave: 2600 };
const DIAGONAL_EVERY = 6200;
/*
 * Further out than this zoom a tile is plain land. Each step out puts four
 * times as many blocks into one tile; drawing them all keeps the page busy for
 * seconds, then minutes, and by then the streets have merged into one yellow
 * blur anyway.
 */
const DETAIL_FROM_ZOOM = 11;

/** A repeatable number in [0, 1) for a grid position; `salt` keeps separate decisions independent. */
function hash(a: number, b: number, salt: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(salt, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const mod = (n: number, by: number): number => ((n % by) + by) % by;

/** Where street column i and street row j run. Each strays a little from the regular grid, so blocks differ in size. */
const columnAt = (i: number): number => (i + (hash(i, 0, 1) - 0.5) * 0.44) * BLOCK.u;
const rowAt = (j: number): number => (j + (hash(0, j, 2) - 0.5) * 0.44) * BLOCK.v;
const isAvenueColumn = (i: number): boolean => mod(i, AVENUE_EVERY.column) === 0;
const isAvenueRow = (j: number): boolean => mod(j, AVENUE_EVERY.row) === 0;

/** The middle of river n at a given u: a gentle wave. */
const riverAt = (n: number, u: number): number => n * RIVER.every + 3100 + RIVER.swing * Math.sin(u / RIVER.wave + n * 1.7);

interface Park {
  i: number;
  j: number;
  wide: number;
  tall: number;
}

/** The park, if any, in a 3 × 3 group of blocks. Roughly one group in four has one, one or two blocks each way. */
function parkIn(groupI: number, groupJ: number): Park | null {
  if (hash(groupI, groupJ, 5) > 0.26) return null;
  const wide = hash(groupI, groupJ, 8) < 0.45 ? 2 : 1;
  const tall = hash(groupI, groupJ, 9) < 0.35 ? 2 : 1;
  return {
    i: groupI * 3 + Math.floor(hash(groupI, groupJ, 6) * (4 - wide)),
    j: groupJ * 3 + Math.floor(hash(groupI, groupJ, 7) * (4 - tall)),
    wide,
    tall,
  };
}

function inPark(i: number, j: number): boolean {
  const p = parkIn(Math.floor(i / 3), Math.floor(j / 3));
  return p !== null && i >= p.i && i < p.i + p.wide && j >= p.j && j < p.j + p.tall;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draw one tile. The context is already set up so that drawing happens in units. */
function drawTile(ctx: CanvasRenderingContext2D, u0: number, v0: number, span: number, zoom: number): void {
  ctx.fillStyle = COLOURS.land;
  ctx.fillRect(u0, v0, span, span);
  if (zoom < DETAIL_FROM_ZOOM) return;

  const pixel = span / 256; // units per screen pixel
  const u1 = u0 + span;
  const v1 = v0 + span;
  const margin = 80;
  const i0 = Math.floor(u0 / BLOCK.u) - 1;
  const i1 = Math.ceil(u1 / BLOCK.u) + 1;
  const j0 = Math.floor(v0 / BLOCK.v) - 1;
  const j1 = Math.ceil(v1 / BLOCK.v) + 1;

  // Building footprints, once you are close enough to see them.
  if (zoom >= 16) {
    ctx.fillStyle = COLOURS.building;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        if (inPark(i, j)) continue;
        const left = columnAt(i) + 20;
        const top = rowAt(j) + 20;
        const width = columnAt(i + 1) - columnAt(i) - 40;
        const height = rowAt(j + 1) - rowAt(j) - 40;
        const houses = 2 + Math.floor(hash(i, j, 11) * 3);
        for (let k = 0; k < houses; k++) {
          const depth = height * (0.55 + hash(i * 7 + k, j, 12) * 0.45);
          roundedRect(ctx, left + (width / houses) * k + 4, top + (hash(i, j * 5 + k, 13) < 0.5 ? 0 : height - depth), width / houses - 8, depth, 4);
        }
      }
    }
    ctx.fill();
  }

  // One pass per kind of street: first the darker edge, then the surface on top.
  const streets = (avenues: boolean, width: number): void => {
    const path = new Path2D();
    for (let i = i0; i <= i1; i++) {
      if (isAvenueColumn(i) !== avenues) continue;
      path.moveTo(columnAt(i), v0 - margin);
      path.lineTo(columnAt(i), v1 + margin);
    }
    for (let j = j0; j <= j1; j++) {
      if (isAvenueRow(j) !== avenues) continue;
      path.moveTo(u0 - margin, rowAt(j));
      path.lineTo(u1 + margin, rowAt(j));
    }
    if (avenues) {
      // A broad diagonal every so often, cutting across the grid.
      for (let k = Math.floor((u0 * 0.55 + v0) / DIAGONAL_EVERY) - 1; k <= Math.ceil((u1 * 0.55 + v1) / DIAGONAL_EVERY) + 1; k++) {
        const at = k * DIAGONAL_EVERY + 1700;
        path.moveTo(u0 - margin, at - (u0 - margin) * 0.55);
        path.lineTo(u1 + margin, at - (u1 + margin) * 0.55);
      }
    }
    const shown = Math.max(width, pixel * (avenues ? 2.2 : 1.1));
    ctx.strokeStyle = avenues ? COLOURS.avenueEdge : COLOURS.streetEdge;
    ctx.lineWidth = shown + pixel * 2;
    ctx.stroke(path);
    ctx.strokeStyle = avenues ? COLOURS.avenue : COLOURS.street;
    ctx.lineWidth = shown;
    ctx.stroke(path);
  };

  if (zoom >= 13) streets(false, 15);

  // Parks sit on top of the small streets between their blocks; avenues still cross them.
  ctx.fillStyle = COLOURS.park;
  ctx.beginPath();
  for (let gi = Math.floor(i0 / 3) - 1; gi <= Math.ceil(i1 / 3); gi++) {
    for (let gj = Math.floor(j0 / 3) - 1; gj <= Math.ceil(j1 / 3); gj++) {
      const p = parkIn(gi, gj);
      if (!p) continue;
      const left = columnAt(p.i) + 14;
      const top = rowAt(p.j) + 14;
      roundedRect(ctx, left, top, columnAt(p.i + p.wide) - 14 - left, rowAt(p.j + p.tall) - 14 - top, 26);
    }
  }
  ctx.fill();

  // The river: a wavy band. Avenues are drawn after it, so they read as bridges.
  ctx.fillStyle = COLOURS.water;
  for (let n = Math.floor((v0 - 2000) / RIVER.every) - 1; n <= Math.ceil((v1 + 2000) / RIVER.every); n++) {
    ctx.beginPath();
    const step = span / 24;
    for (let u = u0 - step; u <= u1 + step; u += step) ctx.lineTo(u, riverAt(n, u) - RIVER.width / 2);
    for (let u = u1 + step; u >= u0 - step; u -= step) ctx.lineTo(u, riverAt(n, u) + RIVER.width / 2);
    ctx.closePath();
    ctx.fill();
  }

  streets(true, 34);
}

class SketchLayer extends L.GridLayer {
  override createTile(coords: L.Coords): HTMLCanvasElement {
    const size = this.getTileSize().x;
    const density = Math.min(2, window.devicePixelRatio || 1);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round(size * density);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // One tile spans this many units; shift and scale so drawTile can work in units.
      const span = 256 * 2 ** (UNIT_ZOOM - coords.z);
      const scale = canvas.width / span;
      ctx.setTransform(scale, 0, 0, scale, -coords.x * span * scale, -coords.y * span * scale);
      ctx.lineCap = 'butt';
      drawTile(ctx, coords.x * span, coords.y * span, span, coords.z);
    }
    return canvas;
  }

  override onAdd(map: L.Map): this {
    // Show land, not a flash of another colour, where tiles are still to be drawn.
    map.getContainer().style.background = COLOURS.land;
    return super.onAdd(map);
  }

  override onRemove(map: L.Map): this {
    map.getContainer().style.background = '';
    return super.onRemove(map);
  }
}

/** A map layer that draws the sketch city. Use it in place of a tile layer. */
export function sketchLayer(): L.GridLayer {
  return new SketchLayer({ attribution: SKETCH_ATTRIBUTION, maxZoom: 19 });
}
