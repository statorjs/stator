import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'

export default defineMachine({
  name: 'Visitor',
  lifecycle: 'session',
  events: events({ NOTE: browserAllowed() }),
  emits: { noted: null },
  context: { notes: 0 },
  initial: 'here',
  states: {
    here: { on: { NOTE: { emit: 'noted', do: (ctx) => void ctx.notes++ } } },
  },
  selectors: { notes: (ctx) => ctx.notes },
})
