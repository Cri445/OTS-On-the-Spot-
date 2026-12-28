import { geoArea, geoBounds, geoCentroid, geoContains, geoGraticule10 } from 'd3-geo';
import type { Feature, MultiLineString, MultiPolygon, Polygon } from 'geojson';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import atlas from 'world-atlas/countries-110m.json';
import type { LatLng } from './format';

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

/** The country a place lies in, by Natural Earth's borders. Nothing for the open sea, and for islands too small for a map of this scale. */
export function countryAt(place: LatLng): string | null {
  // Places a street apart share an answer.
  const key = `${place.lat.toFixed(2)},${place.lng.toFixed(2)}`;
  const known = asked.get(key);
  if (known !== undefined) return known;
  const point: [number, number] = [place.lng, place.lat];
  let found: string | null = null;
  for (const country of theWorld().countries) {
    const [west, south, east, north] = country.box;
    if (place.lat < south || place.lat > north) continue;
    if (west <= east ? place.lng < west || place.lng > east : place.lng < west && place.lng > east) continue;
    if (geoContains(country.shape, point)) {
      found = country.name;
      break;
    }
  }
  asked.set(key, found);
  return found;
}
