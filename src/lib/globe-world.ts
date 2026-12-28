import { geoArea, geoBounds, geoCentroid, geoContains, geoGraticule10 } from 'd3-geo';
import type { Feature, MultiLineString, MultiPolygon, Polygon } from 'geojson';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import atlas from 'world-atlas/countries-110m.json';
import { countryName } from '../../shared/money';
import { distanceKm, type LatLng } from './format';

/*
 * What the globe knows of the world: the outline of the land, the borders
 * between countries and their names. It is Natural Earth's map of the world
 * at its smallest scale (1:110 million, public domain), as the world-atlas
 * package ships it, and it travels inside the app: the globe needs no network.
 *
 * Nothing here is worked out before the globe is first shown.
 */

/** A name to write on the globe, where it goes, and how much room there is for it, in radians across. */
export interface GlobeName extends LatLng {
  text: string;
  room: number;
}

interface Country {
  name: string;
  shape: Feature<Polygon | MultiPolygon>;
  /** The box the country lies in: west, south, east, north. A country across the date line has its west beyond its east. */
  box: [number, number, number, number];
}

interface World {
  land: Feature<Polygon | MultiPolygon> | { type: 'FeatureCollection'; features: Feature<Polygon | MultiPolygon>[] };
  borders: MultiLineString;
  /** Lines of latitude and longitude, ten degrees apart. */
  grid: MultiLineString;
  countries: Country[];
  countryNames: GlobeName[];
  seaNames: GlobeName[];
}

/** Natural Earth shortens some names to fit a small map. Said in a sentence or to a screen reader they are written out. */
const WRITTEN_OUT: Record<string, string> = {
  'United States of America': 'United States',
  'Dem. Rep. Congo': 'DR Congo',
  'Central African Rep.': 'Central African Republic',
  'Dominican Rep.': 'Dominican Republic',
  'Eq. Guinea': 'Equatorial Guinea',
  'W. Sahara': 'Western Sahara',
  'S. Sudan': 'South Sudan',
  'Bosnia and Herz.': 'Bosnia and Herzegovina',
  'Solomon Is.': 'Solomon Islands',
  'Falkland Is.': 'Falkland Islands',
  'N. Cyprus': 'Northern Cyprus',
  'Fr. S. Antarctic Lands': 'French Southern Lands',
  Macedonia: 'North Macedonia',
  eSwatini: 'Eswatini',
};

/** The oceans, each named where it is widest. Natural Earth's smallest map has their shores but not their names. */
const SEAS: GlobeName[] = [
  { text: 'North Pacific', lat: 30, lng: -165, room: 0.9 },
  { text: 'South Pacific', lat: -30, lng: -125, room: 0.9 },
  { text: 'North Atlantic', lat: 33, lng: -45, room: 0.5 },
  { text: 'South Atlantic', lat: -27, lng: -14, room: 0.5 },
  { text: 'Indian Ocean', lat: -24, lng: 78, room: 0.6 },
  { text: 'Arctic Ocean', lat: 81, lng: -150, room: 0.35 },
  { text: 'Southern Ocean', lat: -61, lng: 95, room: 0.5 },
];

let world: World | null = null;

/** The world, read from the atlas the first time it is asked for. */
export function theWorld(): World {
  if (world) return world;
  const topology = atlas as unknown as Topology<{ countries: GeometryCollection<{ name: string }>; land: GeometryCollection }>;
  const shapes = feature(topology, topology.objects.countries).features as Feature<Polygon | MultiPolygon, { name: string }>[];
  const countries: Country[] = [];
  const countryNames: GlobeName[] = [];
  for (const shape of shapes) {
    const name = WRITTEN_OUT[shape.properties.name] ?? shape.properties.name;
    const [[west, south], [east, north]] = geoBounds(shape);
    countries.push({ name, shape, box: [west, south, east, north] });
    // A country in several pieces is named on its largest piece: France in Europe, not half-way to French Guiana.
    const pieces: Polygon[] = shape.geometry.type === 'Polygon' ? [shape.geometry] : shape.geometry.coordinates.map((coordinates) => ({ type: 'Polygon', coordinates }));
    let largest = pieces[0];
    let size = 0;
    for (const piece of pieces) {
      const area = geoArea(piece);
      if (area > size) [largest, size] = [piece, area];
    }
    const [lng, lat] = geoCentroid(largest);
    countryNames.push({ text: name, lat, lng, room: Math.sqrt(size) });
  }
  // The largest countries get their names first.
  countryNames.sort((a, b) => b.room - a.room);
  world = {
    land: feature(topology, topology.objects.land) as World['land'],
    borders: mesh(topology, topology.objects.countries, (a, b) => a !== b),
    grid: geoGraticule10(),
    countries,
    countryNames,
    seaNames: SEAS,
  };
  return world;
}

