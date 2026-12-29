import { lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import L from 'leaflet';
import { VIBES } from '../../shared/catalog';
import { whenLine } from './ActivityCard';
import { CategoryGlyph, categoryGlyphMarkup } from './glyphs';
import type { GlobeFocus, GlobeHandle, GlobeLeave, GlobeOpening } from './Globe';
import { Modal, useDialog } from './ui';
import type { ActivitySummary, MapArea } from '../../shared/types';
import { useApp } from '../app-context';
import { addBaseLayer } from '../lib/base-layer';
import { phaseOf, type LatLng } from '../lib/format';
import { boxAround, flatFrom, globeViewOf, joinSpots, type FlatView, type GlobeView } from '../lib/globe-math';
import { DOT_RADIUS, gatherPins, groupRadius, pointAt, pressReach, underOneMark, type Gathered, type PinGroup } from '../lib/pin-groups';

export interface MapView {
  lat: number;
  lng: number;
  zoom: number;
}

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface ExploreMapHandle {
  flyTo(pos: LatLng, zoom?: number): void;
  /** Go to a stretch of map: as close as still shows all of it, but never so far out that the streets are lost. */
  showArea(area: MapArea): void;
  /** Show all of some places: on the flat map where one view of it holds them, on the globe where they are further apart than that. */
  fit(points: LatLng[]): void;
  center(): LatLng;
  /** Leave the flat map for the globe, with the whole Earth in view. With `focus` the keyboard goes to the globe: for a button that is gone once it has been pressed. */
  showWorld(to?: { focus?: boolean }): void;
}

/** A part of the map something else lies over (a bar, a button): its edges in pixels from the map's top left corner. */
export interface Covered {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Streets can be read from this zoom on, on real tiles and on the map the app carries with it. A phone is too
 * narrow to show a whole city from any closer, so a jump to a city never ends further out than this.
 */
const STREETS_FROM = 12;
/** The closest a whole city is shown. */
const CITY_ZOOM = 14;
/** Room for a price pin around the point it stands on: it rises above that point and reaches out to both sides. */
const PIN_ROOM = { above: 46, below: 10, side: 40 };
/** How far the label of a price pin hangs above the point the pin stands on, and how much it grows when the pin is selected (styles.css). */
const PIN_LIFT = 7;
const PIN_GROWN = 1.14;
/** How many pixels two pins may reach into each other before one of them has to give way. */
const PIN_OVERLAP = 4;
/**
 * Two places whose points are closer together than this, in pixels, are gathered under one mark with their number
 * (src/lib/pin-groups.ts). With a pointer that is where their dots would all but touch, and each still takes a
 * press on 24 pixels of its own. A finger is less exact and gets more room.
 */
const APART = { pointer: 24, finger: 32 };
/** A selected pin whose point is on the mark of a group, or this close to its rim, in pixels, is raised clear of that mark. */
const PIN_ON_GROUP = 6;
/** The closest the flat map goes, whatever layer it shows (base-layer.ts, offline-map.ts). */
const CLOSEST = 19;
/** How long the map flies in to the places of a group that was pressed, in seconds: a moment for one zoom step, longer for many. */
const FLY_IN_S = { least: 0.45, most: 0.9, step: 0.12 };
/** Two presses that follow each other within this many milliseconds are one double click, and the second half of one is no press of its own. */
const DOUBLE_PRESS_MS = 400;
/** Below this width the app has its phone layout (styles.css): what would open beside a mark opens as a sheet from the bottom. */
const PHONE_BELOW = 860;
/** How far below the price pins the dots are stacked. Leaflet stacks pins by how far down the map they stand: this is more than any screen is high. */
const DOTS_BELOW = -10000;
/** How close the flat map comes to a single activity it is sent to from the globe. */
const ONE_ACTIVITY_ZOOM = 15;
/** How long the flat map takes to fly down to what was pressed on the globe, in seconds, and how long the globe takes to fade away over it, in milliseconds. */
const DIVE_S = 0.9;
const GLOBE_FADES_MS = 220;

const calm = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * The globe the map turns into when it is zoomed out beyond a continent (Globe.tsx). It is fetched when it is
 * first needed, or a moment after the map has been drawn, whichever comes first. Where it cannot be had at all
 * (a server that is gone, a visitor who has lost the network since the page was loaded), nothing is shown in
 * its place and the flat map carries on alone, as it did before there was a globe.
 */
const loadGlobe = () => import('./Globe');
let globeLost = false;
const Globe = lazy(() => loadGlobe().catch(() => ({ default: (() => null) as unknown as Awaited<ReturnType<typeof loadGlobe>>['default'] })));

/**
 * The view that shows a stretch of map, with room for the pins on it, in a part of the map nothing lies over:
 * the closest one at which all of it fits. Where no zoom with streets fits, the furthest one with streets it is,
 * unless the caller names another zoom as the `furthest` to go. A whole city is not shown from closer than
 * CITY_ZOOM; a caller that wants a few places from as close as they fit names another zoom as the `closest`.
 */
function viewOfArea(m: L.Map, area: MapArea, covered: Covered[] = [], furthest = STREETS_FROM, closest = CITY_ZOOM): { center: L.LatLng; zoom: number } {
  const size = m.getSize();
  const corner = m.project([area.north, area.west], 0);
  const stretch = m.project([area.south, area.east], 0).subtract(corner);
  // The free rectangle the stretch can be largest in has each of its sides on an edge of the map or of something that covers it.
  const edges = (first: number, side: 'left' | 'top' | 'right' | 'bottom') => [first, ...covered.map((c) => c[side])];
  let free: Covered = { left: 0, top: 0, right: size.x, bottom: size.y };
  // How many times larger than on the map of the whole world (zoom 0) the stretch can be there. Zero or less: no room at all.
  let scale = -Infinity;
  for (const left of edges(0, 'right')) {
    for (const right of edges(size.x, 'left')) {
      for (const top of edges(0, 'bottom')) {
        for (const bottom of edges(size.y, 'top')) {
          if (covered.some((c) => c.left < right && c.right > left && c.top < bottom && c.bottom > top)) continue;
          const here = Math.min((right - left - 2 * PIN_ROOM.side) / stretch.x, (bottom - top - PIN_ROOM.above - PIN_ROOM.below) / stretch.y);
          if (here > scale) [free, scale] = [{ left, top, right, bottom }, here];
        }
      }
    }
  }
  // Leaflet's own getBoundsZoom is no help here: with less than no room it answers Infinity, the closest zoom there is.
  const fits = scale > 0 ? Math.floor(Math.log2(scale)) : -Infinity;
  const zoom = Math.min(closest, Math.max(furthest, fits));
  // The middle of the stretch and of the room for its pins goes to the middle of that free part, which is not the middle of the map itself.
  const middle = corner.add(stretch.divideBy(2)).multiplyBy(2 ** zoom);
  const onScreen = L.point((free.left + free.right) / 2, (free.top + free.bottom + PIN_ROOM.above - PIN_ROOM.below) / 2);
  return { center: m.unproject(middle.subtract(onScreen).add(size.divideBy(2)), zoom), zoom };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function baseMap(el: HTMLElement, view: MapView, tileUrl: string, attribution: string, interactive = true): L.Map {
  const map = L.map(el, {
    zoomControl: false,
    scrollWheelZoom: interactive,
    dragging: interactive,
    doubleClickZoom: interactive,
    touchZoom: interactive,
    boxZoom: interactive,
    keyboard: interactive,
  }).setView([view.lat, view.lng], view.zoom);
  map.attributionControl.setPrefix(false);
  addBaseLayer(map, tileUrl, attribution);
  if (interactive) L.control.zoom({ position: 'bottomright' }).addTo(map);
  return map;
}

/**
 * Take a map down. Leaflet keeps two timers of its own that it does not stop with the map: one finishes an animated
 * zoom a quarter of a second after it began, the other tells whoever listens that the map has moved, a fifth of a
 * second after the window changed its size. On a map that is gone both look for a pane that is no longer there and
 * throw. So a map on its way out is told it has no zoom left to finish, loses the second timer, and after it is gone
 * nobody listens to it any more.
 */
function takeDown(map: L.Map): void {
  const inner = map as unknown as { _animatingZoom: boolean; _sizeTimer?: ReturnType<typeof setTimeout> };
  inner._animatingZoom = false;
  clearTimeout(inner._sizeTimer);
  map.remove();
  map.off();
}

/** Keep Leaflet's idea of the map size in step with its container. */
function watchSize(el: HTMLElement, map: L.Map): () => void {
  const observer = new ResizeObserver(() => map.invalidateSize());
  observer.observe(el);
  return () => observer.disconnect();
}

/** A price pin, and next to it the dot it stands as where there is no room for its price (see `pinsAsDots`). */
function pinHtml(a: ActivitySummary, price: string, now: number): string {
  const classes = [
    `pin--${a.vibe}`,
    a.featured && 'is-featured',
    phaseOf(a, now) === 'live' && 'is-live',
    a.spotsLeft === 0 && 'is-full',
    a.approximate && 'is-approx',
  ]
    .filter(Boolean)
    .join(' ');
  return `<div class="pin ${classes}"><span class="pin__icon">${categoryGlyphMarkup(a.category)}</span><span class="pin__price">${escapeHtml(price)}</span></div><div class="pin-mini ${classes}"></div>`;
}

const pinIcon = (html: string) => L.divIcon({ className: 'pin-anchor', html, iconSize: [0, 0] });

/** The room a pin takes up on the map, in pixels. */
type Box = Covered;

/** Whether two of them lie on each other by more than is let pass. */
const reachInto = (a: Box, b: Box): boolean => Math.min(a.right, b.right) - Math.max(a.left, b.left) > PIN_OVERLAP && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > PIN_OVERLAP;

/**
 * Which pins have to stand as dots so that no price lies under another pin. The pins come in the order in which
 * they get their room, with the point each stands on and the size of its label, all in pixels. A pin keeps its
 * label unless that would lie on a label already placed, on the dot of another pin or on the mark of a group
 * (`groups`: those give way to nobody). One that is `chosen` (the selected one) keeps it whatever happens, grown
 * as it is drawn then and raised by its `lift`.
 */
function pinsAsDots(pins: ReadonlyArray<{ id: number; x: number; y: number; width: number; height: number; chosen: boolean; lift?: number }>, groups: ReadonlyArray<Box> = []): Set<number> {
  const labels = pins.map((p): Box => {
    const grown = p.chosen ? PIN_GROWN : 1;
    const foot = p.y - (p.lift ?? 0);
    return { left: p.x - (p.width / 2) * grown, top: foot - (PIN_LIFT + p.height) * grown, right: p.x + (p.width / 2) * grown, bottom: foot - PIN_LIFT * grown };
  });
  const dots = pins.map((p): Box => ({ left: p.x - DOT_RADIUS, top: p.y - DOT_RADIUS, right: p.x + DOT_RADIUS, bottom: p.y + DOT_RADIUS }));
  // Nobody has a label to begin with, and a pin makes way for every dot there still is. Some of those dots turn
  // into labels further down the line and leave room behind them: go round again until nobody gets a label back.
  const labelled = pins.map(() => false);
  for (let more = true; more; ) {
    more = false;
    pins.forEach((pin, i) => {
      if (labelled[i]) return;
      labelled[i] = pin.chosen || !(pins.some((_, j) => j !== i && reachInto(labels[i], labelled[j] ? labels[j] : dots[j])) || groups.some((group) => reachInto(labels[i], group)));
      more ||= labelled[i];
    });
  }
  return new Set(pins.filter((_, i) => !labelled[i]).map((pin) => pin.id));
}

/** How far apart two places have to be to keep a mark each, in pixels: more for a finger than for a pointer. */
const pinsApart = (): number => (window.matchMedia?.('(pointer: coarse)').matches ? APART.finger : APART.pointer);

/** What was last asked of `marksOnMap`, and the answer: the map and the list beside it ask the same thing one after the other. */
let lastMarks: { activities: ReadonlyArray<ActivitySummary>; zoom: number; keep: number | null; apart: number; marks: Gathered } | null = null;

/**
 * The marks the flat map shows for some activities at a zoom: which of them stand by themselves, as a pin or a
 * dot, and which share a round mark with their number because they stand too close together to tell apart
 * (src/lib/pin-groups.ts has the rule). The selected one always stands by itself. The list beside the map counts
 * by these marks, so that it says what the map shows.
 */
export function marksOnMap(activities: ReadonlyArray<ActivitySummary>, zoom: number, selectedId: number | null): Gathered {
  const apart = pinsApart();
  const band = Math.round(zoom);
  if (lastMarks && lastMarks.activities === activities && lastMarks.zoom === band && lastMarks.keep === selectedId && lastMarks.apart === apart) return lastMarks.marks;
  // Featured activities come first; after them the older an activity, the earlier. So the marks do not depend on the order of the list, as on the globe.
  const sorted = [...activities].sort((a, b) => Number(b.featured) - Number(a.featured) || a.id - b.id);
  const marks = gatherPins(sorted, band, { apart, keep: selectedId });
  lastMarks = { activities, zoom: band, keep: selectedId, apart, marks };
  return marks;
}

/** What is said of a group, aloud and when it is pointed at: how many it stands for and what a press does. */
const groupName = (count: number, asList: boolean): string =>
  asList ? `${count} activities at this spot. Choose one from a list.` : `${count} activities close together. Zoom in to tell them apart.`;

/**
 * The round mark of a group, as the globe draws its own (globe.css): the number on a disc, in a ring that is
 * shared out between the vibes of what the group stands for. With something featured in it the disc is the
 * brand's dark blue and the number white, as the price of a featured pin is.
 */
function groupIcon(members: ReadonlyArray<ActivitySummary>): { icon: L.DivIcon; html: string } {
  const count = members.length;
  let turned = 0;
  const ring = VIBES.map((vibe) => ({ id: vibe.id, n: members.filter((member) => member.vibe === vibe.id).length }))
    .filter((share) => share.n > 0)
    .map((share) => `var(--${share.id}) ${((turned / count) * 360).toFixed(1)}deg ${(((turned += share.n) / count) * 360).toFixed(1)}deg`)
    .join(', ');
  const size = 2 * groupRadius(count);
  const html = `<span class="pin-group__disc" style="--ring: conic-gradient(${ring})"><b>${count}</b></span>`;
  const className = `pin-group${members.some((member) => member.featured) ? ' has-featured' : ''}`;
  return { icon: L.divIcon({ className, html, iconSize: [size, size] }), html: `${className} ${size} ${html}` };
}

interface ExploreMapProps {
  activities: ActivitySummary[];
  selectedId: number | null;
  hoverId: number | null;
  initialView: MapView;
  /** Open on this stretch of map instead: as close as shows all of it. */
  initialArea?: MapArea;
  /** The parts of the map something else lies over at this moment: the floating filters on a phone, the buttons in its corners. */
  covered?: () => Covered[];
  userPos: LatLng | null;
  now: number;
  onSelect: (id: number | null) => void;
  onViewChange: (view: MapView, bounds: Bounds) => void;
  /** Everything that is on in the world, for the globe: asked for once the globe is up. */
  world?: ActivitySummary[];
  /** Open on the globe, as it was left. */
  initialGlobe?: GlobeView | null;
  /** The globe has come up or come to rest somewhere (its view), or has given way to the flat map again (null). */
  onGlobe?: (view: GlobeView | null) => void;
  /** Counts the times `world` has become the answer to another question than the one before: the globe turns to what such an answer found, if none of it faces the visitor. */
  worldNews?: number;
  /** The element that says in words what the globe shows. */
  listId?: string;
  ref?: Ref<ExploreMapHandle>;
}

/** A pin of the map: its marker, what it was drawn from, what it is called aloud, and whether it is on the map or stands in a group just now. */
interface Pin {
  marker: L.Marker;
  html: string;
  name: string;
  shown: boolean;
}

/** The mark of a group on the map, with what it stands for and what a press of it does: the list of its places, or a flight in to them. */
interface GroupMark {
  /** The ids of what it stands for, in rising order: the same group keeps its mark while the map is zoomed and its activities are loaded anew. */
  key: string;
  marker: L.Marker;
  group: PinGroup;
  html: string;
  asList: boolean;
}

/** The places of a group that cannot be told apart at any zoom, on offer as a list: which group, and where its mark stands on the map, in pixels. */
interface Listed {
  key: string;
  ids: number[];
  x: number;
  y: number;
  radius: number;
}

/**
 * The main map: one price pin per activity, coloured by vibe, and one round mark with their number for those
 * that stand too close together to tell apart. Zoomed out beyond a continent it hands over to the globe.
 */
export function ExploreMap({ activities, selectedId, hoverId, initialView, initialArea, covered, userPos, now, onSelect, onViewChange, world, worldNews = 0, initialGlobe, onGlobe, listId, ref }: ExploreMapProps) {
  const { config, money } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pins = useRef(new Map<number, Pin>());
  /** The marks of the groups, each under the ids of what it stands for. */
  const groups = useRef(new Map<string, GroupMark>());
  /** The zoom the marks were last made for: during a flight they are made anew each time it passes a whole zoom. */
  const madeFor = useRef<number | null>(null);
  /** The activity whose pin gets the keyboard as soon as it is on the map: one that was chosen from the list of a group. */
  const pinToFocus = useRef<number | null>(null);
  /** Until when the map is on its way in to a number that was pressed, by the clock of the page. */
  const flyingInUntil = useRef(0);
  /** The timer that gives the map its double click back a moment after a number was pressed. */
  const doubleClicks = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [listed, setListed] = useState<Listed | null>(null);
  const me = useRef<L.CircleMarker | null>(null);
  const handlers = useRef({ onSelect, onViewChange, covered, onGlobe });
  handlers.current = { onSelect, onViewChange, covered, onGlobe };

  /** The globe while it is there: how it came up, whether it is fading away over the flat map again, and which one it is, counted from the first. */
  const [globe, setGlobe] = useState<{ opening: GlobeOpening; leaving: boolean; nth: number; news: number } | null>(() => (initialGlobe ? { opening: { kind: 'back', view: initialGlobe }, leaving: false, nth: 0, news: worldNews } : null));
  /** The count of the world's news as it is now: a globe that comes up takes it from there. */
  const newsNow = useRef(worldNews);
  newsNow.current = worldNews;
  /** Whether the globe has the say: for what the map does by itself between two drawings of this component. */
  const globeUp = useRef(Boolean(initialGlobe));
  const globeHandle = useRef<GlobeHandle>(null);
  const globes = useRef(0);
  /** What the keyboard goes to in the flat map once the globe has let go of it. */
  const focusNext = useRef<GlobeFocus | null>(null);

  /** Which of the things the flat map and the globe both have the keyboard is on. */
  const focusInMap = (): GlobeFocus | null => {
    const on = document.activeElement;
    if (!on || !el.current?.contains(on)) return null;
    return on.classList.contains('leaflet-control-zoom-in') ? 'in' : on.classList.contains('leaflet-control-zoom-out') ? 'out' : 'map';
  };

  /** The globe takes over from the flat map. */
  const raiseGlobe = useRef((_opening: GlobeOpening) => {});
  raiseGlobe.current = (opening) => {
    if (globeUp.current || globeLost) return;
    globeUp.current = true;
    // What was picked on the flat map is not picked on the globe, and a list that was open over it is gone.
    handlers.current.onSelect(null);
    setListed(null);
    setGlobe({ opening: { ...opening, focus: opening.focus ?? focusInMap() }, leaving: false, nth: ++globes.current, news: newsNow.current });
    handlers.current.onGlobe?.(opening.kind === 'back' ? opening.view : globeViewOf(opening.from));
    void loadGlobe().catch(() => globeIsLost.current());
  };

  /** The globe cannot be had: the flat map shows every zoom again, as it did without one. */
  const globeIsLost = useRef(() => {});
  globeIsLost.current = () => {
    globeLost = true;
    map.current?.setMinZoom(0);
    if (!globeUp.current) return;
    globeUp.current = false;
    setGlobe(null);
    handlers.current.onGlobe?.(null);
  };

  /** The flat map takes over again: at once at a view, or at the view the globe had and from there on a flight down to what was pressed. */
  const lowerGlobe = useRef((_leave: GlobeLeave) => {});
  lowerGlobe.current = (leave) => {
    const m = map.current;
    if (!m || !globeUp.current) return;
    const floor = flatFrom(m.getSize().x, m.getSize().y);
    const start: [number, number] = [leave.flat.lat, leave.flat.lng];
    const then = leave.then;
    // Where the map goes on to: an activity from close up, or the closest view that holds all the places.
    let to: { center: L.LatLngExpression; zoom: number } | null = null;
    if (then && 'activity' in then) to = { center: [then.activity.lat, then.activity.lng], zoom: ONE_ACTIVITY_ZOOM };
    else if (then) {
      const box = boxAround(then.places);
      if (box) to = viewOfArea(m, box, handlers.current.covered?.(), floor);
    }
    globeUp.current = false;
    handlers.current.onGlobe?.(null);
    if (to && !calm()) {
      // The first view is only passed through: it is not reported, so that nothing is loaded for a continent the map is leaving again.
      passingThrough.current = true;
      m.setView(start, Math.max(floor, leave.flat.zoom), { animate: false });
      passingThrough.current = false;
      m.flyTo(to.center, to.zoom, { duration: DIVE_S });
    } else {
      m.setView(to?.center ?? start, to?.zoom ?? Math.max(floor, leave.flat.zoom), { animate: false });
    }
    focusNext.current = leave.focus;
    const nth = globes.current;
    setGlobe((now) => now && { ...now, leaving: true });
    setTimeout(() => setGlobe((now) => (now?.leaving && now.nth === nth ? null : now)), calm() ? 0 : GLOBE_FADES_MS);
    if (then && 'activity' in then) handlers.current.onSelect(then.activity.id);
  };
  /** The map is at a view it only passes through on its way elsewhere. */
  const passingThrough = useRef(false);

  /** The activity whose mark the keyboard is on: of a pin its own, of a group the first it stands for. */
  const underKeyboard = (): number | null => {
    const on = document.activeElement;
    if (!(on instanceof HTMLElement) || !el.current?.contains(on)) return null;
    return on.dataset.id ? Number(on.dataset.id) : on.dataset.ids ? Number(on.dataset.ids.split(' ')[0]) : null;
  };

  /** The map itself is giving the keyboard to a mark at this moment (see `handOver`). */
  const handing = useRef(false);
  /**
   * Give the keyboard to a mark without sliding the map to it. Leaflet slides the map until a mark that gets the
   * keyboard is in view, which is right for one the visitor comes to with Tab. Where the map itself hands the
   * keyboard on, from a mark that is gone to the one that stands for the same activity now, that slide would
   * stop the flight the map is on and leave it half-way: on its way to another city, say, with the keyboard
   * still on a pin of the city it left.
   */
  const handOver = (to: HTMLElement): void => {
    handing.current = true;
    to.focus({ preventScroll: true });
    handing.current = false;
  };

  /** The mark an activity is shown by: its own pin, or the mark of the group it stands in. */
  const markOf = (id: number): HTMLElement | null => {
    const pin = pins.current.get(id);
    if (pin?.shown) return pin.marker.getElement() ?? null;
    for (const mark of groups.current.values()) if (mark.group.ids.includes(id)) return mark.marker.getElement() ?? null;
    return null;
  };

  /** What a pin on the map is to the keyboard, to a screen reader and to the checks, which Leaflet does not write for it. */
  const name = (id: number, pin: Pin): void => {
    const node = pin.marker.getElement();
    // Said aloud, a pin is its activity and its price, whether the price is on show or the pin stands as a dot.
    node?.setAttribute('aria-label', pin.name);
    if (node) node.dataset.id = String(id);
  };

  /**
   * A group was pressed. The map flies in to the closest view that holds all of its places, where it falls apart
   * into smaller groups and single pins, and each of those can be pressed again. Places that no zoom parts (the
   * same address, or a few metres between them) are offered as a list instead, so that a press always leads somewhere.
   */
  const pressGroup = useRef((_key: string) => {});
  pressGroup.current = (key) => {
    const m = map.current;
    const mark = groups.current.get(key);
    if (!m || !mark) return;
    // While the map is on its way in, the marks change under the pointer: another press would land on whichever
    // number stands there at that moment and send the map off after it.
    const pressed = performance.now();
    if (pressed < flyingInUntil.current) return;
    // A double click on a number is one press of it. For that long the map does not zoom a step about the pointer
    // on top of it, as it does for a double click anywhere else: that would stop the flight the press began.
    m.doubleClickZoom.disable();
    clearTimeout(doubleClicks.current);
    doubleClicks.current = setTimeout(() => map.current?.doubleClickZoom.enable(), DOUBLE_PRESS_MS);
    if (mark.asList) {
      // A second press on the same mark puts the list away again.
      const at = m.latLngToContainerPoint(mark.marker.getLatLng());
      setListed((open) => (open?.key === key ? null : { key, ids: mark.group.ids, x: at.x, y: at.y, radius: groupRadius(mark.group.ids.length) }));
      return;
    }
    const ids = mark.group.ids;
    const box = boxAround(activities.filter((a) => ids.includes(a.id)));
    if (!box) return;
    const closest = Math.min(CLOSEST, m.getMaxZoom());
    const from = Math.round(m.getZoom());
    /** Whether the map would still show all of them under one mark at a zoom. */
    const together = (zoom: number): boolean => marksOnMap(activities, zoom, selectedId).groups.some((group) => ids.every((id) => group.ids.includes(id)));
    // One step closer at the least, also where the bars leave no room to fit anything into. And closer still while that view would leave them all under one mark.
    let to = viewOfArea(m, box, handlers.current.covered?.(), Math.min(closest, from + 1), closest);
    while (to.zoom < closest && together(to.zoom)) to = viewOfArea(m, box, handlers.current.covered?.(), to.zoom + 1, closest);
    if (calm()) {
      m.setView(to.center, to.zoom, { animate: false });
      return;
    }
    const seconds = Math.min(FLY_IN_S.most, Math.max(FLY_IN_S.least, (to.zoom - from) * FLY_IN_S.step + 0.3));
    flyingInUntil.current = pressed + seconds * 1000;
    m.flyTo(to.center, to.zoom, { duration: seconds });
  };

  /**
   * Make the marks for the zoom the map is at: put the pins of the activities that stand by themselves on the
   * map, take those that stand in a group off it, and give every group its round mark. This runs when the
   * activities, the selection or the zoom have changed, and each time a flight passes a whole zoom, not while
   * the map slides: sliding it shifts all marks alike. A mark the keyboard is on hands it to the mark that
   * stands for the same activity afterwards.
   */
  const gather = useRef(() => {});
  gather.current = () => {
    const m = map.current;
    if (!m) return;
    const zoom = Math.round(m.getZoom());
    madeFor.current = zoom;
    const marks = marksOnMap(activities, zoom, selectedId);
    const byId = new Map(activities.map((a) => [a.id, a]));
    const held = underKeyboard();
    const single = new Set(marks.single);
    for (const [id, pin] of pins.current) {
      if (single.has(id) === pin.shown) continue;
      pin.shown = !pin.shown;
      if (pin.shown) {
        pin.marker.addTo(m);
        name(id, pin);
      } else pin.marker.remove();
    }
    const closest = Math.min(CLOSEST, m.getMaxZoom());
    const rule = { apart: pinsApart() };
    const kept = new Set<string>();
    for (const group of marks.groups) {
      const key = [...group.ids].sort((a, b) => a - b).join(' ');
      kept.add(key);
      const members = group.ids.map((id) => byId.get(id)!);
      const { icon, html } = groupIcon(members);
      // Places that even the closest zoom leaves under one mark are chosen from a list. So is whatever shares a mark at that zoom: there is no flying in from there.
      const asList = zoom >= closest || underOneMark(members, closest, rule);
      let mark = groups.current.get(key);
      if (mark) {
        mark.marker.setLatLng([group.lat, group.lng]);
        if (mark.html !== html) mark.marker.setIcon(icon);
        Object.assign(mark, { group, html, asList });
      } else {
        const marker = L.marker([group.lat, group.lng], { icon, riseOnHover: true });
        marker.on('click', (e) => {
          // The second half of a double click is no press of its own: it would put away the list the first half opened.
          if ((e as L.LeafletMouseEvent).originalEvent.detail > 1) return;
          pressGroup.current(key);
        });
        marker.on('keypress', (e) => {
          const event = (e as L.LeafletKeyboardEvent).originalEvent;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          // The space bar would scroll the page as well.
          event.preventDefault();
          // A key that is held down is one press, not one for every time it repeats.
          if (!event.repeat) pressGroup.current(key);
        });
        marker.addTo(m);
        groups.current.set(key, (mark = { key, marker, group, html, asList }));
      }
      const node = mark.marker.getElement();
      if (node) {
        const said = groupName(members.length, asList);
        node.setAttribute('aria-label', said);
        node.title = said;
        node.dataset.ids = group.ids.join(' ');
        if (asList) node.setAttribute('aria-haspopup', 'dialog');
        else for (const told of ['aria-haspopup', 'aria-expanded']) node.removeAttribute(told);
      }
    }
    for (const [key, mark] of groups.current) {
      if (kept.has(key)) continue;
      mark.marker.remove();
      groups.current.delete(key);
    }
    // The list of a group that is no longer on the map is put away.
    setListed((open) => (open && !groups.current.get(open.key)?.asList ? null : open));
    // The keyboard goes to the pin that was chosen from a list, or stays with the activity it was on.
    const wanted = pinToFocus.current ?? held;
    if (wanted !== null && (pinToFocus.current !== null || !el.current?.contains(document.activeElement))) {
      const to = markOf(wanted);
      if (to) {
        handOver(to);
        pinToFocus.current = null;
      }
    }
    dress.current();
  };

  /**
   * Mark the selected and the hovered pin, and decide which pins show their price and which stand as dots: the
   * selected one gets its room first, then the featured ones, then the rest, oldest first. No price lies on the
   * mark of a group. This runs when the marks have been made anew or another card of the list is pointed at,
   * not while the map moves.
   */
  const dress = useRef(() => {});
  dress.current = () => {
    const zoom = madeFor.current;
    if (!map.current || zoom === null) return;
    const rank = (a: ActivitySummary) => (a.id === selectedId ? 0 : a.featured ? 1 : 2);
    const shown = activities.filter((a) => pins.current.get(a.id)?.shown).sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    // Where everything stands at the zoom the marks were made for, which in the middle of a flight is not the zoom of this moment.
    const marks = [...groups.current.values()];
    const discs = marks.map((mark) => ({ ...pointAt(mark.group, zoom), radius: groupRadius(mark.group.ids.length) }));
    const spots = shown.map((a) => {
      const at = pointAt(a, zoom);
      const label = pins.current.get(a.id)!.marker.getElement()?.firstElementChild as HTMLElement | null | undefined;
      const chosen = a.id === selectedId;
      // The selected pin may stand on the mark of a group: on the one it was chosen from, at the same address. Its price is raised to the rim of that mark, so the number under it can still be read.
      const lift = chosen ? Math.max(0, ...discs.filter((disc) => Math.hypot(disc.x - at.x, disc.y - at.y) < disc.radius + PIN_ON_GROUP).map((disc) => at.y - (disc.y - disc.radius) + 2)) : 0;
      return { id: a.id, x: at.x, y: at.y, width: label?.offsetWidth ?? 0, height: label?.offsetHeight ?? 0, chosen, lift };
    });
    const dots = pinsAsDots(
      spots,
      discs.map((disc) => ({ left: disc.x - disc.radius, top: disc.y - disc.radius, right: disc.x + disc.radius, bottom: disc.y + disc.radius })),
    );
    // Dots and groups that stand close together share the room between them: each takes a press half-way to the next and no further.
    const round = spots.filter((spot) => dots.has(spot.id));
    const reach = pressReach([...round.map((spot) => ({ x: spot.x, y: spot.y, radius: DOT_RADIUS })), ...discs]);
    const reachOf = new Map(round.map((spot, i) => [spot.id, reach[i]]));
    shown.forEach((a) => {
      const marker = pins.current.get(a.id)!.marker;
      const node = marker.getElement();
      node?.classList.toggle('is-selected', a.id === selectedId);
      node?.classList.toggle('is-hover', a.id === hoverId);
      node?.classList.toggle('is-mini', dots.has(a.id));
      // A dot goes below every price, so that the room around it that takes a press does not take one meant for a price.
      marker.setZIndexOffset(a.id === selectedId ? 2000 : a.id === hoverId ? 1500 : dots.has(a.id) ? DOTS_BELOW : a.featured ? 500 : 0);
      const near = reachOf.get(a.id);
      if (near !== undefined && Number.isFinite(near)) node?.style.setProperty('--near', `${near}px`);
      else node?.style.removeProperty('--near');
    });
    spots.forEach((spot) => {
      const node = pins.current.get(spot.id)!.marker.getElement();
      if (spot.lift > 0) node?.style.setProperty('--lift', `${Math.round(spot.lift)}px`);
      else node?.style.removeProperty('--lift');
    });
    marks.forEach((mark, i) => {
      const node = mark.marker.getElement();
      // A card of the list that is pointed at lights up the group its activity stands in.
      node?.classList.toggle('is-hover', hoverId !== null && mark.group.ids.includes(hoverId));
      // The mark whose list is open stays lit for as long as it is, and says so.
      node?.classList.toggle('is-open', listed?.key === mark.key);
      if (mark.asList) node?.setAttribute('aria-expanded', String(listed?.key === mark.key));
      const near = reach[round.length + i];
      // How far beyond its rim the mark takes a press.
      if (Number.isFinite(near)) node?.style.setProperty('--more', `${near - discs[i].radius}px`);
      else node?.style.removeProperty('--more');
    });
  };

  useEffect(() => {
    const m = baseMap(el.current!, initialView, config.tileUrl, config.tileAttribution);
    map.current = m;
    // Leaflet's slide to a mark that gets the keyboard, left out where the map hands the keyboard on by itself (see `handOver`).
    const slideInside = m.panInside;
    m.panInside = (...where) => (handing.current ? m : slideInside.apply(m, where));
    if (initialArea) {
      const first = viewOfArea(m, initialArea, handlers.current.covered?.());
      m.setView(first.center, first.zoom, { animate: false });
    }
    const report = () => {
      const c = m.getCenter();
      const b = m.getBounds();
      handlers.current.onViewChange({ lat: c.lat, lng: c.lng, zoom: m.getZoom() }, { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() });
    };
    // While the globe is up the flat map underneath is nobody's view, and neither is one it only passes through.
    m.on('moveend', () => {
      if (!globeUp.current && !passingThrough.current) report();
    });
    m.on('click', () => handlers.current.onSelect(null));
    report();

    // ---- The hand-over to the globe ----
    // The flat map shows the zooms from `floor()` on. It may go one zoom further out, and every way of zooming it
    // out ends there: the wheel, two fingers, the keys, the buttons, Shift and a double click. Whatever takes it
    // below the floor is the cue for the globe, which carries the movement on at the same centre and scale.
    const floor = () => flatFrom(m.getSize().x, m.getSize().y);
    const flatNow = (): FlatView => ({ lat: m.getCenter().lat, lng: m.getCenter().lng, zoom: m.getZoom() });
    m.setMinZoom(floor() - 1);
    /** Where two fingers have the map just now. They take it to any zoom in between two steps; when they let go, Leaflet rounds that to a step. */
    let pinched: FlatView | null = null;
    /** A zoom or a flight is under way: where it is at this moment says nothing about where it will end. */
    let zooming = false;
    m.on('zoomstart', () => (zooming = true));
    m.on('zoom', (event) => {
      if ((event as { pinch?: boolean }).pinch) pinched = flatNow();
    });
    m.on('zoomanim', (event) => {
      const pinch = pinched;
      pinched = null;
      if (globeUp.current || event.zoom >= floor()) return;
      // The fingers let go below the floor: the globe stays where they left the map.
      if (pinch) return raiseGlobe.current({ kind: 'handover', from: pinch, about: null, settle: 'stay' });
      // A zoom step has just begun, about the pointer or the middle of the map. The globe takes it over about the same point.
      const from = flatNow();
      const scale = m.getZoomScale(event.zoom, from.zoom);
      const shift = m.latLngToContainerPoint(event.center).subtract(m.getSize().divideBy(2));
      const about = scale !== 1 ? shift.divideBy(1 - 1 / scale) : null;
      raiseGlobe.current({ kind: 'handover', from, about: about && (about.x || about.y) ? { x: about.x, y: about.y } : null, settle: 'step' });
    });
    // A zoom that was not animated, or a map that has just become too large for the zoom it is at, is below the floor without warning.
    const belowFloor = () => {
      if (globeLost || zooming) return;
      pinched = null;
      if (m.getMinZoom() !== floor() - 1) m.setMinZoom(floor() - 1);
      if (!globeUp.current && m.getZoom() < floor()) raiseGlobe.current({ kind: 'handover', from: flatNow(), about: null, settle: 'stay' });
    };
    m.on('zoomend', () => {
      zooming = false;
      belowFloor();
    });
    m.on('resize', belowFloor);
    belowFloor();
    // The globe is fetched ahead of time, so that the first zoom out does not have to wait for it.
    const ahead = setTimeout(() => void loadGlobe().catch(() => globeIsLost.current()), 1500);
    // Closer up places stand further apart and there is room for more prices, further out for fewer. A price is also as wide as its letters, which change once the font has arrived.
    const again = () => gather.current();
    // A flight or two fingers pass through many zooms before they end: the marks are made anew at each whole one they pass, so a group
    // falls apart on the way in and not all at once on arrival. A zoom that ends where the marks were made for needs nothing more.
    m.on('zoom zoomend', () => {
      if (Math.round(m.getZoom()) !== madeFor.current) again();
    });
    // The list of a group stands beside its mark: once the map moves it would stand beside nothing.
    m.on('movestart zoomstart', () => setListed(null));
    document.fonts?.addEventListener('loadingdone', again);
    const unwatch = watchSize(el.current!, m);
    return () => {
      clearTimeout(ahead);
      clearTimeout(doubleClicks.current);
      unwatch();
      document.fonts?.removeEventListener('loadingdone', again);
      takeDown(m);
      map.current = null;
      pins.current.clear();
      groups.current.clear();
      me.current = null;
    };
    // The map is created once; later view changes go through the imperative handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flyTo: (pos, zoom) => {
        const m = map.current;
        if (!m) return;
        // From the globe there is no flight across the flat map to make: the flat map is simply there.
        if (globeUp.current) lowerGlobe.current({ flat: { ...pos, zoom: zoom ?? 14 }, focus: null });
        else m.flyTo([pos.lat, pos.lng], zoom ?? Math.max(m.getZoom(), 14), { duration: 0.8 });
      },
      showArea: (area) => {
        const m = map.current;
        if (!m) return;
        // The map hears of a new size a moment after its container has it. What covers it is measured now, so its size has to be of now too.
        m.invalidateSize();
        const to = viewOfArea(m, area, handlers.current.covered?.());
        if (globeUp.current) lowerGlobe.current({ flat: { lat: to.center.lat, lng: to.center.lng, zoom: to.zoom }, focus: null });
        else m.flyTo(to.center, to.zoom, { duration: 0.8 });
      },
      fit: (points) => {
        const m = map.current;
        if (!points.length || !m) return;
        const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number]));
        const padding = L.point(120, 120);
        const size = m.getSize();
        // Further apart than the flat map shows at its furthest: that is a view for the globe, turned to the middle of them.
        if (!globeLost && m.getBoundsZoom(bounds, false, padding) < flatFrom(size.x, size.y)) {
          // The middle of places all over a ball is the point that faces most of them.
          const middle = joinSpots(points.map((p, id) => ({ ...p, id })), Math.PI)[0];
          if (globeUp.current) globeHandle.current?.showWhole(middle);
          else raiseGlobe.current({ kind: 'whole', from: { lat: m.getCenter().lat, lng: m.getCenter().lng, zoom: m.getZoom() }, centre: middle });
          return;
        }
        if (globeUp.current) {
          const zoom = Math.min(15, m.getBoundsZoom(bounds, false, padding));
          lowerGlobe.current({ flat: { lat: bounds.getCenter().lat, lng: bounds.getCenter().lng, zoom }, focus: null });
        } else m.fitBounds(bounds, { padding: [60, 60], maxZoom: 15 });
      },
      center: () => {
        const c = (globeUp.current && globeHandle.current?.view()) || map.current!.getCenter();
        return { lat: c.lat, lng: c.lng };
      },
      showWorld: ({ focus = false } = {}) => {
        const m = map.current;
        if (!m) return;
        if (globeUp.current) globeHandle.current?.showWhole(undefined, focus);
        else raiseGlobe.current({ kind: 'whole', from: { lat: m.getCenter().lat, lng: m.getCenter().lng, zoom: m.getZoom() }, focus: focus ? 'map' : undefined });
      },
    }),
    [],
  );

  // The keyboard follows the hand-over back: once the flat map can take it again, it goes to what it was on in the globe.
  const underGlobe = Boolean(globe && !globe.leaving);
  useLayoutEffect(() => {
    // Leaflet keeps its own classes on this element, so the one for the globe is added beside them and never written over them.
    el.current?.classList.toggle('is-under-globe', underGlobe);
    const focus = focusNext.current;
    focusNext.current = null;
    if (underGlobe || !focus) return;
    (focus === 'map' ? el.current : el.current?.querySelector<HTMLElement>(focus === 'in' ? '.leaflet-control-zoom-in' : '.leaflet-control-zoom-out'))?.focus({ preventScroll: true });
  }, [underGlobe]);

  // Make, update and drop the pins as the list of activities changes. Which of them are on the map is settled right after (see `gather`).
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<number>();
    for (const a of activities) {
      seen.add(a.id);
      const price = a.priceCents === 0 ? 'Free' : money(a.priceCents, a.currency);
      const html = pinHtml(a, price, now);
      const pin = pins.current.get(a.id);
      if (pin) {
        pin.marker.setLatLng([a.lat, a.lng]);
        pin.name = `${a.title}, ${price}`;
        if (pin.html !== html) {
          // The pin is drawn anew; if the keyboard was on it, it stays there.
          const held = pin.shown && pin.marker.getElement() === document.activeElement;
          pin.marker.setIcon(pinIcon(html));
          pin.html = html;
          const node = pin.marker.getElement();
          if (held && node) handOver(node);
        }
        if (pin.shown) name(a.id, pin);
      } else {
        // A pin pointed at comes to the front of all others, the selected one included: as a dot it has just grown into a price.
        const marker = L.marker([a.lat, a.lng], { icon: pinIcon(html), title: a.title, alt: a.title, riseOnHover: true, riseOffset: 2 * -DOTS_BELOW });
        // A pin that passes under the pointer while the map flies in to a number is not what a press there is meant for.
        const press = () => performance.now() >= flyingInUntil.current && handlers.current.onSelect(a.id);
        marker.on('click', press);
        marker.on('keypress', (e) => {
          const event = (e as L.LeafletKeyboardEvent).originalEvent;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          // A pin is a button like the number of a group: the space bar presses it too, and scrolls nothing. A key that is held down is one press.
          event.preventDefault();
          if (!event.repeat) press();
        });
        pins.current.set(a.id, { marker, html, name: `${a.title}, ${price}`, shown: false });
      }
    }
    for (const [id, pin] of pins.current) {
      if (!seen.has(id)) {
        pin.marker.remove();
        pins.current.delete(id);
      }
    }
  }, [activities, money, now]);

  // Settle which activities stand by themselves and which in a group, then highlight the selected pin and settle which pins are dots. Runs after the effect above, which may have rebuilt the elements.
  useEffect(() => gather.current(), [activities, money, selectedId, now]);
  // Pointing at another card of the list, or opening the list of a group, changes which mark is lit and nothing about where the marks are.
  useEffect(() => dress.current(), [hoverId, listed]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    me.current?.remove();
    me.current = userPos ? L.circleMarker([userPos.lat, userPos.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f6fed', fillOpacity: 1, interactive: false }).addTo(m) : null;
  }, [userPos]);

  const offered = listed ? activities.filter((a) => listed.ids.includes(a.id)) : [];
  return (
    <>
      <div ref={el} className="map-canvas" aria-label="Map of activities" inert={underGlobe} />
      {listed && offered.length > 0 && (
        <PinList
          activities={offered}
          at={listed}
          now={now}
          onChoose={(id) => {
            setListed(null);
            // Choosing from the list is pressing that pin: it is selected, and the keyboard is on it.
            pinToFocus.current = id;
            handlers.current.onSelect(id);
          }}
          onClose={() => setListed(null)}
        />
      )}
      {globe && (
        <Suspense fallback={null}>
          <Globe
            key={globe.nth}
            ref={globeHandle}
            activities={world ?? []}
            hoverId={hoverId}
            opening={globe.opening}
            leaving={globe.leaving}
            listId={listId}
            news={worldNews}
            newsSeen={globe.news}
            covered={() => handlers.current.covered?.() ?? []}
            onLeave={(leave) => lowerGlobe.current(leave)}
            onRest={(view) => globeUp.current && handlers.current.onGlobe?.(view)}
          />
        </Suspense>
      )}
    </>
  );
}

