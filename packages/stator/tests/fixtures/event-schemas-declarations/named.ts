// A library's machine file: it imports the key the `events()` union carries,
// so the declaration emitted for the exported machine can name it.
// biome-ignore lint/correctness/noUnusedImports: the emitted declaration names it
import { type CHECKED, defineMachine, events, serverOnly } from '../../../src/engine/index.ts'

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
