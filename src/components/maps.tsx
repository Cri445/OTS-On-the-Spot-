import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import L from 'leaflet';
import { categoryGlyphMarkup } from './glyphs';
import type { ActivitySummary, MapArea } from '../../shared/types';
import { useApp } from '../app-context';
import { phaseOf, type LatLng } from '../lib/format';
import { offlineLayer } from '../lib/offline-map';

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
  fit(points: LatLng[]): void;
  center(): LatLng;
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

/**
 * The view that shows a stretch of map, with room for the pins on it, in a part of the map nothing lies over:
 * the closest one at which all of it fits. Where no zoom with streets fits, the furthest one with streets it is.
 */
function viewOfArea(m: L.Map, area: MapArea, covered: Covered[] = []): { center: L.LatLng; zoom: number } {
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
  const zoom = Math.min(CITY_ZOOM, Math.max(STREETS_FROM, fits));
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
 * Real map tiles, or the offline map that ships with the app: when the app is
 * set to use it (TILE_URL=offline; "sketch" is its older name), or when the
 * tile server cannot be reached at all (no network, or one that blocks it).
 * One stray failure after tiles have been loading changes nothing.
 */
function addBaseLayer(map: L.Map, tileUrl: string, attribution: string): void {
  if (tileUrl === 'offline' || tileUrl === 'sketch') {
    offlineLayer().addTo(map);
    return;
  }
  const tiles = L.tileLayer(tileUrl, { attribution, maxZoom: 19 }).addTo(map);
  let loaded = 0;
  let failed = 0;
  let swapped = false;
  tiles.on('tileload', () => loaded++);
  tiles.on('tileerror', () => {
    if (swapped || loaded > 0 || ++failed < 2) return;
    swapped = true;
    tiles.remove();
    offlineLayer().addTo(map);
  });
}

/** Keep Leaflet's idea of the map size in step with its container. */
function watchSize(el: HTMLElement, map: L.Map): () => void {
  const observer = new ResizeObserver(() => map.invalidateSize());
  observer.observe(el);
  return () => observer.disconnect();
}

function pinHtml(a: ActivitySummary, price: string, now: number): string {
  const classes = [
    'pin',
    `pin--${a.vibe}`,
    a.featured && 'is-featured',
    phaseOf(a, now) === 'live' && 'is-live',
    a.spotsLeft === 0 && 'is-full',
    a.approximate && 'is-approx',
  ]
    .filter(Boolean)
    .join(' ');
  return `<div class="${classes}"><span class="pin__icon">${categoryGlyphMarkup(a.category)}</span><span class="pin__price">${escapeHtml(price)}</span></div>`;
}

const pinIcon = (html: string) => L.divIcon({ className: 'pin-anchor', html, iconSize: [0, 0] });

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
  ref?: Ref<ExploreMapHandle>;
}

/** The main map: one price pin per activity, coloured by vibe. */
export function ExploreMap({ activities, selectedId, hoverId, initialView, initialArea, covered, userPos, now, onSelect, onViewChange, ref }: ExploreMapProps) {
  const { config, money } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pins = useRef(new Map<number, { marker: L.Marker; html: string }>());
  const me = useRef<L.CircleMarker | null>(null);
  const handlers = useRef({ onSelect, onViewChange, covered });
  handlers.current = { onSelect, onViewChange, covered };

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
    m.on('moveend', report);
    m.on('click', () => handlers.current.onSelect(null));
    report();
    const unwatch = watchSize(el.current!, m);
    return () => {
      unwatch();
      m.remove();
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
      flyTo: (pos, zoom) => map.current?.flyTo([pos.lat, pos.lng], zoom ?? Math.max(map.current.getZoom(), 14), { duration: 0.8 }),
      showArea: (area) => {
        const m = map.current;
        if (!m) return;
        // The map hears of a new size a moment after its container has it. What covers it is measured now, so its size has to be of now too.
        m.invalidateSize();
        const to = viewOfArea(m, area, handlers.current.covered?.());
        m.flyTo(to.center, to.zoom, { duration: 0.8 });
      },
      fit: (points) => {
        if (points.length && map.current) map.current.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [60, 60], maxZoom: 15 });
      },
      center: () => {
        const c = map.current!.getCenter();
        return { lat: c.lat, lng: c.lng };
      },
    }),
    [],
  );

  // Add, update and remove pins as the list of activities changes.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<number>();
    for (const a of activities) {
      seen.add(a.id);
      const html = pinHtml(a, a.priceCents === 0 ? 'Free' : money(a.priceCents), now);
      const existing = pins.current.get(a.id);
      if (existing) {
        existing.marker.setLatLng([a.lat, a.lng]);
        if (existing.html !== html) {
          existing.marker.setIcon(pinIcon(html));
          existing.html = html;
        }
      } else {
        const marker = L.marker([a.lat, a.lng], { icon: pinIcon(html), title: a.title, alt: a.title, riseOnHover: true });
        marker.on('click', () => handlers.current.onSelect(a.id));
        marker.on('keypress', (e) => {
          if ((e as L.LeafletKeyboardEvent).originalEvent.key === 'Enter') handlers.current.onSelect(a.id);
        });
        marker.addTo(m);
        pins.current.set(a.id, { marker, html });
      }
    }
    for (const [id, pin] of pins.current) {
      if (!seen.has(id)) {
        pin.marker.remove();
        pins.current.delete(id);
      }
    }
  }, [activities, money, now]);

  // Highlight the selected / hovered pin. Runs after the effect above, which may have rebuilt the elements.
  useEffect(() => {
    const featured = new Set(activities.filter((a) => a.featured).map((a) => a.id));
    for (const [id, pin] of pins.current) {
      const node = pin.marker.getElement();
      node?.classList.toggle('is-selected', id === selectedId);
      node?.classList.toggle('is-hover', id === hoverId);
      pin.marker.setZIndexOffset(id === selectedId ? 2000 : id === hoverId ? 1500 : featured.has(id) ? 500 : 0);
    }
  }, [activities, selectedId, hoverId, now]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    me.current?.remove();
    me.current = userPos ? L.circleMarker([userPos.lat, userPos.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2f6fed', fillOpacity: 1, interactive: false }).addTo(m) : null;
  }, [userPos]);

  return <div ref={el} className="map-canvas" aria-label="Map of activities" />;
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
      m.remove();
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
      layer.current = L.circle([pos.lat, pos.lng], { radius: 450, color: '#0a1650', weight: 1.5, dashArray: '6 6', fillColor: '#74c2ff', fillOpacity: 0.3, interactive: false }).addTo(m);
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
