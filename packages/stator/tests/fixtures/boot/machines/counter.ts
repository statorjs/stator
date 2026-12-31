import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

// App-lifecycle singleton — a boot hook dispatches BUMP into it, and a route
// renders the count, so a test can observe that boot's dispatch landed.

export default defineMachine({
  name: 'BootCounter',
  lifecycle: 'shared',
  access: () => true,
  events: events({ BUMP: browserAllowed() }),
  context: { count: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        BUMP: {
          to: 'idle',
          do: (ctx) => {
            ctx.count += 1
          },
        },
      },
    },
  },
  selectors: { count: (ctx) => ctx.count },
})
