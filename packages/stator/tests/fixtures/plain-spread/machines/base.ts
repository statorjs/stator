import { defineMachine } from '../../../../src/server/define-machine.ts'

export default defineMachine({
  name: 'BaseMachine',
  lifecycle: 'app',
  context: { n: 7 },
  initial: 'a',
  states: { a: {} },
  selectors: { n: (ctx) => ctx.n },
})
