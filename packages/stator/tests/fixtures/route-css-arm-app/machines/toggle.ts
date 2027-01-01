import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'ToggleMachine',
  lifecycle: 'session',
  events: events({ FLIP: browserAllowed() }),
  context: { status: 'loading' as 'loading' | 'ready' },
  initial: 'idle',
  states: {
    idle: {
      on: {
        FLIP: (ctx) => {
          ctx.status = ctx.status === 'loading' ? 'ready' : 'loading'
        },
      },
    },
  },
  selectors: {
    status: (ctx) => ctx.status,
  },
})
