import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

export default defineMachine({
  name: 'PrefsMachine',
  lifecycle: 'session',
  events: events({ SET: browserAllowed(payload<{ theme: string }>()) }),
  context: { theme: 'light' },
  initial: 'ready',
  states: {
    ready: {
      on: {
        SET: (ctx, ev) => {
          ctx.theme = ev.theme
        },
      },
    },
  },
  selectors: { theme: (ctx) => ctx.theme },
})
