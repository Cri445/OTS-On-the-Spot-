import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CloudOff, Globe, List, LocateFixed, Map as MapIcon, MapPin, Minus, Plus, Search, SearchX, SlidersHorizontal, X } from 'lucide-react';
import { Link, useNavigate, useNavigationType } from 'react-router';
import { CATEGORIES, TAGS, VIBES, type CategoryId, type TagId, type VibeId } from '../../shared/catalog';
import { currencyName, fromUsd } from '../../shared/money';
import type { ActivitySummary } from '../../shared/types';
import { api, errorMessage, post } from '../api';
import { useApp } from '../app-context';
import { ActivityCard } from '../components/ActivityCard';
import { ExploreMap, marksOnMap, type Bounds, type Covered, type ExploreMapHandle, type MapView } from '../components/maps';
import { CategoryGlyph, VibeGlyph } from '../components/glyphs';
import { Empty, Modal, Spinner, cx } from '../components/ui';
import { elsewhereLine, nearestPlace } from '../lib/elsewhere';
import { distanceKm, plural, type LatLng } from '../lib/format';
import { worldOrder, type GlobeView } from '../lib/globe-math';
import { sandboxed } from '../lib/app-url';
import { onFlyTo, takeFlyTo, type Place } from '../lib/map-jump';
import { useNow } from '../lib/use-load';
import { useViewCurrency } from '../lib/view-currency';

type When = 'any' | 'today' | 'tomorrow' | 'week';
type Price = 'any' | 'free' | 'max';

interface Filters {
  q: string;
  vibes: VibeId[];
  categories: CategoryId[];
  tags: TagId[];
  when: When;
  price: Price;
  /**
   * How far the "Up to" slider is pulled, from 1 to 100. Over New York that many dollars; anywhere else the
   * friendly amount it comes to in the money of the place the map is looking at (see priceLimit).
   */
  maxPrice: number;
  verifiedOnly: boolean;
  groupSize: number;
}

const NO_FILTERS: Filters = { q: '', vibes: [], categories: [], tags: [], when: 'any', price: 'any', maxPrice: 20, verifiedOnly: false, groupSize: 1 };

// Remembered while the app is open, so coming back from an activity restores the same map, or the globe if that was up.
const memory: { filters: Filters; view: MapView | null; globe: GlobeView | null; world: WorldList | null } = { filters: NO_FILTERS, view: null, globe: null, world: null };

/** How the list of the world stands beside a globe that is up: how many cards it shows, how far down it is scrolled, and whether it is up on a phone. */
interface WorldList {
  cards: number;
  scroll: number;
  listUp: boolean;
}

/** The list of the whole world is long: it is shown this many cards at a time. */
const WORLD_CARDS = 40;
/** The entry of the city picker that is no city. No demo city has this for its id. */
const WHOLE_WORLD = 'the-whole-world';

const toggle = <T,>(list: T[], item: T): T[] => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

/** The highest price the "Up to" filter lets through, in the smallest unit of the currency the map is looking at. */
const priceLimit = (f: Filters, currency: string): number => fromUsd(f.maxPrice * 100, currency);

function toQuery(f: Filters, currency: string): string {
  const p = new URLSearchParams();
  const today = new Date();
  const midnight = (daysAhead: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysAhead).toISOString();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.vibes.length) p.set('vibe', f.vibes.join(','));
  if (f.categories.length) p.set('category', f.categories.join(','));
  if (f.tags.length) p.set('tags', f.tags.join(','));
  if (f.when === 'today') p.set('to', midnight(1));
  if (f.when === 'tomorrow') {
    p.set('from', midnight(1));
    p.set('to', midnight(2));
  }
  if (f.when === 'week') p.set('to', midnight(7));
  if (f.price === 'free') p.set('free', '1');
  if (f.price === 'max') {
    // The amount and what it is an amount of. Activities priced in other money are compared by the server.
    p.set('maxPrice', String(priceLimit(f, currency)));
    p.set('currency', currency);
  }
  if (f.verifiedOnly) p.set('security', 'verified');
  if (f.groupSize > 1) p.set('minSpots', String(f.groupSize));
  return p.toString();
}

