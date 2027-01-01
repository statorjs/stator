import { defineMachine, events, serverOnly } from '../../../../src/server/define-machine.ts'

/** No access rule: the app's own, reached by no browser. */
export default defineMachine({
  name: 'ClosedMachine',
  lifecycle: 'shared',
  events: events({ TICK: serverOnly() }),
  context: { ticks: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        TICK: (ctx) => {
          ctx.ticks += 1
        },
      },
    },
  },
  selectors: { ticks: (ctx) => ctx.ticks },
})
