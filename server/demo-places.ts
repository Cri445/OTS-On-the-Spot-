/*
 * Where the sample activities of the demo cities take place: a real spot for
 * each of them, with an address line the way a host would write it.
 *
 * Outdoor activities are at public places that suit them: the picnic on a
 * park lawn, the tennis on public courts, the kayaks at a spot on the water.
 * What happens indoors or at somebody's home is invented, so it is only ever
 * placed at a street corner, a street or a square in a neighbourhood where it
 * could happen. No business, club or venue is named, and there are no house
 * numbers: nobody real should appear to be hosting a made-up event.
 *
 * The coordinates are from OpenStreetMap (© OpenStreetMap contributors),
 * looked up through its Nominatim search on 27 December 2026 and then checked
 * on the OpenStreetMap map. Where a pin had to sit on one particular lawn,
 * court or stretch of bank inside a larger place, it was set by hand on that
 * map. Every place is within PLACES_REACH_KM of its city's centre.
 *
 * The homes and the courtyard party hide their exact spot, and the map then
 * shows their pin up to 350 m off in any direction. So each of them sits
 * where everything within that distance is streets and houses, clear of
 * rivers, the lake and railway yards, and other places keep 600 m away.
 */

import type { MapArea } from '../shared/types';

/** One name for each sample activity, the same in every city. */
export const SAMPLE_IDS = [
  'house-party',
  'board-games',
  'scooter-ride',
  'tennis',
  'bowling',
  'beach-volleyball',
  'picnic',
  'football',
  'karaoke',
  'run-club',
  'language-cafe',
  'pasta-dinner',
  'techno',
  'bouldering',
  'life-drawing',
  'jam-session',
  'pub-quiz',
  'yoga',
  'kayak',
  'street-food',
  'cinema',
] as const;

export type SampleId = (typeof SAMPLE_IDS)[number];

export interface SamplePlace {
  lat: number;
  lng: number;
  /** Where to meet, as it is shown on the activity's page. */
  address: string;
}

/** No place of a city is further from its centre than this, so a map of that circle shows all of them. */
export const PLACES_REACH_KM = 3.5;

/** The samples that keep their exact spot for their guests: the two homes and the courtyard party. */
export const HIDDEN_SAMPLES: readonly SampleId[] = ['house-party', 'pasta-dinner', 'techno'];

/** The map shows the pin of a hidden address up to this far from where it really is (see `fuzz` in activities.ts). */
export const HIDDEN_PIN_REACH_KM = 0.35;

