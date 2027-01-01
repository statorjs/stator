import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

/** Events as a type only: nothing is validated, as in 3.1. */
export default defineMachine({
  name: 'PlainDesk',
  lifecycle: 'session',
  events: events({ NOTE: browserAllowed(payload<{ text: string }>()) }),
  context: { log: [] as string[] },
  initial: 'open',
  states: {
    open: {
      on: {
        NOTE: (ctx, ev) => {
          ctx.log.push(`NOTE ${Object.keys(ev).sort().join(',')} ${typeof ev.text}`)
        },
      },
    },
  },
  selectors: { log: (ctx) => ctx.log.join(' | ') || 'empty' },
})
