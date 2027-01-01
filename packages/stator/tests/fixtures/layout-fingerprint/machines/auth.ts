import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'AuthMachine',
  lifecycle: 'session',
  events: events({ LOGIN: browserAllowed(), LOGOUT: browserAllowed() }),
  context: { signedIn: false, name: '' },
  initial: 'ready',
  states: {
    ready: {
      on: {
        LOGIN: (ctx) => {
          ctx.signedIn = true
          ctx.name = 'Ada'
        },
        LOGOUT: (ctx) => {
          ctx.signedIn = false
          ctx.name = ''
        },
      },
    },
  },
  selectors: { signedIn: (ctx) => ctx.signedIn, name: (ctx) => ctx.name },
})
