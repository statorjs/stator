import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { forecasts } from '../collections/forecasts.ts'
import { fetchAirQuality, fetchForecast } from '../lib/open-meteo.ts'
import WeatherMachine from './weather.ts'

/**
 * The fetch POLICY for the shared forecasts: which places are being fetched,
 * and whether a request is worth a fetch at all. The forecasts themselves are
 * records in the `forecasts` collection, written by this machine's effect and
 * read by pages directly. This machine never holds one.
 *
 * It owns no clock. Refresh cadence lives on the CLIENT (the `refresh-clock`
 * island ticks while a tab is visible: hidden tabs stop asking, closed tabs
 * can't). The `REFRESH` guard drops requests whose places are all fresh or
 * already being fetched, so ten tabs ticking in the same window cost one
 * upstream fetch, and a spam-clicked refresh button costs nothing.
 *
 * No `after` loop means no polling for abandoned sessions and nothing to
 * stop: zero demand is simply the absence of REFRESH events. Nothing here is
 * persisted. The collection, the in-flight marks and the process die together,
 * and a restart refetches on the first tick.
 */

interface PlaceReq {
  id: string
  lat: number
  lon: number
}

interface Ctx {
  /** Place ids with a fetch in flight. Drives the app bar spinner: an APP
   *  machine's changes fan out to every connection, so all tabs of all
   *  sessions see a refresh happening, whoever asked for it. */
  fetching: string[]
}

// REFRESH arrives through the subscription below and LOADED is the fetch
// effect's completion. Neither is sent by a browser.
const CacheEvents = events({
  REFRESH: serverOnly<{ places: PlaceReq[]; sourceSessionId?: string }>(),
  LOADED: serverOnly<{ ids: string[] }>(),
})
// Named so the fetch effect's return type can say it.
type CacheEvent = typeof CacheEvents

/** Server-side rate floor: a place fresher than this is never refetched, no
 *  matter how many clients ask. The clock is the client's. The policy is ours. */
const MIN_REFRESH_MS = 30_000

const staleRequested = (
  ctx: Ctx,
  places: PlaceReq[],
  updatedAt: (id: string) => number | undefined,
): PlaceReq[] =>
  places.filter((p) => {
    if (ctx.fetching.includes(p.id)) return false // already on its way
    const at = updatedAt(p.id)
    return at === undefined || Date.now() - at > MIN_REFRESH_MS
  })

export default defineMachine({
  name: 'ForecastCache',
  lifecycle: 'shared',
  // Forecasts are the same for every visitor.
  access: () => true,
  events: CacheEvents,
  // The guard consults the records through a view that cannot write.
  peers: [forecasts],
  // A browser sends this machine nothing: every event is `serverOnly`. The
  // refresh path is client → session machine → emit → this subscription
  // (sourceSessionId injected).
  subscribes: [{ from: WeatherMachine, event: 'REFRESH_REQUESTED', dispatch: 'REFRESH' }],
  context: { fetching: [] } as Ctx,
  initial: 'watching',
  states: {
    watching: {
      on: {
        REFRESH: {
          // The policy gate: nothing stale and nothing new ⇒ the event is
          // dropped before it commits. No fan-out, no fetch, no cost.
          when: (ctx, ev, { peers }) =>
            staleRequested(ctx, ev.places, (id) => peers.forecasts.get(id)?.updatedAt).length > 0,
          do: (ctx, ev, { peers }) => {
            const stale = staleRequested(ctx, ev.places, (id) => peers.forecasts.get(id)?.updatedAt)
            for (const p of stale) ctx.fetching.push(p.id)
          },
          // The effect is where a record is written: each forecast goes into
          // the collection, and the machine is told only which ids are done.
          // At-most-once is fine here. A fetch lost to a crash is healed by
          // the next client tick asking again.
          effect: async (ctx, ev): Promise<CacheEvent | null> => {
            const wanted = ev.places.filter((p) => ctx.fetching.includes(p.id))
            await Promise.all(
              wanted.map(async (p) => {
                try {
                  const [forecast, aqi] = await Promise.all([
                    fetchForecast(p.lat, p.lon),
                    fetchAirQuality(p.lat, p.lon).catch(() => null), // AQI is best-effort
                  ])
                  forecasts.set(p.id, { status: 'ready', forecast, aqi, updatedAt: Date.now() })
                } catch {
                  forecasts.set(p.id, {
                    status: 'error',
                    forecast: null,
                    aqi: null,
                    updatedAt: Date.now(),
                  })
                }
              }),
            )
            return { type: 'LOADED', ids: wanted.map((p) => p.id) }
          },
        },
        LOADED: {
          do: (ctx, ev) => {
            ctx.fetching = ctx.fetching.filter((id) => !ev.ids.includes(id))
          },
        },
      },
    },
  },
  selectors: {
    fetchingIds: (ctx) => ctx.fetching,
  },
})
