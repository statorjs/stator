import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'

// App-lifecycle machine: its live snapshot appears in the inspect payload for
// every caller (process-global), unlike session machines.
export default defineMachine({
  name: 'TickerMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ TICK: browserAllowed() }),
  context: { ticks: 0 },
  initial: 'running',
  states: {
    running: {
      on: {
        TICK: (ctx) => {
          ctx.ticks += 1
        },
      },
    },
  },
  selectors: {
    ticks: (ctx) => ctx.ticks,
  },
})
