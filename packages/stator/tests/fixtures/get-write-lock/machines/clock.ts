import { defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'ClockMachine',
  lifecycle: 'app',
  events: events({ TICK: null }),
  context: { ticks: 0 },
  initial: 'running',
  states: { running: {} },
  selectors: { ticks: (ctx) => ctx.ticks },
})
