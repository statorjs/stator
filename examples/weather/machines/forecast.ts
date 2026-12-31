import { defineMachine, events, type StandardSchemaV1, serverOnly } from '@statorjs/stator/machine'
import { knownPlace } from '../lib/known-places.ts'
import { type AirQuality, type Forecast, fetchAirQuality, fetchForecast } from '../lib/open-meteo.ts'

/**
 * One place's forecast: an instance for each place somebody is looking at.
 *
 * `load` fetches the forecast before the first page that names the place is
 * rendered, so no page is ever shown empty. While the instance is held it
 * fetches again on its own timer. It is held while a live page that named it
 * is open, and let go a minute after the last one closes, which cancels the
 * timer. Nobody looking means nothing fetched, with no clock in the browser
 * and nothing to stop by hand.
 *
 * Everybody who opens the same place reads the same instance, so ten tabs on
 * London cost one fetch a cycle.
 *
 * WHO MAY START ONE. `access` lets anyone in, since a forecast is the same
 * for every visitor. So `load` is the guard: it answers only for a place the
 * server already knows (`lib/known-places.ts`), and for any other key it
 * answers `undefined`, which is a page that is not found. Without that, any
 * id typed into a URL would have the server fetch those coordinates.
 */

export interface PlaceData {
  status: 'ready' | 'error'
  forecast: Forecast | null
  aqi: AirQuality | null
  updatedAt: number
}

/** A place id as `placeId` makes one: latitude and longitude, three places each. */
const PlaceKey: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'weather',
    validate: (raw) =>
      typeof raw === 'string' && /^-?\d{1,2}\.\d{3}_-?\d{1,3}\.\d{3}$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'not a place id' }] },
  },
}

/** How often a place somebody is watching is fetched again. */
export const POLL_MS = 15 * 60_000
/** A forecast fresher than this is not fetched again, however often it is asked. */
export const MIN_REFRESH_MS = 30_000

async function fetchPlace(lat: number, lon: number): Promise<PlaceData> {
  try {
    const [forecast, aqi] = await Promise.all([
      fetchForecast(lat, lon),
      fetchAirQuality(lat, lon).catch(() => null), // AQI is best-effort
    ])
    return { status: 'ready', forecast, aqi, updatedAt: Date.now() }
  } catch {
    return { status: 'error', forecast: null, aqi: null, updatedAt: Date.now() }
  }
}

// Every event is the server's. POLL is this machine's own timer, REFRESH is
// sent by a flow when a visitor asks (`flows/weather.ts`), and LOADED is the
// fetch finishing. A browser sends this machine nothing.
const ForecastEvents = events({
  POLL: serverOnly(),
  REFRESH: serverOnly(),
  LOADED: serverOnly<{ data: PlaceData }>(),
})
type ForecastEvent = typeof ForecastEvents

interface Ctx {
  data: PlaceData | undefined
}

/** Fetch the instance's own place. The key is the place, and it was known
 *  when the instance was loaded. */
const refetch = async (
  _ctx: Ctx,
  _ev: unknown,
  meta: { key: string },
): Promise<ForecastEvent | null> => {
  const place = knownPlace(meta.key)
  if (!place) return null
  return { type: 'LOADED', data: await fetchPlace(place.lat, place.lon) }
}

export default defineMachine({
  name: 'Forecast',
  lifecycle: 'shared',
  key: PlaceKey,
  // Forecasts are the same for every visitor. `load` decides which exist.
  access: () => true,
  load: async (key) => {
    const place = knownPlace(key)
    if (!place) return undefined
    return { context: { data: await fetchPlace(place.lat, place.lon) } }
  },
  events: ForecastEvents,
  context: { data: undefined } as Ctx,
  initial: 'watching',
  states: {
    watching: {
      // The instance's own timer does not keep it in memory. When nobody is
      // watching, the instance is let go and this stops with it.
      after: [{ delay: POLL_MS, send: { type: 'POLL' } }],
      on: {
        POLL: { to: 'fetching', effect: refetch },
        REFRESH: {
          // A visitor pressing refresh over and over costs nothing.
          when: (ctx) => !ctx.data || Date.now() - ctx.data.updatedAt > MIN_REFRESH_MS,
          to: 'fetching',
          effect: refetch,
        },
      },
    },
    fetching: {
      on: {
        LOADED: {
          to: 'watching',
          do: (ctx, ev) => {
            ctx.data = ev.data
          },
        },
      },
    },
  },
  selectors: {
    data: (ctx) => ctx.data,
    updatedAt: (ctx) => ctx.data?.updatedAt ?? 0,
  },
})
