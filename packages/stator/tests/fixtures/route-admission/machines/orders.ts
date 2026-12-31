import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

export default defineMachine({
  name: 'OrdersMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ ADD: browserAllowed(payload<{ note: string }>()) }),
  context: { notes: ['order 1001: Ada Lovelace, 12 Analytical Row'] },
  initial: 'ready',
  states: {
    ready: {
      on: {
        ADD: (ctx, ev) => {
          ctx.notes.push(ev.note)
        },
      },
    },
  },
  selectors: { latest: (ctx) => ctx.notes[ctx.notes.length - 1] },
})
