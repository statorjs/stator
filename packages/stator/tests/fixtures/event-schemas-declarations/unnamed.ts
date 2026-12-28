// The same machine without the import: the declaration cannot name the key.
import { defineMachine, events, serverOnly } from '../../../src/engine/index.ts'

export default defineMachine({
  name: 'LibraryMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ TICK: serverOnly(), DONE: serverOnly<{ n: number }>() }),
  context: { n: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        DONE: (ctx, ev) => {
          ctx.n = ev.n
        },
      },
    },
  },
})
