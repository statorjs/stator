import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'TallyMachine',
  lifecycle: 'shared',
  access: () => true,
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
