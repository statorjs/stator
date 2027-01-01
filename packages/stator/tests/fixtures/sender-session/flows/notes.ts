import { defineFlow, to } from '../../../../src/engine/flow.ts'
import Ballot from '../machines/ballot.ts'
import Visitor from '../machines/visitor.ts'

export const noted = defineFlow({
  from: Visitor,
  event: 'noted',
  send: () => to(Ballot, { type: 'NOTED' }),
})
