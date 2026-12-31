import { browserAllowed, defineMachine, events, serverOnly } from '../../../../src/engine/index.ts'

export default defineMachine({
  name: 'Ledger',
  lifecycle: 'shared',
  access: () => true,
  events: events({ HOOKED: serverOnly(), NOTED: browserAllowed() }),
  context: { hooked: 0, noted: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        HOOKED: { do: (ctx) => void ctx.hooked++ },
        NOTED: { do: (ctx) => void ctx.noted++ },
      },
    },
  },
  selectors: { hooked: (ctx) => ctx.hooked, noted: (ctx) => ctx.noted },
})