const inside = (b: Bounds) => (a: LatLng) => a.lat >= b.south && a.lat <= b.north && a.lng >= b.west && a.lng <= b.east;

/**
 * The activities whose mark is in view on the flat map. One that stands by itself is where its pin is; those
 * that stand too close together to tell apart share a round mark with their number in the middle of them, and
 * are in view when that mark is. So the list names what the marks on the map stand for, and the two counts agree.
 */
function markedIn(activities: ActivitySummary[], bounds: Bounds, zoom: number, selectedId: number | null): ActivitySummary[] {
  const markOf = new Map<number, LatLng>();
  for (const group of marksOnMap(activities, zoom, selectedId).groups) for (const id of group.ids) markOf.set(id, group);
  return activities.filter((a) => inside(bounds)(markOf.get(a.id) ?? a));
}

/**
 * The part of the world to ask the server for: what the map shows and half a
 * screen more on every side, so a small move of the map needs no waiting.
 * Written the way the API reads it: south,west,north,east.
 */
function areaAround(b: Bounds): string {
  const padLat = (b.north - b.south) / 2;
  const padLng = (b.east - b.west) / 2;
  // A map zoomed out or moved past the date line shows longitudes beyond 180: ask for all of them then.
  const wraps = b.west - padLng < -180 || b.east + padLng > 180;
  const box = [Math.max(-90, b.south - padLat), wraps ? -180 : b.west - padLng, Math.min(90, b.north + padLat), wraps ? 180 : b.east + padLng];
  return box.map((n) => n.toFixed(5)).join(',');
}

/**
 * The parts of the map that are out of sight under something else. On a phone the search field and the filters
 * float over its top edge and the buttons over its bottom edge; on a wide screen the filters stand beside the map
 * and only the buttons in its corners lie over it.
 */
function coveredParts(): Covered[] {
  const map = document.querySelector('.explore__map')?.getBoundingClientRect();
  if (!map) return [];
  const parts: Covered[] = [];
  for (const el of document.querySelectorAll('.explore__filters, .viewtoggle, .citypick, .mapbtn, .explore__map .leaflet-control-zoom')) {
    const box = el.getBoundingClientRect();
    // What is not shown has no size, and what stands beside the map does not reach into it: neither covers anything.
    const over = box.width > 0 && box.height > 0 && box.left < map.right && box.right > map.left && box.top < map.bottom && box.bottom > map.top;
    if (over) parts.push({ left: box.left - map.left, top: box.top - map.top, right: box.right - map.left, bottom: box.bottom - map.top });
  }
  return parts;
}

/** How many of the filters tucked away in the sheet are switched on. */
const sheetCount = (f: Filters) => f.tags.length + Number(f.when !== 'any') + Number(f.price !== 'any') + Number(f.verifiedOnly) + Number(f.groupSize > 1);

