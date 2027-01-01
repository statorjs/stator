import { browserAllowed, defineMachine, events } from '../../../../src/engine/index.ts'
import { payload } from '../../../helpers/payload.ts'

/** `CHARGE_OK` and `CHARGE_TIMEOUT` are what an effect and a timer would
 *  report. Neither is listed `serverOnly`: the gate is what refuses them. */
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({
    ADD: browserAllowed(payload<{ id: string }>()),
    REMOVE: browserAllowed(payload<{ id: string }>()),
    CLEAR: browserAllowed(),
    CHECKOUT: browserAllowed(),
    CHARGE_OK: browserAllowed(),
    CHARGE_TIMEOUT: browserAllowed(),
    PING: browserAllowed(),
  }),
  context: { ids: [] as string[], paid: false },
  initial: 'idle',
  states: {
    idle: {
      on: {
        ADD: (ctx, ev) => void ctx.ids.push(ev.id),
        REMOVE: (ctx, ev) => {
          ctx.ids = ctx.ids.filter((id) => id !== ev.id)
        },
        CLEAR: (ctx) => {
          ctx.ids = []
        },
        CHECKOUT: { to: 'paying' },
        PING: () => {},
      },
    },
    paying: {
      on: {
        CHARGE_OK: {
          to: 'idle',
          do: (ctx) => {
            ctx.paid = true
          },
        },
        CHARGE_TIMEOUT: { to: 'idle' },
      },
    },
  },
  selectors: { count: (ctx) => ctx.ids.length, ids: (ctx) => ctx.ids },
})
