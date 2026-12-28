import { lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import L from 'leaflet';
import { categoryGlyphMarkup } from './glyphs';
import type { GlobeFocus, GlobeHandle, GlobeLeave, GlobeOpening } from './Globe';
import type { ActivitySummary, MapArea } from '../../shared/types';
import { useApp } from '../app-context';
import { addBaseLayer } from '../lib/base-layer';
import { phaseOf, type LatLng } from '../lib/format';
import { boxAround, flatFrom, globeViewOf, joinSpots, type FlatView, type GlobeView } from '../lib/globe-math';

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
/** How far the dot a pin can shrink to reaches from that point (styles.css). */
const DOT_REACH = 9;
/** How many pixels two pins may reach into each other before one of them has to give way. */
const PIN_OVERLAP = 4;
/** A dot takes a press this far from its middle at the least, unless that is where the next dot has its own middle. */
const DOT_PRESS = 12;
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
 * unless the caller names another zoom as the `furthest` to go.
 */
function viewOfArea(m: L.Map, area: MapArea, covered: Covered[] = [], furthest = STREETS_FROM): { center: L.LatLng; zoom: number } {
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
  const zoom = Math.min(CITY_ZOOM, Math.max(furthest, fits));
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
 * label unless that would lie on a label already placed or on the dot of another pin. One that is `chosen`
 * (the selected one) keeps it whatever happens, grown as it is drawn then.
 */
function pinsAsDots(pins: ReadonlyArray<{ id: number; x: number; y: number; width: number; height: number; chosen: boolean }>): Set<number> {
  const labels = pins.map((p): Box => {
    const grown = p.chosen ? PIN_GROWN : 1;
    return { left: p.x - (p.width / 2) * grown, top: p.y - (PIN_LIFT + p.height) * grown, right: p.x + (p.width / 2) * grown, bottom: p.y - PIN_LIFT * grown };
  });
  const dots = pins.map((p): Box => ({ left: p.x - DOT_REACH, top: p.y - DOT_REACH, right: p.x + DOT_REACH, bottom: p.y + DOT_REACH }));
  // Nobody has a label to begin with, and a pin makes way for every dot there still is. Some of those dots turn
  // into labels further down the line and leave room behind them: go round again until nobody gets a label back.
  const labelled = pins.map(() => false);
  for (let more = true; more; ) {
    more = false;
    pins.forEach((pin, i) => {
      if (labelled[i]) return;
      labelled[i] = pin.chosen || !pins.some((_, j) => j !== i && reachInto(labels[i], labelled[j] ? labels[j] : dots[j]));
      more ||= labelled[i];
    });
  }
  return new Set(pins.filter((_, i) => !labelled[i]).map((pin) => pin.id));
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

/** The main map: one price pin per activity, coloured by vibe. Zoomed out beyond a continent it hands over to the globe. */
export function ExploreMap({ activities, selectedId, hoverId, initialView, initialArea, covered, userPos, now, onSelect, onViewChange, world, worldNews = 0, initialGlobe, onGlobe, listId, ref }: ExploreMapProps) {
  const { config, money } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pins = useRef(new Map<number, { marker: L.Marker; html: string }>());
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
    // What was picked on the flat map is not picked on the globe.
    handlers.current.onSelect(null);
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

  /**
   * Mark the selected and the hovered pin, and decide which pins show their price and which stand as dots: the
   * selected one gets its room first, then the featured ones, then the rest, oldest first. This runs when the
   * pins, the selection or the zoom have changed, not while the map moves: sliding the map shifts all pins alike.
   */
  const dress = useRef(() => {});
  dress.current = () => {
    const m = map.current;
    if (!m) return;
    const rank = (a: ActivitySummary) => (a.id === selectedId ? 0 : a.featured ? 1 : 2);
    const shown = activities.filter((a) => pins.current.has(a.id)).sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    const spots = shown.map((a) => {
      const marker = pins.current.get(a.id)!.marker;
      const at = m.latLngToLayerPoint(marker.getLatLng());
      const label = marker.getElement()?.firstElementChild as HTMLElement | null | undefined;
      return { id: a.id, x: at.x, y: at.y, width: label?.offsetWidth ?? 0, height: label?.offsetHeight ?? 0, chosen: a.id === selectedId };
    });
    const dots = pinsAsDots(spots);
    const dotSpots = spots.filter((spot) => dots.has(spot.id));
    shown.forEach((a, i) => {
      const marker = pins.current.get(a.id)!.marker;
      const node = marker.getElement();
      node?.classList.toggle('is-selected', a.id === selectedId);
      node?.classList.toggle('is-hover', a.id === hoverId);
      node?.classList.toggle('is-mini', dots.has(a.id));
      // A dot goes below every price, so that the room around it that takes a press does not take one meant for a price.
      marker.setZIndexOffset(a.id === selectedId ? 2000 : a.id === hoverId ? 1500 : dots.has(a.id) ? DOTS_BELOW : a.featured ? 500 : 0);
      // Dots that stand close together share the room between them, and none takes a press as far as the middle of the
      // next one: whoever presses there means that one. Two pixels short of it, as the browser counts a touched edge as a hit.
      const next = dots.has(a.id) ? Math.min(...dotSpots.filter((other) => other.id !== a.id).map((other) => Math.hypot(other.x - spots[i].x, other.y - spots[i].y))) : Infinity;
      if (Number.isFinite(next)) node?.style.setProperty('--near', `${Math.min(Math.max(DOT_PRESS, Math.floor(next / 2)), Math.max(DOT_REACH, Math.floor(next) - 2))}px`);
      else node?.style.removeProperty('--near');
    });
  };

  useEffect(() => {
    const m = baseMap(el.current!, initialView, config.tileUrl, config.tileAttribution);
    map.current = m;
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
    // Closer up there is room for more prices, further out for fewer. A price is also as wide as its letters, which change once the font has arrived.
    const again = () => dress.current();
    m.on('zoomend', again);
    document.fonts?.addEventListener('loadingdone', again);
    const unwatch = watchSize(el.current!, m);
    return () => {
      clearTimeout(ahead);
      unwatch();
      document.fonts?.removeEventListener('loadingdone', again);
      takeDown(m);
      map.current = null;
      pins.current.clear();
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

  // Add, update and remove pins as the list of activities changes.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<number>();
    for (const a of activities) {
      seen.add(a.id);
      const price = a.priceCents === 0 ? 'Free' : money(a.priceCents, a.currency);
      const html = pinHtml(a, price, now);
      let pin = pins.current.get(a.id);
      if (pin) {
        pin.marker.setLatLng([a.lat, a.lng]);
        if (pin.html !== html) {
          pin.marker.setIcon(pinIcon(html));
          pin.html = html;
        }
      } else {
        // A pin pointed at comes to the front of all others, the selected one included: as a dot it has just grown into a price.
        const marker = L.marker([a.lat, a.lng], { icon: pinIcon(html), title: a.title, alt: a.title, riseOnHover: true, riseOffset: 2 * -DOTS_BELOW });
        marker.on('click', () => handlers.current.onSelect(a.id));
        marker.on('keypress', (e) => {
          if ((e as L.LeafletKeyboardEvent).originalEvent.key === 'Enter') handlers.current.onSelect(a.id);
        });
        marker.addTo(m);
        pins.current.set(a.id, (pin = { marker, html }));
      }
      // Said aloud, a pin is its activity and its price, whether the price is on show or the pin stands as a dot.
      pin.marker.getElement()?.setAttribute('aria-label', `${a.title}, ${price}`);
    }
    for (const [id, pin] of pins.current) {
      if (!seen.has(id)) {
        pin.marker.remove();
        pins.current.delete(id);
      }
    }
  }, [activities, money, now]);

  // Highlight the selected / hovered pin and settle which pins are dots. Runs after the effect above, which may have rebuilt the elements.
  useEffect(() => dress.current(), [activities, money, selectedId, hoverId, now]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    me.current?.remove();
    me.current = userPos ? L.circleMarker([userPos.lat, userPos.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f6fed', fillOpacity: 1, interactive: false }).addTo(m) : null;
  }, [userPos]);

  return (
    <>
      <div ref={el} className="map-canvas" aria-label="Map of activities" inert={underGlobe} />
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
