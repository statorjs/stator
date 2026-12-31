import { browserAllowed, defineMachine, events } from '../../../src/server/define-machine.ts'
import { payload } from '../../helpers/payload.ts'

export default defineMachine({
  name: 'BoardMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ BUMP: browserAllowed(payload<{ by?: number }>()) }),
  context: { total: 0 },
  initial: 'ready',
  states: {
    ready: {
      on: {
        BUMP: (ctx, ev) => {
          ctx.total += ev.by ?? 1
        },
      },
    },
  },
  selectors: { total: (ctx) => ctx.total },
})
