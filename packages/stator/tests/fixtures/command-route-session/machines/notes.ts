import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'

export default defineMachine({
  name: 'Notes',
  lifecycle: 'session',
  events: events({ ADD: browserAllowed() }),
  context: { count: 0 },
  initial: 'open',
  states: { open: { on: { ADD: { do: (ctx) => void ctx.count++ } } } },
  selectors: { count: (ctx) => ctx.count },
})
