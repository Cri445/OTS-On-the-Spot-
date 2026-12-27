// Written by scripts/build-offline-map.py. Do not edit by hand: run the script again instead.

import world from './world.bin?url';
import newYork from './new-york.bin?url';
import zurich from './zurich.bin?url';
import berlin from './berlin.bin?url';
import london from './london.bin?url';

/** The whole Earth: land, lakes, borders and the names of countries, seas and large cities. */
export const OFFLINE_WORLD = { id: 'world', url: world };

/**
 * The places with more than that. `boxes` are the areas the file covers, from
 * the widest to the smallest: the region, the wider area of the city, and the
 * box with every street. Each is [west, north, east, south] in fractions of
 * the width of the square world map.
 */
export const OFFLINE_CITIES = [
  { id: 'new-york', name: 'New York', url: newYork, boxes: [[0.289199829, 0.372273445, 0.299738884, 0.379519463], [0.293810487, 0.375402093, 0.295127869, 0.376390219], [0.294320971, 0.375747919, 0.294617385, 0.376044333]] },
  { id: 'zurich', name: 'Zürich', url: zurich, boxes: [[0.517774582, 0.346097946, 0.529569626, 0.354207039], [0.522935033, 0.3495996, 0.524409413, 0.350705266], [0.523506373, 0.349986583, 0.523838073, 0.350318283]] },
  { id: 'berlin', name: 'Berlin', url: berlin, boxes: [[0.530673981, 0.323443413, 0.543798447, 0.332467079], [0.536415935, 0.327340007, 0.538056374, 0.328570366], [0.537051558, 0.327770621, 0.53742066, 0.328139722]] },
  { id: 'london', name: 'London', url: london, boxes: [[0.493240356, 0.328011513, 0.506076813, 0.336837769], [0.498856068, 0.331822872, 0.500460625, 0.333026409], [0.499477834, 0.332244128, 0.499838859, 0.332605153]] },
] as const;
