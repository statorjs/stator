import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'

/** A machine of the app that no page here imports. `CLEAR` is also an event
 *  the cart's pages send, so only the machine can tell the two apart. */
export default defineMachine({
  name: 'LedgerMachine',
  lifecycle: 'session',
  events: events({ CLEAR: browserAllowed() }),
  context: { cleared: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        CLEAR: (ctx) => {
          ctx.cleared += 1
        },
      },
    },
  },
  selectors: {},
})
