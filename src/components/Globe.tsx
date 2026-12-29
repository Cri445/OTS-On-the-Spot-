import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from 'react';
import { Minus, Plus } from 'lucide-react';
import { VIBES, type VibeId } from '../../shared/catalog';
import type { ActivitySummary, DemoCity } from '../../shared/types';
import { useApp } from '../app-context';
import { plural, type LatLng } from '../lib/format';
import { paintGlobe, paintStars } from '../lib/globe-draw';
import { BEHIND, WELL_SEEN, angleBetween, depthOf, easeOut, facingMost, flatFrom, flatViewOf, flatWith, globeViewOf, joinSpots, onGlobe, placeAt, placeOnFlat, radiusAt, starsFor, stepTowards, turnedTo, viewBetween, wholeEarthZoom, wrapLng, zoomAtDepth, type FlatView, type GlobeView } from '../lib/globe-math';
import { placeName } from '../lib/globe-world';
import { cx } from './ui';
import './globe.css';

/*
 * The globe the map turns into when it is zoomed out beyond the scale of a
 * continent: the Earth as a ball floating in the galaxy behind the page, with
 * a glowing mark wherever something is on. A finger or the mouse turns it,
 * the arrow keys do too, and zooming in far enough hands back to the flat map
 * at the place the globe was looking at (ExploreMap in maps.tsx does the
 * hand-over in both directions).
 *
 * The picture is a canvas (src/lib/globe-draw.ts paints it, from the map of
 * the world in src/lib/globe-world.ts); the marks are buttons laid over it, so
 * a screen reader finds each of them as a button with its name. Nothing is
 * painted unless something has changed.
 *
 * For the keyboard the globe is three stops, not one for every mark: the globe
 * itself, where the arrow keys turn it; its marks, where the arrow keys step
 * from mark to mark by where they stand, and turn the globe on where no mark
 * lies that way; and the zoom buttons. Tab comes to the marks at the one
 * nearest the middle. Escape goes from a mark back to the globe itself.
 */

/** How the globe comes up. */
export type GlobeOpening = (
  | {
      /** It takes over from the flat map in the middle of a zoom: at the same centre and scale, and carries the movement on. */
      kind: 'handover';
      from: FlatView;
      /** The point the flat map was zooming about, in pixels from its middle. Without one, the middle. */
      about: { x: number; y: number } | null;
      /** A pinch is left where the fingers let go of it; every other zoom goes on by one step of the globe. */
      settle: 'step' | 'stay';
    }
  | {
      /** It comes up over the flat map and draws back until the whole Earth is in view, turned to a place if one is given. */
      kind: 'whole';
      from: FlatView;
      centre?: LatLng;
    }
  | {
      /** It is back as it was left. */
      kind: 'back';
      view: GlobeView;
    }
) & {
  /** What the keyboard was on in the flat map, to be on the same thing here. */
  focus?: GlobeFocus | null;
};

/** The things the keyboard can be on that the flat map and the globe both have: the map itself and the two zoom buttons. */
export type GlobeFocus = 'map' | 'in' | 'out';

/** How the globe is left for the flat map. */
export interface GlobeLeave {
  /** The view the flat map takes over at: the middle of the globe, at the scale the globe had there. */
  flat: FlatView;
  /** Where the flat map goes on to from there: down to one activity, or to the stretch that holds several. */
  then?: { activity: ActivitySummary } | { places: LatLng[] };
  focus: GlobeFocus | null;
}

export interface GlobeHandle {
  view(): GlobeView;
  /** Draw back until the whole Earth is in view, turned to a place if one is given. With `focus` the keyboard goes to the globe. */
  showWhole(centre?: LatLng, focus?: boolean): void;
}

interface GlobeProps {
  /** Everything that is on in the world. */
  activities: ActivitySummary[];
  hoverId: number | null;
  opening: GlobeOpening;
  /** The flat map has taken over again and the globe is fading away over it. */
  leaving: boolean;
  /** The element that says in words what the globe shows: the list of activities. */
  listId?: string;
  /**
   * How many times `activities` has become the answer to another question than the one before (ExploreMap counts).
   * To each such answer the globe turns, if nothing of it faces the visitor. `newsSeen` is the count the globe
   * came up at: what was answered before that is no news to it.
   */
  news?: number;
  newsSeen?: number;
  /** The parts of the map that are out of sight under something else, in pixels from its top left corner: what was found there is not in sight. */
  covered?: () => { left: number; top: number; right: number; bottom: number }[];
  onLeave: (leave: GlobeLeave) => void;
  /** The globe has come to rest at a view. */
  onRest: (view: GlobeView) => void;
  ref?: Ref<GlobeHandle>;
}

/** One press of a zoom button or key changes the zoom by this much: half of what a step of the flat map is, as the globe has few steps to give. */
const STEP = 0.5;
/** Marks whose middles would be closer together than this in the middle of the disc, in pixels, become one. */
const JOIN_PX = 42;
/** How far one press of an arrow key turns the globe, in pixels at the middle of the disc. */
const TURN_PX = 90;
/** The hand-over takes as long as the flat map takes for a zoom step of its own. */
const HANDOVER_MS = 250;
const STEP_MS = 220;
/** The pointer has to move this far before a press becomes a drag, in pixels. */
const DRAG_FROM = { mouse: 3, touch: 8 };
/** Two taps this close together in time and place are a double tap. */
const DOUBLE_TAP = { ms: 320, px: 36 };
/** How far two fingers can take the globe beyond the whole Earth before it is brought back, in zoom steps. */
const PINCH_BEYOND = 0.35;
/** The canvas of the stars holds this many pixels at the most: they are soft points, and need not be as fine as the Earth on a large screen. */
const STAR_PIXELS = 1_600_000;

