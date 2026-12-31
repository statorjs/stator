import { type Place, placeId } from './open-meteo.ts'

/**
 * The places this server will fetch a forecast for. A forecast is fetched by
 * coordinates, and a place's id is made of its coordinates, so an id from a
 * URL would let anyone have the server fetch anywhere. It does not: an id
 * names a place only if the geocoder gave it to us, or it is one of the
 * defaults. Coordinates never come from the browser.
 *
 * The list is this process's. A place a visitor found before a restart is
 * not known after it until it is searched for again.
 */

export const DEFAULT_PLACES: Place[] = [
  { name: 'London', admin: 'England', country: 'United Kingdom', countryCode: 'GB', lat: 51.5074, lon: -0.1278, timezone: 'Europe/London' },
  { name: 'Tokyo', country: 'Japan', countryCode: 'JP', lat: 35.6762, lon: 139.6503, timezone: 'Asia/Tokyo' },
  { name: 'New York', admin: 'New York', country: 'United States', countryCode: 'US', lat: 40.7128, lon: -74.006, timezone: 'America/New_York' },
]

/** As many as are remembered. The oldest found is forgotten to make room. */
const MAX_KNOWN = 5000

const known = new Map<string, Place>(DEFAULT_PLACES.map((p) => [placeId(p), p]))
const defaults = new Set(known.keys())

/** Remember places the geocoder answered with. */
export function remember(places: readonly Place[]): void {
  for (const place of places) {
    const id = placeId(place)
    known.delete(id)
    known.set(id, place)
  }
  for (const id of known.keys()) {
    if (known.size <= MAX_KNOWN) break
    if (!defaults.has(id)) known.delete(id)
  }
}

/** The place an id names, when the server knows it. */
export const knownPlace = (id: string): Place | undefined => known.get(id)
