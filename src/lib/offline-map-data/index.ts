// Written by scripts/build-offline-map.py. Do not edit by hand: run the script again instead.

import world from './world.bin?url';
import newYork from './new-york.bin?url';
import zurich from './zurich.bin?url';
import berlin from './berlin.bin?url';
import london from './london.bin?url';

/** Which version of the file layout the files are written in. */
export const OFFLINE_FORMAT = 1;

/** The whole Earth: land, lakes, borders and the names of countries, seas and large cities. */
export const OFFLINE_WORLD = { id: 'world', url: world };

/**
 * The places with more than that. `area` is the box with water, green and main
 * roads, `streets` the smaller box inside it with every street. Both are
 * [west, north, east, south] as fractions of the width of the square world map.
 */
export const OFFLINE_CITIES = [
  { id: 'new-york', name: 'New York', url: newYork, area: [0.293942213, 0.375369191, 0.294996142, 0.37642312], streets: [0.294320971, 0.375747919, 0.294617385, 0.376044333] },
  { id: 'zurich', name: 'Zürich', url: zurich, area: [0.523082495, 0.349562645, 0.524261951, 0.350742221], streets: [0.523506373, 0.349986583, 0.523838073, 0.350318283] },
  { id: 'berlin', name: 'Berlin', url: berlin, area: [0.536579967, 0.327298999, 0.537892342, 0.328611374], streets: [0.537051558, 0.327770621, 0.53742066, 0.328139722] },
  { id: 'london', name: 'London', url: london, area: [0.499016523, 0.331782818, 0.500300169, 0.333066463], streets: [0.499477834, 0.332244128, 0.499838859, 0.332605153] },
] as const;