export function Explore() {
  const { config, user, toast, setDemoGuideOpen } = useApp();
  const navigate = useNavigate();
  const now = useNow();
  const map = useRef<ExploreMapHandle>(null);

  /** A demo city is shown whole, with all of its sample activities; any other place from close up. */
  const goTo = (place: Place) => (place.area ? map.current?.showArea(place.area) : map.current?.flyTo(place, 14));
  /** The demo city the map opens on, when it opens where the configuration says. */
  const homeCity = config.demoCities.find((c) => c.lat === config.mapCenter.lat && c.lng === config.mapCenter.lng);

  // Another screen may have asked the map to go somewhere (the demo guide's cities).
  const [arriveAt] = useState(takeFlyTo);
  // The globe is back as it was left, unless the map has been sent somewhere since.
  const [startOnGlobe] = useState(() => (arriveAt ? (memory.globe = null) : memory.globe));
  useEffect(
    () =>
      onFlyTo(() => {
        const place = takeFlyTo();
        if (place) goTo(place);
      }),
    [],
  );

  const [filters, setFilterState] = useState(memory.filters);
  // What the server has around the part of the world the map shows. It never sends more than a few hundred
  // at once, so asking for everything everywhere would leave new activities off everybody's map.
  const [activities, setActivities] = useState<ActivitySummary[] | null>(null);
  // Filled in only when nothing is in view: what there is in the rest of the world, for "Take me there".
  const [elsewhere, setElsewhere] = useState<ActivitySummary[]>([]);
  // While the map is the globe: everything that is on in the world, as far as the server lists it at once.
  const [onGlobe, setOnGlobe] = useState(Boolean(startOnGlobe));
  const [everywhere, setEverywhere] = useState<ActivitySummary[] | null>(null);
  // Back from an activity that was opened from the list of the world, the list is where it was left: as long, as
  // far down, and up on a phone. Any other way to this screen begins it at the top, as a new visit does.
  const cameBack = useNavigationType() === 'POP';
  const [leftAt] = useState(() => (startOnGlobe && cameBack ? memory.world : null));
  const [worldCards, setWorldCards] = useState(leftAt?.cards ?? WORLD_CARDS);
  const listEl = useRef<HTMLDivElement>(null);
  /** How far down the list is to be scrolled once its cards are there again. */
  const scrollBack = useRef(leftAt?.scroll ?? 0);
  /** The place in the middle of the globe where it last came to rest: the list of the world begins with what is nearest to it. */
  const [globeMiddle, setGlobeMiddle] = useState<LatLng | null>(startOnGlobe ? { lat: startOnGlobe.lat, lng: startOnGlobe.lng } : null);
  const worldList = useMemo(() => (everywhere && globeMiddle ? worldOrder(everywhere, globeMiddle) : everywhere), [everywhere, globeMiddle]);
  /**
   * The question the globe last showed the answer to, since it came up: `undefined` before the first answer of
   * a globe that came up under a zoom or is back as it was left, `null` before the first of one the visitor
   * asked for. An answer to another question is news, and the globe turns to what was found if none of it
   * faces the visitor. The same question answered again, as it is to keep the list fresh, turns nothing.
   */
  const answered = useRef<string | null | undefined>(undefined);
  const globeIsUp = useRef(Boolean(startOnGlobe));
  const askingForWorld = useRef(false);
  const [worldNews, setWorldNews] = useState(0);
  /** What a place is called: it comes with the globe's map of the world, which is fetched when the globe is. */
  const [placeOf, setPlaceOf] = useState<typeof import('../lib/globe-world').placeName | null>(null);
  useEffect(() => {
    if (!onGlobe || placeOf) return;
    let stopped = false;
    void import('../lib/globe-world').then(
      (world) => !stopped && setPlaceOf(() => world.placeName),
      () => {},
    );
    return () => {
      stopped = true;
    };
  }, [onGlobe, placeOf]);
  /** The map has just come down from the globe: until the answer for where it landed is in, what the globe knew stands in for it. */
  const fromGlobe = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  /** The zoom of the flat map at those bounds: which activities share a mark depends on it. */
  const [zoom, setZoom] = useState<number | null>(null);
  // The view the list on screen was loaded for. After the map moves, the list is out of date until the next answer.
  const [shownFor, setShownFor] = useState<Bounds | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  /** The selection as it is right now, for a question that was asked before it changed. */
  const selectedNow = useRef(selectedId);
  selectedNow.current = selectedId;
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [view, setView] = useState<'map' | 'list'>(leftAt?.listUp ? 'list' : 'map');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [userPos, setUserPos] = useState<LatLng | null>(null);
  const [locating, setLocating] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // What is remembered of the list of the world, while the globe is up. How far down it is, the list says itself as it is scrolled.
  useEffect(() => {
    memory.world = onGlobe ? { cards: worldCards, scroll: scrollBack.current || (listEl.current?.scrollTop ?? 0), listUp: view === 'list' } : null;
  }, [onGlobe, worldCards, view]);
  useLayoutEffect(() => {
    if (!scrollBack.current || !worldList || !listEl.current) return;
    listEl.current.scrollTop = scrollBack.current;
    scrollBack.current = 0;
  }, [worldList]);

  const setFilters = useCallback((patch: Partial<Filters>) => {
    setFilterState((f) => (memory.filters = { ...f, ...patch }));
  }, []);

  // The price filter is in the money of the place the map is looking at. Asked only while a limit is set or being chosen.
  // The globe looks at the whole world, which has no money of its own: there the limit is in the app's own currency,
  // wherever the flat map was before and however the globe is turned.
  const placeCurrency = useViewCurrency(!onGlobe && (filters.price === 'max' || sheetOpen) ? bounds : null, config.currency);
  const viewCurrency = onGlobe ? config.currency : placeCurrency;
  const query = toQuery(filters, viewCurrency);
  // What the visitor asks for, whatever money the place in view has: the same filters over another country are the same question.
  const question = toQuery(filters, config.currency);
  const request = useRef(0);
  // `unasked` is the look the map takes by itself now and then: nobody stands waiting for that one, so a slow
  // connection is not announced for it.
  const look = useCallback(async (unasked: boolean) => {
    // The map says what it shows as soon as it is drawn; there is nothing to ask for before that.
    if (!bounds) return;
    const mine = ++request.current;
    const ask = async (area?: string) => {
      const params = [query, area && `bbox=${area}`].filter(Boolean).join('&');
      return (await api<{ activities: ActivitySummary[] }>(`/activities${params ? `?${params}` : ''}`, { quiet: unasked })).activities;
    };
    try {
      if (onGlobe) {
        // The globe shows the whole world: there is no area to ask for.
        const all = await ask();
        if (mine !== request.current) return;
        setEverywhere(all);
        if (answered.current !== undefined && answered.current !== question) setWorldNews((n) => n + 1);
        answered.current = question;
        setError(null);
        return;
      }
      const here = await ask(areaAround(bounds));
      if (mine !== request.current) return;
      // Nothing in view: look everywhere once, so the list can say what there is elsewhere and take the visitor there.
      const far = (zoom === null ? here.filter(inside(bounds)) : markedIn(here, bounds, zoom, selectedNow.current)).length ? [] : await ask();
      if (mine !== request.current) return;
      setActivities(here);
      setElsewhere(far);
      setShownFor(bounds);
      setError(null);
    } catch (err) {
      if (mine === request.current) setError(errorMessage(err));
    }
  }, [query, question, bounds, zoom, onGlobe]);
  const load = useCallback(() => look(false), [look]);

  // Reload shortly after the filters or the map settle, and keep spots and times fresh while the map is open.
  useEffect(() => {
    const soon = setTimeout(load, 200);
    const poll = setInterval(() => void look(true), 45_000);
    return () => {
      clearTimeout(soon);
      clearInterval(poll);
    };
  }, [load, look, user?.id]);

  const inView = useMemo(() => {
    if (!activities) return [];
    if (!bounds) return activities;
    return zoom === null ? activities.filter(inside(bounds)) : markedIn(activities, bounds, zoom, selectedId);
  }, [activities, bounds, zoom, selectedId]);
  // The map has moved and the answer for the new view is still on its way.
  const moved = bounds !== shownFor;
  // With nothing in view: the nearest place where something is on, for "Take me there".
  const nearest = useMemo(
    () => (bounds && elsewhere.length ? nearestPlace({ lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 }, elsewhere) : null),
    [bounds, elsewhere],
  );

  const selected = activities?.find((a) => a.id === selectedId) ?? null;
  const filtered = query !== '';
  const extra = sheetCount(filters);
  /** How many activities the list is about: those of the world on the globe, those in view on the map. */
  const listed = onGlobe ? (everywhere?.length ?? 0) : inView.length;

  function select(id: number | null) {
    setSelectedId(id);
    if (id !== null) document.getElementById(`card-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function locate() {
    if (!navigator.geolocation) return toast("This browser can't share your location.", 'error');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        setUserPos(pos);
        map.current?.flyTo(pos, 14);
        setLocating(false);
      },
      () => {
        toast("Couldn't get your location. Check the location permission in your browser.", 'error');
        setLocating(false);
      },
      { timeout: 8000, maximumAge: 60_000 },
    );
  }

  async function dropSamples() {
    if (!user) return navigate('/login?next=/');
    setSeeding(true);
    try {
      const c = map.current!.center();
      await post('/demo/populate', { lat: c.lat, lng: c.lng, tzOffsetMinutes: new Date().getTimezoneOffset() });
      await load();
      toast('Sample activities dropped around here.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSeeding(false);
    }
  }

  /**
   * "See the whole world" is gone once it has been pressed, and on a phone it stands in the list that lies over
   * the map: whoever asks for the world is shown it, with the keyboard on the globe.
   */
  function seeWorld() {
    setView('map');
    showWorld(true);
  }

  /** The whole world, because the visitor asked for it: whatever is in it is news to them (see `answered`). */
  function showWorld(focus = false) {
    askingForWorld.current = true;
    map.current?.showWorld({ focus });
    askingForWorld.current = false;
  }

  const sampleButton = config.demoMode && !filtered && (
    <button className="btn btn--ghost" onClick={dropSamples} disabled={seeding}>
      {seeding && <Spinner />} Drop sample activities here
    </button>
  );

  let listBody;
  if (onGlobe) {
    if (error && !everywhere) {
      listBody = (
        <Empty icon={CloudOff} title="The globe didn't load">
          <p>{error}</p>
          <button className="btn btn--primary" onClick={load}>
            Try again
          </button>
        </Empty>
      );
    } else if (!everywhere || !worldList) {
      listBody = (
        <div className="skeletons" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton" />
          ))}
        </div>
      );
    } else if (everywhere.length === 0) {
      listBody = filtered ? (
        <Empty icon={SearchX} title="Nothing matches those filters">
          <p>Not anywhere in the world. Loosen them up a little.</p>
          <button className="btn btn--primary" onClick={() => setFilters(NO_FILTERS)}>
            Clear filters
          </button>
        </Empty>
      ) : (
        <Empty icon={Globe} title="Nothing on in the world yet">
          <p>Be the first to put something on the map.</p>
          <Link to="/host" className="btn btn--primary">
            Host an activity
          </Link>
        </Empty>
      );
    } else {
      listBody = (
        <>
          <ul className="cards">
            {worldList.slice(0, worldCards).map((a) => (
              <li key={a.id} id={`card-${a.id}`}>
                <ActivityCard a={a} now={now} active={a.id === hoverId} onHover={setHoverId} place={placeOf?.(a, config.demoCities)} distanceKm={userPos ? distanceKm(userPos, a) : undefined} />
              </li>
            ))}
          </ul>
          {everywhere.length > worldCards && (
            <button className="btn btn--ghost worldmore" onClick={() => setWorldCards(worldCards + WORLD_CARDS)}>
              Show {Math.min(WORLD_CARDS, everywhere.length - worldCards)} more
            </button>
          )}
        </>
      );
    }
  } else if (error && (!activities || (moved && inView.length === 0))) {
    listBody = (
      <Empty icon={CloudOff} title="The map didn't load">
        <p>{error}</p>
        <button className="btn btn--primary" onClick={load}>
          Try again
        </button>
      </Empty>
    );
  } else if (!activities || (moved && inView.length === 0)) {
    listBody = (
      <div className="skeletons" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton" />
        ))}
      </div>
    );
  } else if (inView.length === 0 && elsewhere.length === 0) {
    listBody = filtered ? (
      <Empty icon={SearchX} title="Nothing matches those filters">
        <p>Loosen them up a little — or be the one who makes it happen.</p>
        <button className="btn btn--primary" onClick={() => setFilters(NO_FILTERS)}>
          Clear filters
        </button>
      </Empty>
    ) : (
      <Empty icon={MapPin} title="Nothing on the map yet">
        <p>Be the first to put something on it.</p>
        <Link to="/host" className="btn btn--primary">
          Host an activity
        </Link>
        {sampleButton}
      </Empty>
    );
  } else if (inView.length === 0) {
    listBody = (
      <Empty icon={MapIcon} title="Nothing in this part of the map">
        <p>{nearest && elsewhereLine(elsewhere.length, nearest.km)}</p>
        <button className="btn btn--primary" onClick={() => nearest && map.current?.fit(nearest.activities)}>
          Take me there
        </button>
        <button className="btn btn--ghost" onClick={seeWorld}>
          <Globe size={16} aria-hidden="true" /> See the whole world
        </button>
        {sampleButton}
      </Empty>
    );
  } else {
    listBody = (
      <ul className="cards">
        {inView.map((a) => (
          <li key={a.id} id={`card-${a.id}`}>
            <ActivityCard a={a} now={now} active={a.id === selectedId || a.id === hoverId} onHover={setHoverId} distanceKm={userPos ? distanceKm(userPos, a) : undefined} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="explore" data-view={view}>
      <section className="explore__panel" aria-label="Activities">
        <div className="explore__filters">
          <div className="searchrow">
            <label className="search">
              <Search size={18} aria-hidden />
              <input type="search" placeholder="Search activities" aria-label="Search activities" value={filters.q} onChange={(e) => setFilters({ q: e.target.value })} />
            </label>
            <button className={cx('btn btn--ghost filterbtn', extra > 0 && 'is-on')} onClick={() => setSheetOpen(true)}>
              <SlidersHorizontal size={16} aria-hidden /> Filters{extra > 0 && <b>{extra}</b>}
            </button>
          </div>
          <div className="chiprow" role="group" aria-label="Filter by vibe and category">
            {VIBES.map((v) => (
              <button key={v.id} className={cx('chip', `chip--${v.id}`, filters.vibes.includes(v.id) && 'is-on')} aria-pressed={filters.vibes.includes(v.id)} onClick={() => setFilters({ vibes: toggle(filters.vibes, v.id) })}>
                <VibeGlyph id={v.id} /> {v.label}
              </button>
            ))}
            <span className="chiprow__sep" aria-hidden />
            {CATEGORIES.map((c) => (
              <button key={c.id} className={cx('chip', filters.categories.includes(c.id) && 'is-on')} aria-pressed={filters.categories.includes(c.id)} onClick={() => setFilters({ categories: toggle(filters.categories, c.id) })}>
                <CategoryGlyph id={c.id} /> {c.label}
              </button>
            ))}
          </div>
        </div>

        <div
          className="explore__list"
          id="explore-list"
          ref={listEl}
          onScroll={(e) => {
            if (memory.world && !scrollBack.current) memory.world.scroll = e.currentTarget.scrollTop;
          }}
        >
          {!user && (
            <div className="intro">
              <h2>Plans, on the spot.</h2>
              <p>See what's happening around you, party up with friends and get in — or put your own plans on the map and fill the room.</p>
              <div className="row">
                <Link to="/signup" className="btn btn--spot btn--sm">
                  Create an account
                </Link>
                <Link to="/login" className="btn btn--ghost btn--sm btn--onink">
                  Log in
                </Link>
                {config.demoMode && (
                  <button className="btn btn--ghost btn--sm btn--onink" onClick={() => setDemoGuideOpen(true)}>
                    Take the demo tour
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="listhead">
            <h1>
              {onGlobe
                ? everywhere
                  ? `${plural(everywhere.length, 'activity', 'activities')} around the world`
                  : 'Finding activities…'
                : activities && !(moved && inView.length === 0)
                  ? `${plural(inView.length, 'activity', 'activities')} in this area`
                  : 'Finding activities…'}
            </h1>
            {filtered && (
              <button className="link" onClick={() => setFilters(NO_FILTERS)}>
                Clear filters
              </button>
            )}
          </div>
          {listBody}
        </div>
      </section>

      <section className="explore__map" aria-label="Map">
        <ExploreMap
          ref={map}
          activities={activities ?? []}
          selectedId={selectedId}
          hoverId={hoverId}
          initialView={arriveAt ? { ...arriveAt, zoom: 14 } : (memory.view ?? config.mapCenter)}
          initialArea={arriveAt ? arriveAt.area : memory.view ? undefined : homeCity?.area}
          covered={coveredParts}
          userPos={userPos}
          now={now}
          onSelect={select}
          onViewChange={(v, b) => {
            memory.view = v;
            setBounds(b);
            setZoom(v.zoom);
            // A new view is a new attempt: an earlier failure says nothing about it.
            setError(null);
            if (fromGlobe.current && everywhere) {
              setActivities(everywhere.filter(inside(b)));
              setShownFor(b);
            }
            fromGlobe.current = false;
          }}
          world={everywhere ?? activities ?? []}
          worldNews={worldNews}
          initialGlobe={startOnGlobe}
          onGlobe={(globe) => {
            if (globe && !globeIsUp.current) answered.current = askingForWorld.current ? null : undefined;
            globeIsUp.current = Boolean(globe);
            if (globe) setGlobeMiddle((was) => (was && was.lat === globe.lat && was.lng === globe.lng ? was : { lat: globe.lat, lng: globe.lng }));
            memory.globe = globe;
            fromGlobe.current = !globe;
            setOnGlobe(Boolean(globe));
            if (!globe) setWorldCards(WORLD_CARDS);
          }}
          listId="explore-list"
        />
        {config.demoCities.length > 0 && (
          <label className="citypick">
            <Globe size={16} aria-hidden />
            <select
              aria-label="Jump to a demo city"
              value=""
              onChange={(e) => {
                if (e.target.value === WHOLE_WORLD) return showWorld();
                const city = config.demoCities.find((c) => c.id === e.target.value);
                if (city) goTo(city);
              }}
            >
              <option value="" disabled>
                Jump to a city
              </option>
              {config.demoCities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value={WHOLE_WORLD}>The whole world</option>
            </select>
          </label>
        )}
        {!sandboxed && (
          <button className="mapbtn" onClick={locate} aria-label="Go to my location" title="Go to my location">
            {locating ? <Spinner /> : <LocateFixed size={20} />}
          </button>
        )}
        {selected && (
          <div className="preview">
            <ActivityCard a={selected} now={now} distanceKm={userPos ? distanceKm(userPos, selected) : undefined} />
            <button className="iconbtn preview__close" onClick={() => setSelectedId(null)} aria-label="Close preview">
              <X size={18} />
            </button>
          </div>
        )}
      </section>

      <button className="viewtoggle" onClick={() => setView(view === 'map' ? 'list' : 'map')}>
        {view === 'map' ? (
          <>
            <List size={18} aria-hidden /> List{(onGlobe ? everywhere : activities) ? ` · ${listed}` : ''}
          </>
        ) : (
          <>
            <MapIcon size={18} aria-hidden /> Map
          </>
        )}
      </button>

      {sheetOpen && <FilterSheet filters={filters} setFilters={setFilters} currency={viewCurrency} wholeWorld={onGlobe} count={listed} maxGroup={config.maxGroupSize} onClose={() => setSheetOpen(false)} />}
    </div>
  );
}

const WHEN_OPTIONS: { id: When; label: string }[] = [
  { id: 'any', label: 'Any time' },
  { id: 'today', label: 'Today' },
  { id: 'tomorrow', label: 'Tomorrow' },
  { id: 'week', label: 'Next 7 days' },
];

const PRICE_OPTIONS: { id: Price; label: string }[] = [
  { id: 'any', label: 'Any price' },
  { id: 'free', label: 'Free' },
  { id: 'max', label: 'Up to…' },
];

function FilterSheet({
  filters,
  setFilters,
  currency,
  wholeWorld,
  count,
  maxGroup,
  onClose,
}: {
  filters: Filters;
  setFilters: (patch: Partial<Filters>) => void;
  /** The money of the place the map is looking at: what "Up to" is an amount of. */
  currency: string;
  /** The map is the globe: the limit is in the app's own money, and the sheet says so. */
  wholeWorld: boolean;
  count: number;
  maxGroup: number;
  onClose: () => void;
}) {
  const { money } = useApp();
  return (
    <Modal
      title="Filters"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={() => setFilters({ ...NO_FILTERS, q: filters.q, vibes: filters.vibes, categories: filters.categories })}>
            Reset
          </button>
          <button className="btn btn--primary" onClick={onClose}>
            Show {plural(count, 'activity', 'activities')}
          </button>
        </>
      }
    >
      <div className="filtergroup">
        <h3>When</h3>
        <div className="segmented" role="group" aria-label="When">
          {WHEN_OPTIONS.map((o) => (
            <button key={o.id} className={cx(filters.when === o.id && 'is-on')} aria-pressed={filters.when === o.id} onClick={() => setFilters({ when: o.id })}>
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="filtergroup">
        <h3>Price</h3>
        <div className="segmented" role="group" aria-label="Price">
          {PRICE_OPTIONS.map((o) => (
            <button key={o.id} className={cx(filters.price === o.id && 'is-on')} aria-pressed={filters.price === o.id} onClick={() => setFilters({ price: o.id })}>
              {o.id === 'max' && filters.price === 'max' ? `Up to ${money(priceLimit(filters, currency), currency)}` : o.label}
            </button>
          ))}
        </div>
        {filters.price === 'max' && <input className="range" type="range" min={1} max={100} value={filters.maxPrice} aria-label="Highest price" aria-describedby="price-in" onChange={(e) => setFilters({ maxPrice: Number(e.target.value) })} />}
        {filters.price === 'max' && (
          // Which money the limit is an amount of, and how a price in other money is held against it.
          <p id="price-in">
            {wholeWorld ? `In ${currencyName(currency, 'en')} while the map shows the whole world.` : `In ${currencyName(currency, 'en')}, the money of the place the map is looking at.`} Prices in other money are compared by OTS's own table, not by the day's
            exchange rate.
          </p>
        )}
      </div>

      <div className="filtergroup filtergroup--row">
        <div>
          <h3>Coming as a group?</h3>
          <p>Only show activities with room for all of you.</p>
        </div>
        <div className="stepper">
          <button onClick={() => setFilters({ groupSize: Math.max(1, filters.groupSize - 1) })} disabled={filters.groupSize <= 1} aria-label="Fewer people">
            <Minus size={16} />
          </button>
          <output aria-live="polite">{plural(filters.groupSize, 'person', 'people')}</output>
          <button onClick={() => setFilters({ groupSize: Math.min(maxGroup, filters.groupSize + 1) })} disabled={filters.groupSize >= maxGroup} aria-label="More people">
            <Plus size={16} />
          </button>
        </div>
      </div>

      <label className="filtergroup filtergroup--row switchrow">
        <div>
          <h3>ID-verified guests only</h3>
          <p>Activities where everyone has scanned their ID.</p>
        </div>
        <input type="checkbox" className="switch" checked={filters.verifiedOnly} onChange={(e) => setFilters({ verifiedOnly: e.target.checked })} />
      </label>

      <div className="filtergroup">
        <h3>What it's like</h3>
        <div className="chipwrap">
          {TAGS.map((t) => (
            <button key={t.id} className={cx('chip', filters.tags.includes(t.id) && 'is-on')} aria-pressed={filters.tags.includes(t.id)} onClick={() => setFilters({ tags: toggle(filters.tags, t.id) })}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
