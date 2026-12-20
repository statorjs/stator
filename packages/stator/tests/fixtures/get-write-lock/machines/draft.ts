import { defineMachine } from '../../../../src/server/define-machine.ts'

type Events = { type: 'ADD' } | { type: 'EXPIRE' }

// The `after` timer on the initial state is what makes a GET save this machine
// the first time a session reads it. The delay is long enough never to fire in
// a test. ADD is the commit a racing POST makes.
export default defineMachine({
  name: 'DraftMachine',
  lifecycle: 'session',
  events: {} as Events,
  context: { count: 0 },
  initial: 'open',
  states: {
    open: {
      after: [{ delay: 3_600_000, send: { type: 'EXPIRE' } }],
      on: {
        ADD: {
          do: (ctx) => {
            ctx.count += 1
          },
        },
        EXPIRE: { to: 'expired' },
      },
    },
    expired: {},
  },
  selectors: { count: (ctx) => ctx.count },
})
