// Address lookup through a Nominatim-compatible service (OpenStreetMap by default).
// It is a convenience only: if the service is unreachable, hosts can still drop a pin by hand.

export interface Place {
  label: string;
  lat: number;
  lng: number;
  /**
   * The country the service puts the place in, as a two-letter code. The server takes it as a hint for the
   * currency: right at a border the address knows better than the outlines of the countries do.
   */
  country: string | null;
}

/** "ch" as the service writes it becomes "CH". Anything that is no two-letter code is no answer. */
const countryCode = (address: Record<string, string> | undefined): string | null => {
  const code = address?.country_code;
  return typeof code === 'string' && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null;
};

/**
 * The places the service finds for these words. It fails when the service cannot be reached or turns the
 * question away (it does when it is asked too often): that is not the same as having found nothing, and whoever
 * asked must be able to say so.
 */
export async function searchAddress(baseUrl: string, query: string, signal?: AbortSignal): Promise<Place[]> {
  if (!baseUrl || query.trim().length < 3) return [];
  // The address in parts is asked for only for the country it names.
  const url = `${baseUrl}/search?format=jsonv2&limit=5&addressdetails=1&q=${encodeURIComponent(query.trim())}`;
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`The address search answered ${res.status}.`);
  const rows = (await res.json()) as { display_name: string; lat: string; lon: string; address?: Record<string, string> }[];
  // An answer that is no list (a service that is being stood in for) has found nothing.
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon), country: countryCode(r.address) }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

/** What stands at a point: a short address to fill in, and the country, each as far as the service knows it. */
export interface Found {
  address: string | null;
  country: string | null;
}

export async function reverseGeocode(baseUrl: string, lat: number, lng: number, signal?: AbortSignal): Promise<Found | null> {
  if (!baseUrl) return null;
  try {
    const res = await fetch(`${baseUrl}/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const row = (await res.json()) as { display_name?: string; address?: Record<string, string> };
    const a = row.address;
    const country = countryCode(a);
    if (a) {
      const street = [a.house_number, a.road ?? a.pedestrian ?? a.footway].filter(Boolean).join(' ');
      const area = a.suburb ?? a.neighbourhood ?? a.city ?? a.town ?? a.village;
      const short = [a.amenity ?? a.leisure ?? a.building, street, area].filter(Boolean).join(', ');
      if (short) return { address: short, country };
    }
    return { address: row.display_name ?? null, country };
  } catch {
    return null;
  }
}
