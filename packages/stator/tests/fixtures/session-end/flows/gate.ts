import { defineFlow, endSessions } from '../../../../src/engine/flow.ts'
import GateMachine from '../machines/gate.ts'

/** Every session of the person the gate named is ended. */
export const cutOff = defineFlow({
  from: GateMachine,
  event: 'cut',
  send: (cut) => endSessions<{ userId: string }>({ userId: cut.userId }),
})
