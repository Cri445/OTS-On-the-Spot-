import { distanceKm, formatDistance, plural, type LatLng } from './format';

/*
 * For a map that has nothing in view: what there is in the rest of the world.
 * With a handful of activities in one town that used to be simple, show all
 * of them. With activities on every continent, "all of them" is a map of the
 * whole world, which takes the visitor nowhere. So the way back leads to the
 * nearest place where something is on.
 */

/** Activities this close to the nearest one are in the same place: one town and what lies around it. */
const SAME_PLACE_KM = 25;

export interface NearestPlace<T> {
  /** The nearest activity and the ones around it, nearest first. */
  activities: T[];
  /** How far the nearest one is. */
  km: number;
}

/** Of activities elsewhere, the ones nearest to a point, with the others in the same place. */
export function nearestPlace<T extends LatLng>(from: LatLng, activities: readonly T[]): NearestPlace<T> | null {
  if (activities.length === 0) return null;
  // The shorter way round the globe, whichever copy of the world the map has been dragged to.
  const byDistance = activities.map((a) => ({ a, km: distanceKm(from, a) })).sort((x, y) => x.km - y.km);
  const nearest = byDistance[0];
  return { activities: byDistance.filter(({ a }) => distanceKm(nearest.a, a) <= SAME_PLACE_KM).map(({ a }) => a), km: nearest.km };
}

/** "850 m", "12 km", "2,600 km": no more exact than anyone needs from that far away. */
const far = (km: number): string => (km < 100 ? formatDistance(km) : `${(Math.round(km / 10) * 10).toLocaleString('en-US')} km`);

/** What the list says when the map shows nothing: "264 activities elsewhere, the nearest 2,600 km from here." */
export function elsewhereLine(count: number, nearestKm: number): string {
  return count === 1 ? `1 activity elsewhere, ${far(nearestKm)} from here.` : `${plural(count, 'activity', 'activities')} elsewhere, the nearest ${far(nearestKm)} from here.`;
}
