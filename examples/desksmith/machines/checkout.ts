import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { chargeCard } from '../lib/payments.ts'

type CheckoutContext = {
  shippingName: string
  shippingAddress: string
  paymentLast4: string
  orderNumber: string | null
  error: string
}

const FIELDS = ['shippingName', 'shippingAddress', 'paymentLast4'] as const
type Field = (typeof FIELDS)[number]

const SHIPPING_FIELDS: readonly Field[] = ['shippingName', 'shippingAddress']
const PAYMENT_FIELDS: readonly Field[] = ['paymentLast4']

const CheckoutEvents = events({
  SET_FIELD: v.object({ field: v.picklist(FIELDS), value: v.string() }),
  SUBMIT_SHIPPING: null,
  SUBMIT_PAYMENT: null,
  // The charge effect and the timeout report these; a browser may not send
  // them. They are typed and need no validator.
  CHARGE_OK: serverOnly<{ receipt: string }>(),
  CHARGE_FAILED: serverOnly<{ reason: string }>(),
  CHARGE_TIMEOUT: serverOnly(),
  BACK: null,
  RESET: null,
})
// Named so the charge effect's return type can say it.
type CheckoutEvent = typeof CheckoutEvents

// The schema admits any of the three fields; each step accepts only its own.
const setsOneOf = (fields: readonly Field[]) => (_ctx: CheckoutContext, ev: { field: Field }) =>
  fields.includes(ev.field)

const setField = (ctx: CheckoutContext, ev: { field: Field; value: string }) => {
  ctx[ev.field] = ev.value.slice(0, 200)
}

const shippingValid = (ctx: CheckoutContext) =>
  ctx.shippingName.trim().length > 0 && ctx.shippingAddress.trim().length > 0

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
        SET_FIELD: { when: setsOneOf(SHIPPING_FIELDS), do: setField },
        SUBMIT_SHIPPING: { to: 'payment', when: shippingValid },
      },
    },
    payment: {
      on: {
        SET_FIELD: { when: setsOneOf(PAYMENT_FIELDS), do: setField },
        BACK: { to: 'shipping' },
        SUBMIT_PAYMENT: {
          // Pending state now, completion event later — the one pattern for
          // all async work. The charge is a COMMAND-role transition effect:
          // at-most-once, never re-invoked (see the effects guide).
          to: 'placing',
          when: (ctx) => /^\d{4}$/.test(ctx.paymentLast4),
          do: (ctx) => {
            ctx.error = ''
          },
          effect: async (ctx, _ev, meta): Promise<CheckoutEvent | null> => {
            try {
              const res = await chargeCard(ctx.paymentLast4, meta.effectId)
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
    shippingName: (ctx) => ctx.shippingName || '(not set)',
    shippingAddress: (ctx) => ctx.shippingAddress || '(not set)',
    paymentLast4: (ctx) => ctx.paymentLast4 || '(not set)',
    orderNumber: (ctx) => ctx.orderNumber ?? '',
    error: (ctx) => ctx.error,
  },
})
