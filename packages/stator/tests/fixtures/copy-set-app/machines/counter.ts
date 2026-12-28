import { defineMachine, events } from '../../../../src/engine/index.ts'

export default defineMachine({
  name: 'CounterMachine',
  lifecycle: 'session',
  events: events({ BUMP: null }),
  context: { n: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        BUMP: (ctx: { n: number }) => {
          ctx.n += 1
        },
      },
    },
  },
})
