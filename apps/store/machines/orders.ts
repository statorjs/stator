import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import CartMachine from './cart.ts'

export interface OrderRecord {
  receiptId: string
  amountCents: number
  summary: string
  placedAt: number
}

/** The order log for the admin feed — deliberately PII-free: receipt, items
 *  summary, amount, timestamp. Persisted; capped at the last 50. */
export default defineMachine({
  name: 'OrdersMachine',
  lifecycle: 'shared',
  // The demo's order feed is open, and holds nothing personal.
  access: () => true,
  persist: true,
  // Delivered by the subscription below and by this machine's own timer.
  events: events({
    ORDER_PLACED: serverOnly<{ receiptId: string; amountCents: number; summary: string }>(),
    TIDE_RESET: serverOnly(),
  }),
  context: { orders: [] as OrderRecord[] },
  initial: 'logging',
  states: {
    logging: {
      on: {
        ORDER_PLACED: {
          do: (ctx, ev) => {
            ctx.orders.unshift({
              receiptId: ev.receiptId,
              amountCents: ev.amountCents,
              summary: ev.summary,
              placedAt: Date.now(),
            })
            if (ctx.orders.length > 50) ctx.orders.length = 50
          },
        },
        TIDE_RESET: {
          do: (ctx) => {
            ctx.orders.length = 0
          },
        },
      },
    },
  },
  subscribes: [{ from: CartMachine, event: 'orderPlaced', dispatch: 'ORDER_PLACED' }],
  selectors: {
    recent: (ctx) => ctx.orders,
    total: (ctx) => ctx.orders.length,
  },
})