const calm = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** The price of an activity, as the cards of the list write it. */
/** The price of an activity as it is written on the globe: in the money of the country its pin is in. */
const priceOf = (a: ActivitySummary, money: (cents: number, currency: string) => string): string => (a.priceCents === 0 ? 'Free' : money(a.priceCents, a.currency));

/** One mark on the globe, with everything that is said and shown about it. */
interface GlobeMark extends LatLng {
  key: string;
  activities: ActivitySummary[];
  /** What a screen reader says for it, and the two lines of the note that comes up when it is pointed at. */
  label: string;
  title: string;
  detail: string;
  vibe: VibeId;
  featured: boolean;
  /** Of a mark that stands for several: how its ring is shared out between the vibes, and whether something featured is among them. */
  ring?: string;
  holdsFeatured?: boolean;
}

/** "Berlin", "Berlin and London", "Berlin, London and Zürich", "Germany, France and 3 more countries" */
function placesNamed(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more places`;
}

function marksOf(activities: ReadonlyArray<ActivitySummary>, zoom: number, cities: ReadonlyArray<DemoCity>, money: (cents: number, currency: string) => string): GlobeMark[] {
  // Featured activities get their marks first; after them the older an activity, the earlier. So the marks do not depend on the order of the list.
  const sorted = [...activities].sort((a, b) => Number(b.featured) - Number(a.featured) || a.id - b.id);
  const byId = new Map(sorted.map((a) => [a.id, a]));
  return joinSpots(sorted, JOIN_PX / radiusAt(zoom)).map((mark): GlobeMark => {
    const members = mark.ids.map((id) => byId.get(id)!);
    const first = members[0];
    if (members.length === 1) {
      const price = priceOf(first, money);
      return { ...mark, key: `m${first.id}`, activities: members, label: `${first.title}, ${price}`, title: first.title, detail: price, vibe: first.vibe, featured: first.featured };
    }
    // The places a mark stands for, the one with the most activities first.
    const counts = new Map<string, number>();
    for (const member of members) {
      const name = placeName(member, cities);
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const where = placesNamed([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name));
    const howMany = plural(members.length, 'activity', 'activities');
    // Its ring is shared out between the vibes of what it stands for, and its middle takes the colour of most of them.
    const perVibe = VIBES.map((vibe) => ({ id: vibe.id, n: members.filter((member) => member.vibe === vibe.id).length }));
    let turned = 0;
    const ring = perVibe
      .filter((share) => share.n > 0)
      .map((share) => `var(--${share.id}) ${((turned / members.length) * 360).toFixed(1)}deg ${(((turned += share.n) / members.length) * 360).toFixed(1)}deg`)
      .join(', ');
    return {
      ...mark,
      key: `m${first.id}`,
      activities: members,
      label: where ? `${where}: ${howMany}` : howMany,
      title: where || 'Out at sea',
      detail: howMany,
      vibe: [...perVibe].sort((a, b) => b.n - a.n)[0].id,
      featured: false,
      ring: `conic-gradient(${ring})`,
      holdsFeatured: members.some((member) => member.featured),
    };
  });
}

/** The marks are made anew when the zoom has moved by a quarter step, not with every frame of a zoom. */
const bandOf = (zoom: number): number => Math.round(zoom * 4) / 4;

interface Flight {
  from: GlobeView;
  to: GlobeView;
  /** Zoom about this point of the disc instead of its middle: the place that is seen there stays there. In pixels from the middle. */
  about: { place: LatLng; x: number; y: number } | null;
  start: number;
  duration: number;
  then?: () => void;
}

interface Told {
  /** The parts of the globe's box that are out of sight under something else, in pixels from its top left corner. */
  covered: () => { left: number; top: number; right: number; bottom: number }[];
  onBand: (band: number) => void;
  onLeave: (leave: GlobeLeave) => void;
  onRest: (view: GlobeView) => void;
  onEdge: (edge: { furthest: boolean }) => void;
}

/**
 * Everything about the globe that moves: how it is seen, the flights from one view to another, the spin a
 * drag leaves behind, and the fingers, the wheel and the keys that drive them. React is told only what it has
 * to draw differently for: a new set of marks, and the globe being left.
 */
class Engine {
  view: GlobeView = { lat: 0, lng: 0, zoom: 2 };
  /** The size of the globe's box in CSS pixels, and what follows from it: the zoom the flat map takes over at, and the one that shows the whole Earth. */
  width = 0;
  height = 0;
  floor = 4;
  whole = 2;
  private ratio = 1;
  private flight: Flight | null = null;
  /** What a drag leaves the globe with when it is let go: degrees per millisecond. */
  private spin: { lng: number; lat: number } | null = null;
  private frame = 0;
  private lastTick = 0;
  private band = NaN;
  private furthest: boolean | null = null;
  private gone = false;
  private marks: ReadonlyArray<GlobeMark> = [];
  private dots: (HTMLElement | null)[] = [];
  /** Where each mark stands in the globe's box, in pixels; nothing for one that does not show. */
  private spots: ([number, number] | null)[] = [];
  /** The mark the Tab key comes to: the one the keyboard is on or, with the keyboard elsewhere, the one nearest the middle of the disc. */
  private entry: HTMLElement | null = null;
  /** The mark a note is shown for, by its place among the marks. */
  noted = -1;
  /** The fingers on the globe, by the number the browser gives each. */
  private fingers = new Map<number, { x: number; y: number }>();
  private drag: { place: LatLng | null; startX: number; startY: number; from: GlobeView; moved: boolean; trail: { at: number; lng: number; lat: number }[] } | null = null;
  private pinch: { apart: number; zoom: number; place: LatLng | null } | null = null;
  private lastTap: { at: number; x: number; y: number } | null = null;
  /** A drag has just ended on a mark: the click that follows is not a press of that mark. */
  dragged = false;
  /** What a new question found while the visitor was turning the globe: looked at again once it is at rest. */
  private found: ReadonlyArray<LatLng> | null = null;
  private observer: ResizeObserver;
  private ctx: CanvasRenderingContext2D | null;

  constructor(
    private root: HTMLElement,
    private canvas: HTMLCanvasElement,
    private sky: HTMLCanvasElement,
    private note: HTMLElement,
    private told: Told,
    opening: GlobeOpening,
  ) {
    this.ctx = canvas.getContext('2d');
    this.measure();
    this.open(opening);
    this.observer = new ResizeObserver(() => {
      if (this.gone) return;
      const before = { whole: this.whole, floor: this.floor };
      this.measure();
      if (before.whole !== this.whole || before.floor !== this.floor) this.refit(before);
      this.dirty();
    });
    this.observer.observe(root);
    root.addEventListener('wheel', this.onWheel, { passive: false });
    root.addEventListener('pointerdown', this.onDown);
    root.addEventListener('pointermove', this.onMove);
    root.addEventListener('pointerup', this.onUp);
    root.addEventListener('pointercancel', this.onUp);
    this.dirty();
  }

  destroy(): void {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.root.removeEventListener('wheel', this.onWheel);
    this.root.removeEventListener('pointerdown', this.onDown);
    this.root.removeEventListener('pointermove', this.onMove);
    this.root.removeEventListener('pointerup', this.onUp);
    this.root.removeEventListener('pointercancel', this.onUp);
  }

  /** Stop answering: the flat map has taken over. */
  letGo(): void {
    this.gone = true;
    this.flight = this.spin = this.drag = this.pinch = this.found = null;
  }

  private measure(): void {
    const [width, height] = [this.root.clientWidth, this.root.clientHeight];
    if (!width || !height) return;
    // Twice the pixels of the screen is as sharp as anyone sees; beyond that a phone only paints more slowly.
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (width !== this.width || height !== this.height || ratio !== this.ratio) {
      [this.width, this.height, this.ratio] = [width, height, ratio];
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.paintSky();
    }
    this.floor = flatFrom(width, height);
    this.whole = wholeEarthZoom(width, height);
    this.root.dataset.flatFrom = String(this.floor);
  }

  /**
   * The map has a new size: a window was resized, or a phone turned. The globe stays turned as it is and as far in
   * as it was between the whole Earth and the flat map's scale, so a whole Earth fits its new box and is not
   * cropped by a smaller one. It follows the box at once, as everything else on the page does. A flight that is
   * under way goes on to where it was going, in the new size.
   */
  private refit(before: { whole: number; floor: number }): void {
    const fitted = (at: GlobeView): number => {
      const ceilingBefore = globeViewOf({ lat: at.lat, lng: 0, zoom: before.floor }).zoom;
      return zoomAtDepth(depthOf(at.zoom, before.whole, ceilingBefore), this.whole, this.ceiling(at.lat));
    };
    if (this.pinch) this.pinch.zoom = fitted({ ...this.view, zoom: this.pinch.zoom });
    if (this.flight) {
      this.flight.from.zoom = fitted(this.flight.from);
      this.flight.to.zoom = fitted(this.flight.to);
    }
    this.view.zoom = fitted(this.view);
  }

  /** The stars around the Earth. They are painted when the map has a new size and at no other time: nothing about them moves. */
  private paintSky(): void {
    const { width, height } = this;
    const ctx = this.sky.getContext('2d');
    if (!ctx) return;
    const ratio = Math.max(1, Math.min(this.ratio, Math.sqrt(STAR_PIXELS / (width * height))));
    this.sky.width = Math.round(width * ratio);
    this.sky.height = Math.round(height * ratio);
    // What the Earth covers however far out it is, is left out. The rest it covers and uncovers as it grows and shrinks.
    const stars = starsFor(width, height, radiusAt(wholeEarthZoom(width, height) - PINCH_BEYOND) - 2);
    paintStars(ctx, width, height, ratio, stars);
    this.sky.dataset.stars = String(stars.length);
  }

  /** The zoom of the globe at which the flat map takes over, with a latitude in the middle. */
  private ceiling(lat = this.view.lat): number {
    return globeViewOf({ lat, lng: 0, zoom: this.floor }).zoom;
  }

  private open(opening: GlobeOpening): void {
    if (opening.kind === 'back') {
      const { lat, lng, zoom, depth } = opening.view;
      // As far in as it was left, which on a map of another size is another zoom.
      this.view = { lat, lng, zoom: clamp(depth === undefined ? zoom : zoomAtDepth(depth, this.whole, this.ceiling(lat)), this.whole, this.ceiling(lat)) };
      return;
    }
    const start = globeViewOf(opening.from);
    // From closer up than the hand-over there is nothing to show: the globe comes up at the hand-over's scale.
    this.view = { ...start, zoom: clamp(start.zoom, this.whole, this.ceiling(start.lat)) };
    if (opening.kind === 'whole') {
      const centre = opening.centre ?? this.view;
      this.fly({ lat: centre.lat, lng: wrapLng(centre.lng), zoom: this.whole }, 700);
      return;
    }
    const about = opening.about;
    if (about) {
      // The place the flat map had under the pointer is under the pointer here as well. The two maps agree in
      // their middle and drift apart towards the edges, so the globe begins a few pixels off the flat map's middle.
      const held = placeOnFlat(opening.from, about.x, about.y);
      const radius = radiusAt(this.view.zoom);
      if (Math.hypot(about.x, about.y) < radius * 0.9) Object.assign(this.view, turnedTo(this.view, held, about.x / radius, about.y / radius));
    }
    if (opening.settle === 'step') {
      this.fly({ ...this.view, zoom: Math.max(this.whole, Math.min(this.view.zoom, this.ceiling()) - STEP) }, HANDOVER_MS, { about });
    }
  }

  // ---- Moving ----

  private dirty(): void {
    if (!this.frame && !this.gone) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.frame = 0;
    if (this.gone) return;
    const passed = Math.min(64, now - (this.lastTick || now));
    this.lastTick = now;
    let moving = false;
    const flight = this.flight;
    if (flight) {
      const share = flight.duration > 0 ? (now - flight.start) / flight.duration : 1;
      if (flight.about) {
        this.view.zoom = flight.from.zoom + (flight.to.zoom - flight.from.zoom) * easeOut(share);
        const radius = radiusAt(this.view.zoom);
        Object.assign(this.view, turnedTo(this.view, flight.about.place, flight.about.x / radius, flight.about.y / radius));
      } else {
        this.view = viewBetween(flight.from, flight.to, easeOut(share));
      }
      if (share >= 1) {
        this.flight = null;
        flight.then?.();
        if (this.gone) return;
      }
      moving = Boolean(this.flight);
    }
    const spin = this.spin;
    if (spin) {
      this.view.lng = wrapLng(this.view.lng + spin.lng * passed);
      this.view.lat = clamp(this.view.lat + spin.lat * passed, -90, 90);
      const slower = Math.exp(-passed / 320);
      spin.lng *= slower;
      spin.lat *= slower;
      // Slower than a pixel in a tenth of a second is standing still.
      const pixelsPerMs = Math.hypot(spin.lng * Math.cos((this.view.lat * Math.PI) / 180), spin.lat) * (Math.PI / 180) * radiusAt(this.view.zoom);
      if (pixelsPerMs < 0.01) this.spin = null;
      moving ||= Boolean(this.spin);
    }
    this.draw();
    if (moving) this.dirty();
    else {
      this.lastTick = 0;
      if (!this.drag?.moved && !this.pinch) this.rest();
    }
  };

  private rest(): void {
    this.root.dataset.rest = 'true';
    // What was found while the visitor had the globe in hand is turned to now, if it is still out of sight.
    const found = this.found;
    this.found = null;
    if (found) {
      this.face(found);
      if (this.flight) return;
    }
    this.told.onRest({ ...this.view, depth: depthOf(this.view.zoom, this.whole, this.ceiling()) });
  }

  private draw(): void {
    const { view, width, height } = this;
    if (!this.ctx || !width) return;
    const radius = radiusAt(view.zoom);
    const ceiling = this.ceiling();
    const depth = clamp((ceiling - view.zoom) / Math.max(0.5, ceiling - this.whole), 0, 1);
    const taken = this.place(radius);
    paintGlobe({ ctx: this.ctx, width, height, ratio: this.ratio, view, depth, marks: taken });
    const data = this.root.dataset;
    data.lat = view.lat.toFixed(4);
    data.lng = view.lng.toFixed(4);
    data.zoom = view.zoom.toFixed(3);
    data.radius = radius.toFixed(1);
    data.rest = String(!this.flight && !this.spin && !this.drag?.moved && !this.pinch);
    const band = bandOf(view.zoom);
    if (band !== this.band) this.told.onBand((this.band = band));
    const furthest = view.zoom <= this.whole + 0.01 && (!this.flight || this.flight.to.zoom <= this.whole + 0.01);
    if (furthest !== this.furthest) this.told.onEdge({ furthest: (this.furthest = furthest) });
  }

  /** Put every mark where its place is seen, and take the ones on the far side away. Answers where the marks that show stand. */
  private place(radius = radiusAt(this.view.zoom)): [number, number, number][] {
    const [cx, cy] = [this.width / 2, this.height / 2];
    const taken: [number, number, number][] = [];
    let noteAt: [number, number] | null = null;
    const focused = document.activeElement;
    let entry: HTMLElement | null = null;
    let nearest = Infinity;
    this.spots.length = this.marks.length;
    this.marks.forEach((mark, i) => {
      const dot = this.dots[i];
      this.spots[i] = null;
      if (!dot) return;
      const seen = onGlobe(this.view, mark);
      const [x, y] = [cx + seen.x * radius, cy + seen.y * radius];
      const shows = seen.facing > BEHIND && x > -40 && x < this.width + 40 && y > -40 && y < this.height + 40;
      if (!shows) {
        // The keyboard is not left on a mark that has gone round the back: it moves to the globe itself.
        if (dot === focused) this.root.focus({ preventScroll: true });
        if (!dot.hidden) dot.hidden = true;
        return;
      }
      this.spots[i] = [x, y];
      const fromMiddle = dot === focused ? -1 : Math.hypot(x - cx, y - cy);
      if (fromMiddle < nearest) [entry, nearest] = [dot, fromMiddle];
      if (dot.hidden) dot.hidden = false;
      // Towards the edge of the disc a mark is seen at a slant: it shrinks and pales, as the ground under it does,
      // and comes round the edge out of nothing rather than all at once.
      const upright = Math.min(1, (seen.facing - BEHIND) / 0.45);
      dot.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${(0.5 + 0.5 * upright).toFixed(3)})`;
      dot.style.opacity = Math.min(1, 0.15 + 1.1 * upright).toFixed(2);
      taken.push([x, y, 16]);
      if (i === this.noted) noteAt = [x, y];
    });
    this.enterAt(entry);
    this.placeNote(noteAt);
    return taken;
  }

  /** All the marks are one stop for the Tab key: it comes to this one, and no other mark takes it. */
  enterAt(dot: HTMLElement | null): void {
    if (dot === this.entry) return;
    if (this.entry) this.entry.tabIndex = -1;
    if (dot) dot.tabIndex = 0;
    this.entry = dot;
  }

  /**
   * An arrow key was pressed on a mark: the keyboard steps to the nearest mark in that direction. Answers whether
   * there was one; where there is none the globe is turned that way instead, which brings more of them round.
   */
  step(from: HTMLElement, right: number, down: number): boolean {
    if (this.gone) return false;
    const to = this.dots[stepTowards(this.spots, this.dots.indexOf(from), right, down)];
    if (!to || to.hidden) return false;
    to.focus({ preventScroll: true });
    this.enterAt(to);
    return true;
  }

  /** The note about a mark stands above it, or below where there is no room above, and never runs off the globe's box. */
  private placeNote(at: [number, number] | null): void {
    const note = this.note;
    if (!at) {
      note.hidden = true;
      return;
    }
    note.hidden = false;
    const [wide, high] = [note.offsetWidth, note.offsetHeight];
    const x = clamp(at[0], wide / 2 + 8, Math.max(wide / 2 + 8, this.width - wide / 2 - 8));
    const above = at[1] - 22 - high;
    const y = above >= 8 ? above : at[1] + 22;
    note.style.transform = `translate3d(${(x - wide / 2).toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  }

  setMarks(marks: ReadonlyArray<GlobeMark>, dots: (HTMLElement | null)[]): void {
    this.marks = marks;
    this.dots = dots;
    // A mark that was there before may have been the one for the Tab key: which one it is now is found anew.
    for (const dot of dots) if (dot && dot.tabIndex !== -1) dot.tabIndex = -1;
    this.entry = null;
    if (this.width) this.place();
    this.dirty();
  }

  setNoted(index: number): void {
    this.noted = index;
    if (this.width) this.place();
  }

  private fly(to: GlobeView, duration: number, { about = null as { x: number; y: number } | null, then = undefined as (() => void) | undefined } = {}): void {
    this.spin = null;
    const radius = radiusAt(this.view.zoom);
    const held = about ? placeAt(this.view, about.x / radius, about.y / radius) : null;
    this.flight = {
      from: { ...this.view },
      to: { ...to, lng: wrapLng(to.lng) },
      about: about && held ? { place: held, x: about.x, y: about.y } : null,
      start: performance.now(),
      duration: calm() ? 0 : duration,
      then,
    };
    this.lastTick = 0;
    // On its way from this moment, not from the next frame: nobody takes it for a globe at rest in between.
    this.root.dataset.rest = 'false';
    this.dirty();
  }

  /**
   * The zoom at which the flat map takes over when the globe is zoomed in about a point: the hand-over's zoom at
   * the latitude its middle will have by then, as zooming about a point moves the middle towards that point.
   */
  private ceilingAbout(about: { x: number; y: number } | null): number {
    let zoom = this.ceiling();
    const radius = radiusAt(this.view.zoom);
    const held = about && placeAt(this.view, about.x / radius, about.y / radius);
    if (!about || !held) return zoom;
    for (let round = 0; round < 4; round++) {
      const then = radiusAt(zoom);
      zoom = this.ceiling(turnedTo(this.view, held, about.x / then, about.y / then).lat);
    }
    return zoom;
  }

  /** Zoom by so many steps, about a point of the disc or its middle. Zooming in as far as the flat map's scale hands over to the flat map. */
  zoomBy(steps: number, about: { x: number; y: number } | null = null, focus: GlobeFocus | null = null, duration = STEP_MS): void {
    if (this.gone) return;
    const from = this.flight && !this.flight.then ? this.flight.to.zoom : this.view.zoom;
    let wanted = from + steps;
    const ceiling = this.ceilingAbout(about);
    if (steps > 0 && wanted >= ceiling - 0.02) {
      // As far in as the flat map's own scale: there the flat map takes over, and whatever zooms next zooms that.
      this.fly({ ...this.view, zoom: ceiling }, duration, {
        about,
        then: () => {
          // The place under the pointer stays under it through the hand-over, as it did all the way in.
          const radius = radiusAt(this.view.zoom);
          const held = about && placeAt(this.view, about.x / radius, about.y / radius);
          this.leave({ flat: about && held ? flatWith(held, about.x, about.y, this.floor) : { ...flatViewOf(this.view), zoom: this.floor }, focus });
        },
      });
      return;
    }
    // A last step that would stop just short of the whole Earth goes all the way: no press is left that does next to nothing.
    if (steps < 0 && wanted - this.whole < 0.2) wanted = this.whole;
    this.fly({ ...this.view, zoom: Math.max(this.whole, wanted) }, duration, { about });
  }

  showWhole(centre: LatLng = this.view): void {
    if (!this.gone) this.fly({ lat: centre.lat, lng: centre.lng, zoom: this.whole }, 600);
  }

  /**
   * Whether a place would be seen well with the globe at a view: facing the visitor, clear of the edge of the disc,
   * inside the globe's box and not under anything that lies over it, as the search field does on a phone.
   */
  private inSight(at: GlobeView, place: LatLng, covered: ReturnType<Told['covered']>): boolean {
    const seen = onGlobe(at, place);
    const radius = radiusAt(at.zoom);
    const [x, y] = [this.width / 2 + seen.x * radius, this.height / 2 + seen.y * radius];
    if (seen.facing < WELL_SEEN || x < 20 || x > this.width - 20 || y < 20 || y > this.height - 20) return false;
    return !covered.some((part) => x > part.left - 8 && x < part.right + 8 && y > part.top - 8 && y < part.bottom + 8);
  }

  /**
   * Another question has been answered. When nothing of what was found would be seen where the globe is, or is
   * on its way to, it turns to where most of it is, as far in as it is. Never under the visitor's fingers:
   * while they turn or pinch it, or it still glides from their push, the turn waits until the globe is at rest.
   */
  face(places: ReadonlyArray<LatLng>): void {
    if (this.gone || !this.width || !places.length) return;
    // On its way down to the flat map it is not turned away again.
    if (this.flight?.then) return;
    if (this.drag?.moved || this.pinch || this.spin) {
      this.found = places;
      return;
    }
    const at: GlobeView = this.flight ? { ...(this.flight.about ? this.view : this.flight.to), zoom: this.flight.to.zoom } : this.view;
    const covered = this.told.covered();
    if (places.some((place) => this.inSight(at, place, covered))) return;
    const to = facingMost(at, places);
    if (!to) return;
    const far = angleBetween(at, to) * (180 / Math.PI);
    this.fly({ ...to, zoom: at.zoom }, clamp(300 + far * 3, 400, 850));
  }

  /** Turn by so many pixels at the middle of the disc: to the right and down. */
  turnBy(right: number, down: number): void {
    if (this.gone) return;
    const from = this.flight && !this.flight.about && !this.flight.then ? this.flight.to : this.view;
    const degrees = 180 / Math.PI / radiusAt(this.view.zoom);
    const lat = clamp(from.lat - down * degrees, -90, 90);
    // A degree of longitude is shorter the nearer the pole; right at the pole it is nothing at all.
    const lng = from.lng + (right * degrees) / Math.max(0.2, Math.cos((from.lat * Math.PI) / 180));
    this.fly({ lat, lng, zoom: from.zoom }, 160);
  }

  /** A mark was pressed: dive to what it stands for. */
  press(mark: GlobeMark, focus: GlobeFocus | null): void {
    if (this.gone) return;
    const places = mark.activities;
    if (places.length === 1) {
      const to = { lat: places[0].lat, lng: places[0].lng };
      this.dive(to, () => this.leave({ flat: { ...to, zoom: this.floor }, then: { activity: places[0] }, focus }));
      return;
    }
    // Can the flat map show all of them at once, at the furthest zoom it has? Then it takes them from here.
    const lngs = places.map((p) => mark.lng + wrapLng(p.lng - mark.lng));
    const y = (lat: number) => Math.asinh(Math.tan((clamp(lat, -85, 85) * Math.PI) / 180));
    const world = 256 * 2 ** this.floor;
    const wide = ((Math.max(...lngs) - Math.min(...lngs)) / 360) * world;
    const high = ((y(Math.max(...places.map((p) => p.lat))) - y(Math.min(...places.map((p) => p.lat)))) / (2 * Math.PI)) * world;
    if (wide <= this.width - 140 && high <= this.height - 220) {
      const to = { lat: mark.lat, lng: mark.lng };
      this.dive(to, () => this.leave({ flat: { ...to, zoom: this.floor }, then: { places }, focus }));
      return;
    }
    // Too far apart for one flat map: the globe comes closer, and the mark falls apart into the marks of its places.
    this.fly({ lat: mark.lat, lng: mark.lng, zoom: Math.min(this.ceiling(mark.lat) - STEP / 2, Math.max(this.view.zoom, this.whole) + 1) }, 450);
  }

  /** Turn to a place and come as close as the flat map's scale, then do what comes next. */
  private dive(to: LatLng, then: () => void): void {
    const target = { ...to, zoom: this.ceiling(to.lat) };
    // The further there is to turn, the longer it takes, within reason.
    const far = Math.hypot(wrapLng(to.lng - this.view.lng), to.lat - this.view.lat);
    this.fly(target, clamp(260 + far * 5, 300, 650), { then });
  }

  private leave(leave: GlobeLeave): void {
    if (this.gone) return;
    this.letGo();
    this.told.onLeave(leave);
  }

  // ---- Fingers, mouse and wheel ----

  /** A point of the page as pixels from the middle of the disc. */
  private fromMiddle(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const box = this.root.getBoundingClientRect();
    return { x: e.clientX - box.left - this.width / 2, y: e.clientY - box.top - this.height / 2 };
  }

  private onWheel = (e: WheelEvent): void => {
    if (this.gone || (e.target as Element).closest?.('.globe__credit')) return;
    e.preventDefault();
    // A wheel counts in lines or in pixels, a pinch on a touchpad arrives as a wheel with Ctrl held and counts in small numbers.
    const pixels = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 300 : 1);
    const steps = clamp(-pixels / (e.ctrlKey ? 60 : 240), -1, 1);
    if (!steps) return;
    this.zoomBy(steps, this.fromMiddle(e), null, 140);
  };

  private onDown = (e: PointerEvent): void => {
    if (this.gone || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const on = e.target as Element;
    if (on.closest('.globe__zoom, .globe__credit')) return;
    const at = this.fromMiddle(e);
    this.fingers.set(e.pointerId, at);
    this.dragged = false;
    this.spin = null;
    if (this.flight && !this.flight.then) this.flight = null;
    if (this.fingers.size === 1) {
      this.startDrag(at);
    } else if (this.fingers.size === 2) {
      this.startPinch();
    }
  };

  private startDrag(at: { x: number; y: number }): void {
    const radius = radiusAt(this.view.zoom);
    this.drag = { place: placeAt(this.view, at.x / radius, at.y / radius), startX: at.x, startY: at.y, from: { ...this.view }, moved: false, trail: [] };
  }

  private startPinch(): void {
    const [a, b] = [...this.fingers.values()];
    const radius = radiusAt(this.view.zoom);
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.pinch = { apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), zoom: this.view.zoom, place: placeAt(this.view, middle.x / radius, middle.y / radius) };
    this.drag = null;
    this.dragged = true;
  }

  private onMove = (e: PointerEvent): void => {
    if (this.gone || !this.fingers.has(e.pointerId)) return;
    const at = this.fromMiddle(e);
    this.fingers.set(e.pointerId, at);
    if (this.pinch && this.fingers.size >= 2) {
      const [a, b] = [...this.fingers.values()];
      // A pinch may go a little beyond both ends; it is brought back, or handed to the flat map, when the fingers let go.
      this.view.zoom = clamp(this.pinch.zoom + Math.log2(Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) / this.pinch.apart), this.whole - PINCH_BEYOND, this.ceiling() + 0.75);
      const radius = radiusAt(this.view.zoom);
      if (this.pinch.place) Object.assign(this.view, turnedTo(this.view, this.pinch.place, (a.x + b.x) / 2 / radius, (a.y + b.y) / 2 / radius));
      this.dirty();
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(at.x - drag.startX, at.y - drag.startY) < (e.pointerType === 'mouse' ? DRAG_FROM.mouse : DRAG_FROM.touch)) return;
      drag.moved = true;
      this.dragged = true;
      this.flight = null;
      // From here on every move comes to the globe, wherever the pointer goes.
      this.root.setPointerCapture?.(e.pointerId);
      this.root.classList.add('is-turning');
    }
    const radius = radiusAt(this.view.zoom);
    if (drag.place) {
      Object.assign(this.view, turnedTo(this.view, drag.place, at.x / radius, at.y / radius));
    } else {
      // Taken hold of beside the disc: the globe turns as far as the pointer moves.
      const degrees = 180 / Math.PI / radius;
      this.view.lat = clamp(drag.from.lat + (at.y - drag.startY) * degrees, -90, 90);
      this.view.lng = wrapLng(drag.from.lng - ((at.x - drag.startX) * degrees) / Math.max(0.2, Math.cos((this.view.lat * Math.PI) / 180)));
    }
    const now = performance.now();
    drag.trail.push({ at: now, lng: this.view.lng, lat: this.view.lat });
    while (drag.trail.length > 2 && now - drag.trail[0].at > 110) drag.trail.shift();
    this.dirty();
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.fingers.delete(e.pointerId) || this.gone) return;
    if (this.pinch) {
      if (this.fingers.size >= 2) return;
      this.pinch = null;
      // A finger that stays down goes on turning the globe from where it is.
      const left = [...this.fingers.values()][0];
      if (left) this.startDrag(left);
      const ceiling = this.ceiling();
      if (this.view.zoom >= ceiling - 0.04) {
        const further = Math.max(0, Math.round(this.view.zoom - ceiling));
        this.leave({ flat: { ...flatViewOf(this.view), zoom: this.floor + further }, focus: null });
      } else if (this.view.zoom < this.whole) this.fly({ ...this.view, zoom: this.whole }, 200);
      else this.dirty();
      return;
    }
    const drag = this.drag;
    this.drag = null;
    this.root.classList.remove('is-turning');
    if (!drag) return;
    if (drag.moved) {
      // The click that ends this drag comes right after; a press of the keyboard later is a press again.
      setTimeout(() => (this.dragged = false), 250);
      // Let go while moving, the globe turns on for a moment and slows down.
      const [first, last] = [drag.trail[0], drag.trail[drag.trail.length - 1]];
      const lasted = last && first ? last.at - first.at : 0;
      if (e.type === 'pointerup' && !calm() && lasted > 16 && performance.now() - last.at < 60) {
        this.spin = { lng: wrapLng(last.lng - first.lng) / lasted, lat: (last.lat - first.lat) / lasted };
        this.lastTick = 0;
      }
      this.dirty();
      return;
    }
    // A tap. Two of them in the same place zoom in, as on the flat map; with Shift held they zoom out.
    if (e.type !== 'pointerup' || (e.target as Element).closest('button, a')) return;
    const at = this.fromMiddle(e);
    const now = performance.now();
    const before = this.lastTap;
    if (before && now - before.at < DOUBLE_TAP.ms && Math.hypot(at.x - before.x, at.y - before.y) < DOUBLE_TAP.px) {
      this.lastTap = null;
      this.zoomBy(e.shiftKey ? -1 : 1, at);
    } else {
      this.lastTap = { at: now, ...at };
    }
  };
}

/** The globe of the Explore screen. */
export default function Globe({ activities, hoverId, opening, leaving, listId, news, newsSeen, covered, onLeave, onRest, ref }: GlobeProps) {
  const { config, money } = useApp();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sky = useRef<HTMLCanvasElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const dots = useRef<(HTMLButtonElement | null)[]>([]);
  const engine = useRef<Engine | null>(null);
  const told = useRef({ onLeave, onRest, covered });
  told.current = { onLeave, onRest, covered };
  const [band, setBand] = useState<number | null>(null);
  const [furthest, setFurthest] = useState(false);
  /** The mark the pointer or the keyboard is on, by its key. */
  const [notedKey, setNotedKey] = useState<string | null>(null);
  /** The activity whose mark had the keyboard when the marks were last made anew: its new mark gets the keyboard back. */
  const keptFocus = useRef<number | null>(null);
  const hintId = useId();

  const marks = useMemo(() => (band === null ? [] : marksOf(activities, band, config.demoCities, money)), [activities, band, config.demoCities, money]);
  const noted = marks.findIndex((mark) => mark.key === notedKey);

  useEffect(() => {
    const made = new Engine(root.current!, canvas.current!, sky.current!, note.current!, {
      covered: () => told.current.covered?.() ?? [],
      onBand: (next) => {
        const on = document.activeElement;
        keptFocus.current = on instanceof HTMLElement && on.classList.contains('globe__mark') ? Number(on.dataset.first) : null;
        setBand(next);
      },
      onLeave: (leave) => told.current.onLeave(leave),
      onRest: (view) => told.current.onRest(view),
      onEdge: (edge) => setFurthest(edge.furthest),
    }, opening);
    engine.current = made;
    // The keyboard carries on where it was in the flat map.
    const focus = opening.focus;
    if (focus) (focus === 'map' ? root.current : root.current?.querySelector<HTMLElement>(focus === 'in' ? '.globe__zoomin' : '.globe__zoomout'))?.focus({ preventScroll: true });
    return () => {
      made.destroy();
      engine.current = null;
    };
    // The globe comes up once; how it came up does not change afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      view: () => ({ ...engine.current!.view }),
      showWhole: (centre, focus) => {
        engine.current?.showWhole(centre);
        if (focus) root.current?.focus({ preventScroll: true });
      },
    }),
    [],
  );

  // The marks have been made anew: put them where they belong before the browser paints them anywhere else.
  useLayoutEffect(() => {
    engine.current?.setMarks(marks, dots.current);
    const kept = keptFocus.current;
    keptFocus.current = null;
    if (kept !== null && (document.activeElement === document.body || !document.activeElement)) {
      const index = marks.findIndex((mark) => mark.activities.some((a) => a.id === kept));
      const dot = dots.current[index];
      (dot && !dot.hidden ? dot : root.current)?.focus({ preventScroll: true });
    }
  }, [marks]);

  useLayoutEffect(() => engine.current?.setNoted(noted), [noted, marks]);

  useEffect(() => {
    if (leaving) engine.current?.letGo();
  }, [leaving]);

  // The answer to another question: the globe turns to what was found, if none of it faces the visitor. It sets
  // off before the new marks are painted, so that with less motion asked for it is there in one go.
  const newsTold = useRef(newsSeen ?? news);
  useLayoutEffect(() => {
    if (news === newsTold.current) return;
    newsTold.current = news;
    engine.current?.face(activities);
  }, [news, activities]);

  /** Which of the things both maps have the keyboard is on right now. */
  const focusNow = (): GlobeFocus | null => {
    const on = document.activeElement;
    if (!on || !root.current?.contains(on)) return null;
    return on.classList.contains('globe__zoomin') ? 'in' : on.classList.contains('globe__zoomout') ? 'out' : 'map';
  };

  function onKeyDown(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const far = e.shiftKey ? 3 : 1;
    const turns: Record<string, [number, number] | undefined> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const turn = turns[e.key];
    const mark = (e.target as HTMLElement).classList.contains('globe__mark') ? (e.target as HTMLElement) : null;
    if (turn) {
      // On a mark the arrow keys step to the next mark that way. With Shift, or with no mark that way, they turn the globe as they do on the globe itself.
      const stepped = mark && !e.shiftKey && engine.current?.step(mark, turn[0], turn[1]);
      if (!stepped) engine.current?.turnBy(turn[0] * TURN_PX * far, turn[1] * TURN_PX * far);
    } else if (e.key === 'Escape' && mark) root.current?.focus({ preventScroll: true });
    else if (e.key === '+' || e.key === '=') engine.current?.zoomBy(STEP, null, focusNow());
    else if (e.key === '-' || e.key === '_') engine.current?.zoomBy(-STEP, null, focusNow());
    else return;
    e.preventDefault();
  }

  const notedMark = noted >= 0 ? marks[noted] : null;
  return (
    <div
      ref={root}
      className={cx('globe', leaving && 'is-leaving')}
      role="group"
      aria-roledescription="globe"
      aria-label={`The Earth as a globe, with ${plural(activities.length, 'activity', 'activities')} marked on it`}
      aria-describedby={hintId}
      aria-details={listId}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <canvas ref={sky} className="globe__stars" aria-hidden />
      <canvas ref={canvas} className="globe__canvas" aria-hidden />
      <p id={hintId} className="globe__hint">
        Turn the globe with the arrow keys, zoom with plus and minus. Tab goes on to the marks: there the arrow keys move from mark to mark, Enter takes you to the place, and Escape comes back to the globe. The list of activities names everything that is marked.
      </p>
      {marks.map((mark, i) => {
        const many = mark.activities.length > 1;
        return (
          <button
            key={mark.key}
            ref={(el) => {
              dots.current[i] = el;
            }}
            type="button"
            hidden
            tabIndex={-1}
            className={cx('globe__mark', `globe__mark--${mark.vibe}`, many && 'is-many', mark.featured && 'is-featured', mark.holdsFeatured && 'has-featured', mark.activities.some((a) => a.id === hoverId) && 'is-hover', mark.key === notedKey && 'is-noted')}
            aria-label={mark.label}
            data-first={mark.activities[0].id}
            data-ids={mark.activities.map((a) => a.id).join(' ')}
            data-lat={mark.lat.toFixed(4)}
            data-lng={mark.lng.toFixed(4)}
            onClick={(e) => {
              // The click at the end of a drag that began on this mark turned the globe; it does not press the mark as well.
              if (engine.current?.dragged && e.detail > 0) return;
              engine.current?.press(mark, focusNow() ? 'map' : null);
            }}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setNotedKey(mark.key)}
            onPointerLeave={() => setNotedKey((key) => (key === mark.key ? null : key))}
            onFocus={(e) => {
              // Wherever the keyboard came to this mark from, Tab leaves the marks from here.
              engine.current?.enterAt(e.currentTarget);
              if (e.currentTarget.matches(':focus-visible')) setNotedKey(mark.key);
            }}
            onBlur={() => setNotedKey((key) => (key === mark.key ? null : key))}
          >
            <span className="globe__dot" style={many ? ({ '--ring': mark.ring, '--digits': String(mark.activities.length).length } as CSSProperties) : undefined}>
              {many && <b>{mark.activities.length}</b>}
            </span>
          </button>
        );
      })}
      <div ref={note} className="globe__note" hidden aria-hidden>
        {notedMark && (
          <>
            <strong>{notedMark.title}</strong>
            <span>{notedMark.detail}</span>
          </>
        )}
      </div>
      <div className="globe__zoom" role="group" aria-label="Zoom">
        <button type="button" className="globe__zoomin" aria-label="Zoom in" title="Zoom in" onClick={() => engine.current?.zoomBy(STEP, null, focusNow())}>
          <Plus size={18} aria-hidden />
        </button>
        <button
          type="button"
          className="globe__zoomout"
          aria-label="Zoom out"
          title="Zoom out"
          aria-disabled={furthest}
          onClick={() => !furthest && engine.current?.zoomBy(-STEP, null, focusNow())}
        >
          <Minus size={18} aria-hidden />
        </button>
      </div>
      <div className="globe__credit">
        Globe:{' '}
        <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">
          Natural Earth
        </a>
      </div>
    </div>
  );
}
