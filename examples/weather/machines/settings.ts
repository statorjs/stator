import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

/**
 * Server-canonical display preferences. Because this is a `session` machine, the
 * choice persists per visitor (through the Store) and — the standout part —
 * syncs live across every open tab over SSE: toggle units in one tab and the
 * others reformat instantly, with no client-side state.
 *
 * Every tile reads this machine together with its place's forecast record,
 * so every formatted temperature and time re-renders when a preference
 * changes.
 */

const UNITS = ['metric', 'imperial'] as const
const CLOCKS = ['12h', '24h'] as const
export type Units = (typeof UNITS)[number]
export type Clock = (typeof CLOCKS)[number]

/** The app's starting preferences. Change these two to ship different defaults
 *  (e.g. `'imperial'` / `'12h'`). */
export const DEFAULT_UNITS: Units = 'metric'
export const DEFAULT_CLOCK: Clock = '24h'

interface Ctx {
  units: Units
  clock: Clock
}

export default defineMachine({
  name: 'SettingsMachine',
  lifecycle: 'session',
  // Each schema admits only the listed values, so a handler never sees
  // anything else.
  events: events({
    SET_UNITS: browserAllowed(v.object({ units: v.picklist(UNITS) })),
    SET_CLOCK: browserAllowed(v.object({ clock: v.picklist(CLOCKS) })),
  }),
  context: { units: DEFAULT_UNITS, clock: DEFAULT_CLOCK } as Ctx,
  initial: 'ready',
  states: {
    ready: {
      on: {
        SET_UNITS: (ctx, ev) => {
          ctx.units = ev.units
        },
        SET_CLOCK: (ctx, ev) => {
          ctx.clock = ev.clock
        },
      },
    },
  },
  selectors: {
    units: (ctx) => ctx.units,
    clock: (ctx) => ctx.clock,
  },
})
