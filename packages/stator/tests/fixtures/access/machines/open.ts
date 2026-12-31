import {
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../../../../src/server/define-machine.ts'

/** Anyone may reach it. `RESET` is the app's own. */
export default defineMachine({
  name: 'OpenMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ BUMP: browserAllowed(), RESET: serverOnly<Record<never, never>>() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        BUMP: (ctx) => {
          ctx.count += 1
        },
        RESET: (ctx) => {
          ctx.count = 0
        },
      },
    },
  },
  selectors: { count: (ctx) => ctx.count },
})
