import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'

export default defineMachine({
  name: 'CounterMachine',
  lifecycle: 'session',
  // Neither event carries a payload, so this app needs no validator.
  events: events({ INCREMENT: browserAllowed(), RESET: browserAllowed() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        INCREMENT: (ctx) => {
          ctx.count += 1
        },
        RESET: (ctx) => {
          ctx.count = 0
        },
      },
    },
  },
  selectors: {
    count: (ctx) => ctx.count,
    label: (ctx) => `count is ${ctx.count}`,
  },
})
