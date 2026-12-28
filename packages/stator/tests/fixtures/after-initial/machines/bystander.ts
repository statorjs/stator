import { defineMachine, events } from '../../../../src/server/define-machine.ts'

// A machine a page can send an event to, so a request can commit something
// that is not the countdown.
export default defineMachine({
  name: 'BystanderMachine',
  lifecycle: 'session',
  events: events({ POKE: null }),
  context: { pokes: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        POKE: {
          do: (ctx) => {
            ctx.pokes += 1
          },
        },
      },
    },
  },
  selectors: { pokes: (ctx) => ctx.pokes },
})
