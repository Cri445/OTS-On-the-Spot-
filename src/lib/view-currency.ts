import { useEffect, useState } from 'react';
import type { PlaceDTO } from '../../shared/types';
import { api } from '../api';

/*
 * The money of the place the map is looking at. The map's price filter says
 * "up to 20 francs" over Zürich and "up to 3,000 yen" over Tokyo, and for that
 * it has to know where it is. The outlines of the countries are kept on the
 * server, so the server is asked: for the middle of the map, and not more
 * often than the answer can change.
 */

/** Middles of the map are told apart in steps of about five kilometres: no finer than a border matters to a price filter. */
const STEP = 0.05;
const answers = new Map<string, string>();
/** What the map showed last, kept while the app is open so the filter opens in the same money it was left in. */
let last: string | null = null;

/**
 * The currency at the middle of the stretch of map between these edges, or
 * `fallback` until the server has said. Pass null to ask nothing: the filter
 * only needs to know while a price limit is set or being chosen.
 */
export function useViewCurrency(view: { south: number; north: number; west: number; east: number } | null, fallback: string): string {
  const [currency, setCurrency] = useState(last ?? fallback);
  const lat = view ? Math.round((view.south + view.north) / 2 / STEP) * STEP : null;
  // A map moved past the date line shows longitudes beyond 180: the same place all the same.
  const lng = view ? ((((Math.round((view.west + view.east) / 2 / STEP) * STEP + 180) % 360) + 360) % 360) - 180 : null;
  const key = lat === null || lng === null ? null : `${lat.toFixed(2)},${lng.toFixed(2)}`;

  useEffect(() => {
    if (key === null) return;
    const known = answers.get(key);
    if (known) return setCurrency((last = known));
    let stale = false;
    // A map that is being dragged asks once it has come to rest.
    const wait = setTimeout(() => {
      const [atLat, atLng] = key.split(',');
      api<{ place: PlaceDTO }>(`/place?lat=${atLat}&lng=${atLng}`)
        .then(({ place }) => {
          answers.set(key, place.currency);
          if (!stale) setCurrency((last = place.currency));
        })
        // Without an answer the filter stays in the money it shows.
        .catch(() => {});
    }, 250);
    return () => {
      stale = true;
      clearTimeout(wait);
    };
  }, [key]);

  return currency;
}