/** The places of each demo city, by the city's id in the configuration. */
export const DEMO_PLACES: Partial<Record<string, Record<SampleId, SamplePlace>>> = {
  'new-york': {
    'house-party': { lat: 40.74283, lng: -73.99657, address: 'Roof terrace, corner of West 21st Street and 7th Avenue' },
    'board-games': { lat: 40.71908, lng: -73.98508, address: 'Corner of Clinton Street and Rivington Street, Lower East Side' },
    'scooter-ride': { lat: 40.7328, lng: -74.01082, address: 'Hudson River Park, foot of Pier 45 at Christopher Street' },
    tennis: { lat: 40.72717, lng: -74.0113, address: 'Hudson River Park tennis courts, West Street near Spring Street' },
    bowling: { lat: 40.73392, lng: -73.99279, address: 'Corner of University Place and East 12th Street' },
    'beach-volleyball': { lat: 40.72038, lng: -74.01483, address: 'Sand courts on Pier 25, Hudson River Park' },
    picnic: { lat: 40.7422, lng: -73.98797, address: 'Oval Lawn, Madison Square Park' },
    football: { lat: 40.72175, lng: -73.99154, address: 'Soccer field, Sara D. Roosevelt Park at Stanton Street' },
    karaoke: { lat: 40.74874, lng: -73.98829, address: 'Greeley Square, Broadway at West 32nd Street' },
    'run-club': { lat: 40.73316, lng: -73.97389, address: 'Stuyvesant Cove Park, East River Esplanade at East 20th Street' },
    'language-cafe': { lat: 40.72917, lng: -74.00119, address: 'Corner of Bleecker Street and MacDougal Street' },
    'pasta-dinner': { lat: 40.737, lng: -74.0054, address: 'Walk-up by Abingdon Square, West Village' },
    techno: { lat: 40.71427, lng: -73.98999, address: 'Courtyard by Straus Square, Lower East Side' },
    bouldering: { lat: 40.75023, lng: -74.00231, address: 'Corner of West 27th Street and 10th Avenue' },
    'life-drawing': { lat: 40.72501, lng: -73.99935, address: 'Corner of Greene Street and Prince Street, SoHo' },
    'jam-session': { lat: 40.74967, lng: -73.9953, address: 'Corner of West 30th Street and 8th Avenue' },
    'pub-quiz': { lat: 40.74506, lng: -73.97862, address: 'Corner of 3rd Avenue and East 33rd Street' },
    yoga: { lat: 40.72649, lng: -73.98168, address: 'Under the elms, Tompkins Square Park' },
    kayak: { lat: 40.75258, lng: -74.00937, address: 'Pier 66 at West 26th Street, Hudson River Park' },
    'street-food': { lat: 40.71563, lng: -73.99849, address: 'Corner of Mott Street and Bayard Street, Chinatown' },
    cinema: { lat: 40.75375, lng: -73.98354, address: 'On the lawn, Bryant Park' },
  },
  zurich: {
    'house-party': { lat: 47.39157, lng: 8.53999, address: 'Roof terrace on Hotzestrasse, by Schaffhauserplatz' },
    'board-games': { lat: 47.3742, lng: 8.51467, address: 'Idaplatz, Wiedikon' },
    'scooter-ride': { lat: 47.3922, lng: 8.51913, address: 'Fischerweg, at the Ampèresteg footbridge' },
    tennis: { lat: 47.39598, lng: 8.49891, address: 'Tennis courts, Hardhof sports ground' },
    bowling: { lat: 47.38965, lng: 8.51713, address: 'Turbinenplatz, Zürich-West' },
    'beach-volleyball': { lat: 47.3691, lng: 8.52655, address: 'Beach volleyball court, Sihlhölzli' },
    picnic: { lat: 47.38575, lng: 8.52314, address: 'On the lawn, Josefwiese' },
    football: { lat: 47.39522, lng: 8.49248, address: 'Hardhof sports ground, the pitch west of the Europabrücke' },
    karaoke: { lat: 47.3734, lng: 8.5438, address: 'Hirschenplatz, Niederdorf' },
    'run-club': { lat: 47.38094, lng: 8.53968, address: 'Platzspitz, by the music pavilion' },
    'language-cafe': { lat: 47.37956, lng: 8.51597, address: 'Bullingerplatz' },
    'pasta-dinner': { lat: 47.38465, lng: 8.54804, address: 'Flat by Rigiplatz' },
    techno: { lat: 47.38443, lng: 8.4948, address: 'Courtyard off Flurstrasse, Altstetten' },
    bouldering: { lat: 47.39228, lng: 8.50892, address: 'Förrlibuckstrasse, Zürich-West' },
    'life-drawing': { lat: 47.37643, lng: 8.53239, address: 'Kasernenareal, by the big lawn' },
    'jam-session': { lat: 47.39329, lng: 8.52901, address: 'Röschibachplatz, Wipkingen' },
    'pub-quiz': { lat: 47.37116, lng: 8.52815, address: 'Hallwylplatz' },
    yoga: { lat: 47.39814, lng: 8.54345, address: 'Meadow by the pond, Irchelpark' },
    kayak: { lat: 47.36103, lng: 8.53676, address: 'Lake shore by Hafen Enge, Mythenquai' },
    'street-food': { lat: 47.37607, lng: 8.52694, address: 'Helvetiaplatz' },
    cinema: { lat: 47.3657, lng: 8.54634, address: 'Sechseläutenplatz' },
  },
  berlin: {
    'house-party': { lat: 52.52963, lng: 13.38905, address: 'Roof terrace on Tieckstraße' },
    'board-games': { lat: 52.53427, lng: 13.4038, address: 'Zionskirchplatz' },
    'scooter-ride': { lat: 52.52263, lng: 13.37237, address: 'Ludwig-Erhard-Ufer, Spreebogenpark' },
    tennis: { lat: 52.52857, lng: 13.4311, address: 'Tennis courts, Volkspark Friedrichshain' },
    bowling: { lat: 52.52116, lng: 13.41331, address: 'World Clock, Alexanderplatz' },
    'beach-volleyball': { lat: 52.52866, lng: 13.44158, address: 'Beach volleyball court, Neuer Hain, Volkspark Friedrichshain' },
    picnic: { lat: 52.5232, lng: 13.39698, address: 'On the lawn, Monbijoupark' },
    football: { lat: 52.51658, lng: 13.42014, address: 'Football cage off Schillingstraße' },
    karaoke: { lat: 52.5021, lng: 13.41587, address: 'Oranienplatz' },
    'run-club': { lat: 52.51344, lng: 13.41157, address: 'Märkisches Ufer, by the Inselbrücke' },
    'language-cafe': { lat: 52.52837, lng: 13.39782, address: 'Koppenplatz' },
    'pasta-dinner': { lat: 52.53377, lng: 13.42739, address: 'Flat on Marienburger Straße, Prenzlauer Berg' },
    techno: { lat: 52.51501, lng: 13.43576, address: 'Courtyard off Koppenstraße, Friedrichshain' },
    bouldering: { lat: 52.50216, lng: 13.40784, address: 'Ritterstraße, Kreuzberg' },
    'life-drawing': { lat: 52.5039, lng: 13.4255, address: 'Mariannenplatz' },
    'jam-session': { lat: 52.50734, lng: 13.41835, address: 'Michaelkirchplatz, Luisenstadt' },
    'pub-quiz': { lat: 52.52304, lng: 13.40221, address: 'Hackescher Markt' },
    yoga: { lat: 52.53218, lng: 13.40096, address: 'On the slope, Volkspark am Weinberg' },
    kayak: { lat: 52.4955, lng: 13.40875, address: 'South bank of the Urbanhafen, Landwehr Canal' },
    'street-food': { lat: 52.53605, lng: 13.41704, address: 'Kollwitzplatz' },
    cinema: { lat: 52.51655, lng: 13.40762, address: 'Nikolaikirchplatz' },
  },
  london: {
    'house-party': { lat: 51.52325, lng: -0.14038, address: 'Roof terrace by Fitzroy Square, Fitzrovia' },
    'board-games': { lat: 51.53478, lng: -0.10394, address: 'Camden Passage, Angel' },
    'scooter-ride': { lat: 51.50852, lng: -0.12032, address: "Victoria Embankment, by Cleopatra's Needle" },
    tennis: { lat: 51.51578, lng: -0.1169, address: "Tennis courts, Lincoln's Inn Fields" },
    bowling: { lat: 51.54584, lng: -0.10325, address: 'Highbury Corner, Islington' },
    'beach-volleyball': { lat: 51.53373, lng: -0.08567, address: 'Sand courts, Shoreditch Park' },
    picnic: { lat: 51.53954, lng: -0.16076, address: 'Top of Primrose Hill' },
    football: { lat: 51.52587, lng: -0.09586, address: 'Five-a-side pitches, Norman Street, Finsbury' },
    karaoke: { lat: 51.53949, lng: -0.14407, address: 'Inverness Street, Camden Town' },
    'run-club': { lat: 51.53503, lng: -0.12524, address: 'Canal steps, Granary Square' },
    'language-cafe': { lat: 51.52155, lng: -0.11831, address: "Lamb's Conduit Street, Bloomsbury" },
    'pasta-dinner': { lat: 51.53954, lng: -0.11556, address: 'Flat on Thornhill Square, Barnsbury' },
    techno: { lat: 51.52467, lng: -0.08355, address: 'Courtyard off Leonard Street, Shoreditch' },
    bouldering: { lat: 51.53141, lng: -0.13193, address: 'Chalton Street, Somers Town' },
    'life-drawing': { lat: 51.52301, lng: -0.10511, address: 'Clerkenwell Green' },
    'jam-session': { lat: 51.51525, lng: -0.1295, address: 'Denmark Street, St Giles' },
    'pub-quiz': { lat: 51.52847, lng: -0.11004, address: 'Amwell Street, Clerkenwell' },
    yoga: { lat: 51.52185, lng: -0.12635, address: 'On the lawn, Russell Square' },
    kayak: { lat: 51.5321, lng: -0.0975, address: "City Road Basin, Regent's Canal" },
    'street-food': { lat: 51.52574, lng: -0.10944, address: 'Exmouth Market' },
    cinema: { lat: 51.5381, lng: -0.12522, address: "On the lawn, Lewis Cubitt Park, King's Cross" },
  },
};

/**
 * The stretch of map that holds every pin of a demo city, wherever the pins of its hidden addresses
 * end up. A map that shows this stretch shows all of the city's samples.
 */
export function areaOfPlaces(cityId: string): MapArea | undefined {
  const places = DEMO_PLACES[cityId];
  if (!places) return undefined;
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const id of SAMPLE_IDS) {
    const { lat, lng } = places[id];
    const reach = HIDDEN_SAMPLES.includes(id) ? HIDDEN_PIN_REACH_KM : 0;
    const dLat = reach / 111.32;
    const dLng = reach / (111.32 * Math.cos((lat * Math.PI) / 180));
    south = Math.min(south, lat - dLat);
    north = Math.max(north, lat + dLat);
    west = Math.min(west, lng - dLng);
    east = Math.max(east, lng + dLng);
  }
  const round = (n: number): number => Math.round(n * 1e5) / 1e5;
  return { south: round(south), west: round(west), north: round(north), east: round(east) };
}
