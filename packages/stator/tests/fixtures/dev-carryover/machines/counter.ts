import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { STEP } from '../lib/step.ts'

export default defineMachine({
  name: 'CarryCounterMachine',
  lifecycle: 'session',
  events: events({ INCREMENT: browserAllowed() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        INCREMENT: (ctx) => {
          ctx.count += STEP
        },
      },
    },
  },
  selectors: {
    count: (ctx) => ctx.count,
    label: (ctx) => `count is ${ctx.count}`,
  },
})
