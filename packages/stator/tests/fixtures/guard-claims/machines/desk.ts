import {
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../../../../src/server/define-machine.ts'

type Staff = { role: 'admin' | 'viewer' }
type Events = { type: 'SAVE' } | { type: 'EXPORT' } | { type: 'EXPORTED' }

// A desk only an admin may change. The role is read from the session's
// claims, in the guard, with no copy of it held in a machine.
export default defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: events({ SAVE: browserAllowed(), EXPORT: browserAllowed(), EXPORTED: serverOnly() }),
  refusals: {} as 'forbidden',
  context: { saves: 0, exports: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        SAVE: {
          when: (_ctx, _ev, { claims, refuse }) =>
            claims<Staff>()?.role === 'admin' || refuse('forbidden'),
          do: (ctx) => {
            ctx.saves += 1
          },
        },
        // The effect's completion comes back with no request around it, and
        // its guard reads the claims the session has stored.
        EXPORT: { effect: async (): Promise<Events> => ({ type: 'EXPORTED' }) },
        EXPORTED: {
          when: (_ctx, _ev, { claims }) => claims<Staff>()?.role === 'admin',
          do: (ctx) => {
            ctx.exports += 1
          },
        },
      },
    },
  },
  selectors: { saves: (ctx) => ctx.saves, exports: (ctx) => ctx.exports },
})
