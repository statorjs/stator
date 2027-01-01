import { defineMachine, events, serverOnly } from '../../../../src/server/define-machine.ts'

// The `after` timer sits on the INITIAL state and nothing else moves the
// machine: no entry effect, and no page sends it an event.
export default defineMachine({
  name: 'SessionCountdownMachine',
  lifecycle: 'session',
  events: events({ ELAPSED: serverOnly() }),
  context: { status: 'waiting' },
  initial: 'waiting',
  states: {
    waiting: {
      after: [{ delay: 20, send: { type: 'ELAPSED' } }],
      on: {
        ELAPSED: {
          to: 'elapsed',
          do: (ctx) => {
            ctx.status = 'elapsed'
          },
        },
      },
    },
    elapsed: {},
  },
  selectors: { status: (ctx) => ctx.status },
})
