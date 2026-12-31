import { browser, defineMachine, events } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'ClockMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ TICK: browser() }),
  context: { ticks: 0 },
  initial: 'running',
  states: { running: {} },
  selectors: { ticks: (ctx) => ctx.ticks },
})
