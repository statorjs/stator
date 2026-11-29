import { defineMachine } from '../../../../src/server/define-machine.ts'
import Base from './base.ts'

const Consumer = defineMachine({
  name: 'ConsumerMachine',
  lifecycle: 'session',
  peers: [Base],
  context: {},
  initial: 'a',
  states: { a: {} },
  selectors: { seen: (_ctx, { peers }) => peers.BaseMachine.n },
})

// A definition copied into a plain object, not passed back to defineMachine:
// the copy has `peers` and no `reads`, since the alias is not enumerable.
export default { ...Consumer, name: 'CopyMachine' as const }
