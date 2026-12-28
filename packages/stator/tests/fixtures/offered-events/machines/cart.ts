import { defineMachine, events } from '../../../../src/engine/index.ts'
import { payload } from '../../../helpers/payload.ts'

/** `CHARGE_OK` and `CHARGE_TIMEOUT` are what an effect and a timer would
 *  report. Neither is listed `serverOnly`: the gate is what refuses them. */
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({
    ADD: payload<{ id: string }>(),
    REMOVE: payload<{ id: string }>(),
    CLEAR: null,
    CHECKOUT: null,
    CHARGE_OK: null,
    CHARGE_TIMEOUT: null,
    PING: null,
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
