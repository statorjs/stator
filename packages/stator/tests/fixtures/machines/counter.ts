import { browserAllowed, defineMachine, events } from '../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'CounterMachine',
  lifecycle: 'session',
  events: events({ INCREMENT: browserAllowed(), DECREMENT: browserAllowed() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        INCREMENT: (ctx) => {
          ctx.count += 1
        },
        DECREMENT: (ctx) => {
          ctx.count -= 1
        },
      },
    },
  },
  selectors: {
    count: (ctx) => ctx.count,
    label: (ctx) => `count is ${ctx.count}`,
  },
})
