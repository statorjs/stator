import { defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'
import Ping from './ping.ts'

export default defineMachine({
  name: 'BoardMachine',
  lifecycle: 'shared',
  access: () => true,
  subscribes: [{ from: Ping, event: 'pinged', dispatch: 'BUMP' }],
  events: events({ BUMP: payload<{ by?: number }>() }),
  context: { total: 7, members: 42 },
  initial: 'ready',
  states: {
    ready: {
      on: {
        BUMP: (ctx, ev) => {
          ctx.total += ev.by ?? 1
          ctx.members += 100
        },
      },
    },
  },
  selectors: { total: (ctx) => ctx.total, members: (ctx) => ctx.members },
})
