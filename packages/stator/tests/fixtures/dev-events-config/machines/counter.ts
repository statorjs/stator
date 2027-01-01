import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'

export default defineMachine({
  name: 'CounterMachine',
  lifecycle: 'session',
  events: events({ BUMP: browserAllowed() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        BUMP: (ctx) => {
          ctx.count += 1
        },
      },
    },
  },
  selectors: { count: (ctx) => ctx.count },
})
