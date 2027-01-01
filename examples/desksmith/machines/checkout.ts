import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { chargeCard } from '../lib/payments.ts'

type CheckoutContext = {
  shippingName: string
  shippingAddress: string
  paymentLast4: string
  orderNumber: string | null
  error: string
}

// What each step's form sends. The schema is the door: a blank name or a card
// that is not four digits is refused before the machine sees it, and the form
// shows the message beside the field.
const Shipping = v.object({
  name: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'Who is this going to?'),
    v.maxLength(80, 'Names fit in 80 characters.'),
  ),
  address: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'Where should it go?'),
    v.maxLength(200, 'Addresses fit in 200 characters.'),
  ),
})

const Payment = v.object({
  card: v.pipe(v.string(), v.regex(/^\d{4}$/, 'Enter the last four digits of the card.')),
})

const CheckoutEvents = events({
  SUBMIT_SHIPPING: browserAllowed(Shipping),
  SUBMIT_PAYMENT: browserAllowed(Payment),
  // The charge effect and the timeout report these; a browser may not send
  // them. They are typed and need no validator.
  CHARGE_OK: serverOnly<{ receipt: string }>(),
  CHARGE_FAILED: serverOnly<{ reason: string }>(),
  CHARGE_TIMEOUT: serverOnly(),
  BACK: browserAllowed(),
  RESET: browserAllowed(),
})
// Named so the charge effect's return type can say it.
type CheckoutEvent = typeof CheckoutEvents

export default defineMachine({
  name: 'CheckoutMachine',
  lifecycle: 'session',
  events: CheckoutEvents,
  emits: ['ORDER_PLACED'],

  context: {
    shippingName: '',
    shippingAddress: '',
    paymentLast4: '',
    orderNumber: null,
    error: '',
  } as CheckoutContext,

  initial: 'shipping',
  states: {
    shipping: {
      on: {
        SUBMIT_SHIPPING: {
          to: 'payment',
          do: (ctx, ev) => {
            ctx.shippingName = ev.name
            ctx.shippingAddress = ev.address
          },
        },
      },
    },
    payment: {
      on: {
        BACK: { to: 'shipping' },
        SUBMIT_PAYMENT: {
          // Pending state now, completion event later — the one pattern for
          // all async work. The charge is a COMMAND-role transition effect:
          // at-most-once, never re-invoked (see the effects guide).
          to: 'placing',
          do: (ctx, ev) => {
            ctx.paymentLast4 = ev.card
            ctx.error = ''
          },
          effect: async (_ctx, ev, meta): Promise<CheckoutEvent | null> => {
            try {
              const res = await chargeCard(ev.card, meta.effectId)
              return { type: 'CHARGE_OK', receipt: res.receipt }
            } catch {
              return { type: 'CHARGE_FAILED', reason: 'card declined' }
            }
          },
        },
      },
    },
    placing: {
      // The rescue: a completion that never arrives (crashed processor, lost
      // response) must not strand the user in `placing` forever. One `after`
      // bounds the wait, and the countdown re-arms across hydration, so even
      // a server restart can't kill it.
      after: [{ delay: 8_000, send: { type: 'CHARGE_TIMEOUT' } }],
      on: {
        CHARGE_OK: {
          to: 'complete',
          do: (ctx, ev) => {
            ctx.orderNumber = ev.receipt
          },
          emit: 'ORDER_PLACED',
        },
        CHARGE_FAILED: {
          to: 'payment',
          do: (ctx, ev) => {
            ctx.error = ev.reason
          },
        },
        CHARGE_TIMEOUT: {
          to: 'payment',
          do: (ctx) => {
            ctx.error = 'the payment processor never answered — nothing was charged'
          },
        },
      },
    },
    complete: {
      on: {
        RESET: {
          to: 'shipping',
          do: (ctx) => {
            ctx.shippingName = ''
            ctx.shippingAddress = ''
            ctx.paymentLast4 = ''
            ctx.orderNumber = null
            ctx.error = ''
          },
        },
      },
    },
  },

  selectors: {
    shippingName: (ctx) => ctx.shippingName,
    shippingAddress: (ctx) => ctx.shippingAddress,
    paymentLast4: (ctx) => ctx.paymentLast4,
    orderNumber: (ctx) => ctx.orderNumber ?? '',
    error: (ctx) => ctx.error,
  },
})