interface PinListProps {
  activities: ActivitySummary[];
  /** Where the mark of the group stands on the map and how far it reaches, in pixels. */
  at: { x: number; y: number; radius: number };
  now: number;
  onChoose: (id: number) => void;
  onClose: () => void;
}

/** One line of the list: what it is, when, and what it costs. */
function PinListItems({ activities, now, onChoose }: Pick<PinListProps, 'activities' | 'now' | 'onChoose'>) {
  const { money } = useApp();
  return (
    <ul className="pin-list__items">
      {activities.map((a) => {
        const when = whenLine(a, now);
        return (
          <li key={a.id}>
            <button type="button" className="pin-list__item" data-id={a.id} onClick={() => onChoose(a.id)}>
              <span className={`pin-list__icon pin-list__icon--${a.vibe}`} aria-hidden>
                <CategoryGlyph id={a.category} size={15} />
              </span>
              <span className="pin-list__what">
                <strong>{a.title}</strong>
                <span>{when.text}</span>
              </span>
              <span className="pin-list__price">{a.priceCents === 0 ? 'Free' : money(a.priceCents, a.currency)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The activities of a group that no zoom can part, to choose one from: a small card beside the mark on a wide
 * screen, a sheet from the bottom on a phone, where a card beside the mark would lie under the bars. Either way
 * it is a dialog: it takes the keyboard, Escape puts it away, and the keyboard goes back to the mark.
 */
function PinList(props: PinListProps) {
  const title = `${props.activities.length} activities at this spot`;
  const [asSheet] = useState(() => window.innerWidth <= PHONE_BELOW);
  if (asSheet) {
    return (
      <Modal title={title} onClose={props.onClose}>
        <PinListItems {...props} />
      </Modal>
    );
  }
  return <PinListCard {...props} title={title} />;
}

function PinListCard({ activities, at, now, onChoose, onClose, title }: PinListProps & { title: string }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialog(panel, onClose);
  const close = useRef(onClose);
  close.current = onClose;

  // The card stands above its mark, or below where there is no room above, and never runs off the map.
  useLayoutEffect(() => {
    const card = panel.current;
    const box = card?.parentElement;
    if (!card || !box) return;
    const [wide, high] = [card.offsetWidth, card.offsetHeight];
    const x = Math.min(Math.max(at.x - wide / 2, 10), Math.max(10, box.clientWidth - wide - 10));
    const above = at.y - at.radius - 10 - high;
    const below = at.y + at.radius + 10;
    const y = above >= 10 || below + high > box.clientHeight - 10 ? Math.max(10, above) : below;
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    card.dataset.side = y < at.y ? 'above' : 'below';
  }, [at.x, at.y, at.radius, activities.length]);

  // A press anywhere else puts it away. Not one on a mark of a group: that has its own say, and a press on the mark of this list closes it there.
  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      const on = e.target as Element | null;
      if (panel.current?.contains(on) || on?.closest?.('.pin-group')) return;
      close.current();
    };
    document.addEventListener('pointerdown', onPress, true);
    return () => document.removeEventListener('pointerdown', onPress, true);
  }, []);

  return (
    <div ref={panel} className="pin-list" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <h2>{title}</h2>
      <PinListItems activities={activities} now={now} onChoose={onChoose} />
    </div>
  );
}

interface PinMapProps {
  pos: LatLng | null;
  /** Draw a soft circle instead of a pin: the exact spot is hidden. */
  approximate?: boolean;
  /** When given, the map is a picker: click or drag to choose the spot. */
  onPick?: (pos: LatLng) => void;
  className?: string;
}

const dotIcon = L.divIcon({ className: 'pin-anchor', html: '<div class="pin-dot"></div>', iconSize: [0, 0] });

/** How far one press of an arrow key moves the pin, in screen pixels. */
const NUDGES: Record<string, [number, number] | undefined> = { ArrowUp: [0, -8], ArrowDown: [0, 8], ArrowLeft: [-8, 0], ArrowRight: [8, 0] };

/** A small map with a single spot on it — used to show where an activity is, and to pick where a new one will be. */
export function PinMap({ pos, approximate, onPick, className }: PinMapProps) {
  const { config } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.Layer | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const editable = Boolean(onPick);

  useEffect(() => {
    const start = pos ?? config.mapCenter;
    const m = baseMap(el.current!, { lat: start.lat, lng: start.lng, zoom: pos ? 15 : config.mapCenter.zoom }, config.tileUrl, config.tileAttribution, true);
    if (!editable) m.scrollWheelZoom.disable();
    map.current = m;
    m.on('click', (e) => pick.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    // Without a mouse: the arrow keys move the map (Leaflet does that), Enter or Space drops the pin in its middle.
    const onKey = (e: KeyboardEvent) => {
      if (!pick.current || e.target !== el.current || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      const c = m.getCenter();
      pick.current({ lat: c.lat, lng: c.lng });
    };
    const box = el.current!;
    box.addEventListener('keydown', onKey);
    const unwatch = watchSize(box, m);
    return () => {
      unwatch();
      box.removeEventListener('keydown', onKey);
      takeDown(m);
      map.current = null;
      layer.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    // The pin is drawn anew for each position; if the keyboard was on it, it stays there.
    const hadFocus = layer.current instanceof L.Marker && layer.current.getElement() === document.activeElement;
    layer.current?.remove();
    layer.current = null;
    if (!pos) return;
    if (approximate) {
      layer.current = L.circle([pos.lat, pos.lng], { radius: 450, color: '#0a1650', weight: 1.5, dashArray: '6 6', fillColor: '#93d2ff', fillOpacity: 0.3, interactive: false }).addTo(m);
    } else {
      const marker = L.marker([pos.lat, pos.lng], { icon: dotIcon, draggable: editable, keyboard: editable });
      const report = () => {
        const p = marker.getLatLng();
        pick.current?.({ lat: p.lat, lng: p.lng });
      };
      marker.on('dragend', report);
      layer.current = marker.addTo(m);
      const dot = marker.getElement();
      if (editable && dot) {
        // The arrow keys nudge the pin a few pixels at a time; the new spot counts once the key is let go, like the end of a drag.
        dot.setAttribute('aria-label', 'The pin. Move it with the arrow keys.');
        let moved = false;
        dot.addEventListener('keydown', (e) => {
          const by = NUDGES[e.key];
          if (!by) return;
          e.preventDefault();
          e.stopPropagation();
          marker.setLatLng(m.containerPointToLatLng(m.latLngToContainerPoint(marker.getLatLng()).add(by)));
          moved = true;
        });
        dot.addEventListener('keyup', () => {
          if (moved) report();
          moved = false;
        });
        if (hadFocus) dot.focus();
      }
    }
    if (!m.getBounds().pad(-0.2).contains([pos.lat, pos.lng])) m.setView([pos.lat, pos.lng], Math.max(m.getZoom(), 15));
  }, [pos?.lat, pos?.lng, approximate, editable]);

  // "is-pickable" switches on the hint about the keys, which must not promise a pin where the place can no longer be changed.
  return (
    <div
      ref={el}
      className={`map-canvas ${className ?? ''}${editable ? ' is-pickable' : ''}`}
      aria-label={editable ? 'Click the map to place your activity. With a keyboard: move the map with the arrow keys, then press Enter to drop the pin in the middle.' : 'Location'}
    />
  );
}
