import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'
import type { Claims } from './staff.ts'

/** A session machine for staff alone: each staff session has its own, and no
 *  other session is handed one. */
export default defineMachine({
  name: 'StaffDesk',
  lifecycle: 'session',
  access: (claims: Claims | undefined) => claims?.role === 'staff',
  events: events({ STAMP: browserAllowed() }),
  context: { stamps: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        STAMP: (ctx) => {
          ctx.stamps += 1
        },
      },
    },
  },
  selectors: { stamps: (ctx) => ctx.stamps },
})
