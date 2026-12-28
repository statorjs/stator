import { defineMachine, events } from '../../../../src/server/define-machine.ts'

// Trivial session machine: a POST target for the "defer thunk is not re-run on
// /__events" test. PING commits (action-only) so the event is genuinely handled.
export default defineMachine({
  name: 'Pinger',
  lifecycle: 'session',
  events: events({ PING: null }),
  context: { pings: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        PING: {
          do: (ctx) => {
            ctx.pings += 1
          },
        },
      },
    },
  },
  selectors: { pings: (ctx) => ctx.pings },
})
