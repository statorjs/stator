import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { DEFAULT_PLACES as KNOWN_DEFAULTS } from '../lib/known-places.ts'
import { type Place, placeId } from '../lib/open-meteo.ts'

/**
 * The DOMAIN machine: which places this session keeps. It owns no forecast
 * and no clock. A forecast is the `Forecast` machine's, one instance for a
 * place, and which place a visitor is looking at is the URL's to say.
 *
 * Coordinates never come from the wire. A browser picks a search result by
 * its position (`SearchMachine`'s `PICK`); the place itself, with the
 * coordinates the server will fetch, comes from the geocoder's results held
 * in that machine and arrives here as `ADD_PLACE`, which is `serverOnly`.
 *
 * Two transitions send the page somewhere. A place that was added is shown,
 * and a visitor who removes the place they are looking at is shown another.
 */

export interface SavedPlace extends Place {
  id: string
}

export const DEFAULT_PLACES: SavedPlace[] = KNOWN_DEFAULTS.map((p) => ({ ...p, id: placeId(p) }))

/** A session's list is bounded, so the cache it feeds is too. */
export const MAX_PLACES = 12

interface Ctx {
  places: SavedPlace[]
}

const ById = v.object({ id: v.string() })

/** The page for one place. */
export const placePath = (id: string): `/${string}` => `/place/${id}`

export default defineMachine({
  name: 'WeatherMachine',
  lifecycle: 'session',
  events: events({
    // Only a flow sends this (`flows/weather.ts`); a browser may not.
    ADD_PLACE: serverOnly<{ place: Place }>(),
    // `viewing` is the place whose page the visitor is on.
    REMOVE_PLACE: browserAllowed(v.object({ id: v.string(), viewing: v.string() })),
    REVALIDATE: browserAllowed(ById),
  }),
  emits: {
    // Ask for one of this session's places to be fetched again. The forecast
    // machine decides whether it is stale enough, so asking is always safe.
    REFRESH_REQUESTED: { payload: (_ctx: Ctx, ev: { id: string }) => ({ id: ev.id }) },
  },
  context: { places: DEFAULT_PLACES } as Ctx,
  initial: 'ready',
  states: {
    ready: {
      on: {
        REVALIDATE: {
          // A visitor may ask about their own places and no others.
          when: (ctx, ev) => ctx.places.some((p) => p.id === ev.id),
          emit: 'REFRESH_REQUESTED',
        },
        ADD_PLACE: {
          do: (ctx, ev) => {
            const id = placeId(ev.place)
            if (ctx.places.some((p) => p.id === id)) return
            if (ctx.places.length >= MAX_PLACES) return
            ctx.places.push({ ...ev.place, id })
          },
          // Show the place that was picked, if the list has it.
          navigate: (ctx, ev) => {
            const id = placeId(ev.place)
            return ctx.places.some((p) => p.id === id) ? placePath(id) : undefined
          },
        },
        REMOVE_PLACE: {
          // Always keep at least one.
          when: (ctx, ev) => ctx.places.length > 1 && ctx.places.some((p) => p.id === ev.id),
          do: (ctx, ev) => {
            ctx.places = ctx.places.filter((p) => p.id !== ev.id)
          },
          // The place on screen is gone: show the first that is left.
          navigate: (ctx, ev) => (ev.viewing === ev.id ? placePath(ctx.places[0]!.id) : undefined),
        },
      },
    },
  },
  selectors: {
    places: (ctx) => ctx.places,
    has: (ctx) => (id: string) => ctx.places.some((p) => p.id === id),
    place: (ctx) => (id: string) => ctx.places.find((p) => p.id === id) ?? null,
  },
})
