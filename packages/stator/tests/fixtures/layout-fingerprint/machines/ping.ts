import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'PingMachine',
  lifecycle: 'session',
  events: events({ PING: browserAllowed() }),
  emits: { pinged: null },
  context: { sent: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        PING: {
          do: (ctx) => {
            ctx.sent += 1
          },
          emit: 'pinged',
        },
      },
    },
  },
  selectors: { sent: (ctx) => ctx.sent },
})