const asked = new Map<string, string | null>();

function countryHolding(lat: number, lng: number): string | null {
  const point: [number, number] = [lng, lat];
  for (const country of theWorld().countries) {
    const [west, south, east, north] = country.box;
    if (lat < south || lat > north) continue;
    if (west <= east ? lng < west || lng > east : lng < west && lng > east) continue;
    if (geoContains(country.shape, point)) return country.name;
  }
  return null;
}

/** Places too small to be on a map of this scale that a visitor would still expect by name: the middle of each and how far it reaches, in kilometres. */
const TOO_SMALL_TO_DRAW: ReadonlyArray<LatLng & { name: string; km: number }> = [
  { name: 'Singapore', lat: 1.35, lng: 103.82, km: 28 },
  { name: 'Hong Kong', lat: 22.35, lng: 114.15, km: 32 },
  { name: 'Bahrain', lat: 26.05, lng: 50.55, km: 35 },
  { name: 'Malta', lat: 35.92, lng: 14.4, km: 28 },
  { name: 'Mauritius', lat: -20.25, lng: 57.57, km: 40 },
];

/** How far around a place the land is looked for when the place itself is in the water of this map: in degrees, the nearer ring first. */
const SHORE_RINGS = [0.35, 0.8];

/**
 * The country a place lies in, by Natural Earth's borders. A map of this scale rounds every coast off, so a
 * harbour town may well stand in its water: such a place belongs to the land right beside it. Nothing for the
 * open sea, and for islands too small for a map of this scale.
 */
export function countryAt(place: LatLng): string | null {
  // Places a street apart share an answer.
  const key = `${place.lat.toFixed(2)},${place.lng.toFixed(2)}`;
  const known = asked.get(key);
  if (known !== undefined) return known;
  let found = TOO_SMALL_TO_DRAW.find((small) => distanceKm(small, place) <= small.km)?.name ?? countryHolding(place.lat, place.lng);
  for (const ring of SHORE_RINGS) {
    if (found) break;
    // A degree of longitude is shorter the further from the equator.
    const wider = ring / Math.max(0.2, Math.cos((place.lat * Math.PI) / 180));
    for (let step = 0; step < 8 && !found; step++) {
      const angle = (step * Math.PI) / 4;
      found = countryHolding(Math.max(-89.9, Math.min(89.9, place.lat + ring * Math.sin(angle))), place.lng + wider * Math.cos(angle));
    }
  }
  asked.set(key, found);
  return found;
}

/** Within this many kilometres of the middle of a city the app knows by name, a place is called by the name of that city. */
const CITY_KM = 45;

/**
 * What a place is called on the globe and in the list beside it: the city it is in, where the app knows one
 * there, or else its country. The country is read off this map of the world, by the name written on the globe.
 * An island too small for a map of this scale is on none of its outlines; an activity there says which country
 * the server found it in, and is called by that.
 */
export function placeName(place: LatLng & { country?: string | null }, cities: ReadonlyArray<LatLng & { name: string }>): string | null {
  return cities.find((city) => distanceKm(city, place) <= CITY_KM)?.name ?? countryAt(place) ?? (place.country ? countryName(place.country, 'en') : null);
}
