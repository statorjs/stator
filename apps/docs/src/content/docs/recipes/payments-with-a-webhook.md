---
title: Payments confirmed by a webhook
description: "A guest pays in the processor's form and the processor confirms later with a webhook. The order is a machine with a key, which the webhook can reach and the buyer's page follows."
sidebar:
  order: 7.5
---

A payment processor works in three steps. Your server asks it to start a payment, the buyer pays in the processor's own form, and the processor tells your server the outcome later with a webhook. The webhook has no session, and a session machine is reached only from its own session, so the webhook cannot tell the buyer's cart that the payment went through.

The answer is to stop asking the cart:

- **The order is a shared machine with a key.** `Order.at(orderId)` belongs to no session, so a webhook can reach it.
- **Checkout creates the order and sends the buyer to the order's page.** The cart's part ends there.
- **The order's id is what lets a guest see it.** It is unguessable, and `load` answers only for an order that exists.
- **The webhook route checks the signature**, keeps the webhook in an inbox table, then sends the order a `serverOnly` event as the system.
- **The order is `paid` when its row is written.** Until then it is in a `recording` state, and the buyer's page says so.
- **The order's page is live**, so it shows "paid" when the webhook lands.
- **A [flow](/guides/flows/) carries the order's `paid` fact to the inventory.**
- **The order and the stock are rows in a database.** The machines are working copies of them.

## The processor, behind two functions

Keep the processor in one module, so the rest of the app never names it:

```ts title="lib/processor.ts"
export async function startPayment(input: {
  orderId: string
  amount: number
  idempotencyKey: string
}): Promise<StartedPayment> {
  return {
    paymentId: `pay_${input.orderId}`,
    clientSecret: `secret_${input.idempotencyKey}`,
  }
}

export function verifyWebhook(body: string, header: string | null, secret: string): boolean {
  if (!header) return false
  const expected = Buffer.from(sign(body, secret))
  const given = Buffer.from(header)
  return expected.length === given.length && timingSafeEqual(expected, given)
}
```

These bodies are a fake that calls nobody, and `sign` is an HMAC of the body. Your processor's calls go in their place. With a processor shaped like Stripe's PaymentIntent, `startPayment` is the request that creates the payment. It sends the amount, the idempotency key and the order's id as metadata, and gets back the payment's id and a client secret for the form in the browser. `verifyWebhook` follows the processor's own signing scheme, which [Receiving webhooks](/recipes/receiving-webhooks/) covers.

## The order is a machine with a key

The order's states are the payment's real states. The imports, the context and the selectors are left out here:

```ts title="machines/order.ts"
// Every event is the server's. PAID and FAILED are the processor's webhook,
// RECORDED and RECORD_FAILED are the database's answer, and EXPIRE is this
// machine's own timer. A browser sends an order nothing.
const OrderEvents = events({
  PAID: serverOnly(v.object({ paymentId: v.string(), eventId: v.string() })),
  FAILED: serverOnly(v.object({ paymentId: v.string(), eventId: v.string(), reason: v.string() })),
  RECORDED: serverOnly(),
  RECORD_FAILED: serverOnly(),
  EXPIRE: serverOnly(),
})
type OrderEvent = typeof OrderEvents

/** The row's status is the state the instance starts in. */
const STATE = {
  awaiting: 'awaitingPayment',
  paid: 'paid',
  failed: 'failed',
  expired: 'expired',
} as const

export default defineMachine({
  name: 'Order',
  lifecycle: 'shared',
  key: OrderId,
  // A guest has no claims to check. Whoever holds the id may see the order.
  access: () => true,
  // So `load` is the guard: it answers only for an order that was created.
  load: async (id) => {
    const row = await findOrder(id)
    if (!row) return undefined
    const lapsed = row.status === 'awaiting' && row.expiresAt <= Date.now()
    return {
      state: lapsed ? 'expired' : STATE[row.status],
      context: {
        lines: row.lines,
        amount: row.amount,
        paymentId: row.paymentId,
        clientSecret: row.clientSecret,
        expiresAt: row.expiresAt,
        reason: row.reason ?? '',
      },
    }
  },
  events: OrderEvents,
  refusals: {} as 'duplicate' | 'in-progress' | 'wrong-payment',
  emits: {
    paid: { payload: (ctx) => ({ lines: ctx.lines }) },
  },
  initial: 'awaitingPayment',
  // The processor's word outranks the timer: a payment that succeeds after a
  // failed attempt, or after the order stopped waiting, is still a paid order.
  on: {
    PAID: {
      when: (ctx, ev, { refuse }) => ev.paymentId === ctx.paymentId || refuse('wrong-payment'),
      // Not paid yet: the payment is the processor's word, and the order is
      // paid when the database has it.
      to: 'recording',
      effect: async (_ctx, ev, meta): Promise<OrderEvent> => {
        try {
          await applyWebhook(ev.eventId, meta.key, 'paid')
          return { type: 'RECORDED' }
        } catch {
          return { type: 'RECORD_FAILED' }
        }
      },
    },
  },
  states: {
    recording: {
      on: {
        // The same webhook again, while the first is being written.
        PAID: { when: (_ctx, _ev, { refuse }) => refuse('in-progress') },
        // The row is written. Now the order is paid, and says so.
        RECORDED: { to: 'paid', emit: 'paid' },
        // The webhook stays in the inbox, and is sent again when the app starts.
        RECORD_FAILED: { to: 'awaitingPayment' },
      },
    },
    awaitingPayment: {
      // Fires only while the instance is held. `load` reads the same deadline
      // for an order nobody was watching.
      after: [{ delay: (ctx) => Math.max(0, ctx.expiresAt - Date.now()), send: { type: 'EXPIRE' } }],
      on: {
        FAILED: {
          when: (ctx, ev, { refuse }) => ev.paymentId === ctx.paymentId || refuse('wrong-payment'),
          to: 'failed',
          do: (ctx, ev) => {
            ctx.reason = ev.reason
          },
          effect: async (_ctx, ev, meta): Promise<OrderEvent | null> => {
            await applyWebhook(ev.eventId, meta.key, 'failed', ev.reason)
            return null
          },
        },
        EXPIRE: {
          to: 'expired',
          effect: async (_ctx, _ev, meta): Promise<OrderEvent | null> => {
            await setOrderStatus(meta.key, 'expired')
            return null
          },
        },
      },
    },
    // A second delivery of the same webhook finds the order here.
    paid: { on: { PAID: { when: (_ctx, _ev, { refuse }) => refuse('duplicate') } } },
    failed: {},
    expired: {},
  },
})
```

What to notice:

- **`load` turns the row into a state.** It answers `{ state, context }`, so an order paid yesterday comes back in `paid`.
- **Every transition writes the row from its effect.** `meta.key` is the order's id. `findOrder`, `setOrderStatus` and `applyWebhook` are your own queries.
- **Waiting for the database is a state.** `PAID` moves the order to `recording`, and the effect answers `RECORDED` or `RECORD_FAILED`. The order announces `paid` on `RECORDED`, so nothing downstream acts on a payment the database does not have.
- **`PAID` is handled at the machine's level**, so it applies in `awaitingPayment`, `failed` and `expired` alike. `recording` and `paid` declare their own, which refuse by name.
- **The guard checks the payment's id against the one the order was created with.** A signed webhook for some other payment changes nothing.

**The deadline is a fact in the row, not a timer.** An instance is [let go a minute after it was last reached](/guides/shared-machines/#how-long-an-instance-is-kept), and its `after` timers are cancelled with it. So the `after` here serves one case: a buyer watching the page as the time runs out. For every other order, `load` compares `expiresAt` with the clock when the order is next reached. Nothing has to fire while nobody is looking.

:::danger[`load` is the guard, and the id is the key to the order]
`access: () => true` lets anyone in, because a guest has no claims to check. Two things stand between a stranger and somebody's order. The id must be unguessable, and `load` must answer `undefined` for every id that is not a row. With ids that count up, anyone could read every order in the shop by changing a number in the URL.
:::

```ts title="lib/order-id.ts"
export const newOrderId = () => randomBytes(16).toString('base64url')

/** What `Order.at(key)` accepts. Anything else is not found before `load` runs. */
export const OrderId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{22}$/))
```

That is 128 bits from `node:crypto`. Treat the order's URL as a secret wherever it travels, such as an email or a log.

## Checkout starts the payment

The cart is a session machine. `CHECKOUT` moves it to a pending state, and the [effect](/guides/effects/) does the work that waits:

```ts title="machines/cart.ts"
CHECKOUT: {
  when: (ctx) => ctx.items.length > 0,
  to: 'checkingOut',
  do: (ctx) => {
    ctx.error = ''
  },
  effect: async (ctx, _ev, meta): Promise<CartEvent | null> => {
    try {
      const orderId = newOrderId()
      // The amount is the server's sum of the server's prices.
      const amount = Math.round(
        ctx.items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) * 100,
      )
      const payment = await startPayment({ orderId, amount, idempotencyKey: meta.effectId })
      await insertOrder({
        id: orderId,
        lines: ctx.items,
        amount,
        status: 'awaiting',
        paymentId: payment.paymentId,
        clientSecret: payment.clientSecret,
        expiresAt: Date.now() + paymentWindowMs(),
      })
      return { type: 'ORDER_CREATED', orderId }
    } catch {
      return { type: 'CHECKOUT_FAILED' }
    }
  },
},
```

```ts title="machines/cart.ts"
checkingOut: {
  // An effect that never answers must not leave the cart stuck here.
  after: [{ delay: 15_000, send: { type: 'CHECKOUT_FAILED' } }],
  on: {
    ORDER_CREATED: {
      to: 'idle',
      // The order holds the lines now, so the cart lets them go.
      do: (ctx) => {
        ctx.items = []
      },
      navigate: (_ctx, ev) => `/orders/${ev.orderId}`,
    },
    // …
  },
},
```

`CHECKOUT_FAILED` goes back to `idle` with a message. `ORDER_CREATED` and `CHECKOUT_FAILED` are both declared `serverOnly`.

- **The amount comes from the cart's own context**, which holds the prices the server put there. Nothing the browser sent is charged.
- **`navigate` follows the effect.** The transition is taken when the effect completes, and the page that sent `CHECKOUT` is sent on over its live connection. So the cart page carries `// @stator live`.
- **The cart is emptied when the order is created, not when it is paid.** No later moment exists, because nothing the webhook starts can reach this session's cart. The order has its own copy of the lines, so a buyer whose card fails still sees them on the order's page.

## The buyer's page follows the order

```astro title="routes/orders/[id].stator"
---
// @stator live
import CartMachine from '../../machines/cart.ts'
import Order from '../../machines/order.ts'
import CustomerLayout from '../../templates/customer-layout.stator'

// The id in the URL names the order. One that was never created is a page
// that is not found, before any of this runs.
const [cart, order] = Stator.machines((request) => [CartMachine, Order.at(request.params.id)])
---
<CustomerLayout cart={cart}>
  <section class="order">
    {match(read(order, (o) => o.state), {
      awaitingPayment: () =>
        <div>
          <p class="status">Waiting for your payment.</p>
          {/* The processor's own form mounts here, and is given the secret. */}
          <div id="payment-form" data-client-secret={read(order, (o) => o.clientSecret)}></div>
        </div>,
      recording: () => <p class="status">Payment received. Confirming your order.</p>,
      paid: () => <p class="status">Paid. Thank you.</p>,
      failed: () => <p class="status">{read(order, (o) => `The payment failed: ${o.reason}`)}</p>,
      expired: () => <p class="status">This order was not paid for in time.</p>,
    })}
  </section>
</CustomerLayout>
```

The list of lines and the total are left out. This page is the answer to the wall. It reads the order, and the order is what the webhook changes, so an open page is patched to "Confirming" and then "Paid" with no reload. The processor's form is an [island](/guides/client-components/) of your own that mounts on the marked element.

## The webhook

```ts title="routes/webhooks/payments.ts"
import { defineApiRoute, system } from '@statorjs/stator/server'
import { recordWebhook } from '../../lib/db.ts'
import { deliver } from '../../lib/deliver.ts'
import { type ProcessorEvent, verifyWebhook } from '../../lib/processor.ts'
import Order from '../../machines/order.ts'

export const POST = defineApiRoute({
  maxBodyBytes: 64 * 1024,
  handler: async (request, { dispatch }) => {
    // The raw body: the signature is over these bytes, not over parsed JSON.
    const body = await request.text()
    const signature = request.headers.get('x-processor-signature')
    if (!verifyWebhook(body, signature, process.env.PAYMENTS_WEBHOOK_SECRET ?? '')) {
      return new Response('bad signature', { status: 400 })
    }
    const event = JSON.parse(body) as ProcessorEvent

    // Kept before it is answered. From here a 200 is safe to give, because
    // a process that stops now finds the webhook again when it starts.
    if ((await recordWebhook(event)) === 'done') {
      return new Response('duplicate', { status: 200 })
    }

    // The signature is checked, so these are the app's own events. The order
    // id is the one the app gave the processor when it started the payment.
    const outcome = await deliver(event, {
      paid: (orderId, payment) =>
        dispatch(Order.at(orderId), { type: 'PAID', ...payment }, { as: system }),
      failed: (orderId, payment) =>
        dispatch(Order.at(orderId), { type: 'FAILED', ...payment }, { as: system }),
    })
    return new Response(outcome, { status: 200 })
  },
})
```

`dispatch` reaches an order nobody has opened: the instance is loaded from its row, then handed the event. An order id that names no row is refused with `code: 'invalid'`, and no instance is started.

**The webhook is stored before it is answered.** `dispatch` answers when the transition commits, and the order's effect writes the row after that. A process that stopped between the two would have told the processor 200 and kept nothing. `recordWebhook` is one insert into an inbox table, keyed by the processor's event id, and the handler waits for it. `applyWebhook` in the order's effect then writes the order's status and marks the inbox row applied, in one transaction.

`deliver` holds what the route does with a stored webhook, because the app does the same when it starts. The imports are left out:

```ts title="lib/deliver.ts"
type Sent = { committed: boolean; refusal?: { code: string } }

/** How to reach an order: the route's `dispatch`, or the one `boot.ts` has. */
export type ToOrder = {
  paid: (orderId: string, payment: { paymentId: string; eventId: string }) => Promise<Sent>
  failed: (
    orderId: string,
    payment: { paymentId: string; eventId: string; reason: string },
  ) => Promise<Sent>
}

/**
 * Hand a webhook that is already in the inbox to its order. The webhook route
 * calls this, and so does `boot.ts` for the ones a stopped process left.
 */
export async function deliver(event: ProcessorEvent, order: ToOrder): Promise<string> {
  const { paymentId, metadata, reason } = event.data
  const eventId = event.id
  let sent: Sent | undefined
  if (event.type === 'payment.succeeded') {
    sent = await order.paid(metadata.orderId, { paymentId, eventId })
  } else if (event.type === 'payment.failed') {
    sent = await order.failed(metadata.orderId, { paymentId, eventId, reason: reason ?? 'declined' })
  }
  // The order took it: its effect marks the webhook applied with the write.
  if (sent?.committed) return 'accepted'
  // The order is writing an earlier delivery of it. Leave the row alone.
  if (sent?.refusal?.code === 'in-progress') return 'in-progress'
  // Refused for good, or an event this app does not act on.
  await finishWebhook(eventId)
  return sent?.refusal?.code ?? 'ignored'
}
```

Each send names its event's type as a literal, so `stator check` can read what the route sends.

```ts title="boot.ts"
// A webhook that was answered and never applied: the process stopped between
// the two. Each is handed to its order again, as the route would have.
export default defineBoot(async ({ dispatch }) => {
  for (const event of await pendingWebhooks()) {
    await deliver(event, {
      paid: (orderId, payment) => dispatch(Order.at(orderId), { type: 'PAID', ...payment }),
      failed: (orderId, payment) => dispatch(Order.at(orderId), { type: 'FAILED', ...payment }),
    })
  }
})
```

[`boot.ts`](/recipes/startup-and-background-work/) runs when the app starts. A webhook still in the inbox is one whose write never landed. Its order loads as `awaitingPayment`, takes `PAID` again and finishes the job.

:::danger[The signature check is the only thing between the internet and a paid order]
`{ as: system }` hands the request the app's own authority. Anyone can post to this URL, so a route that dispatches before `verifyWebhook` passes lets anyone mark any order paid. **`PAID` must be `serverOnly`** as well. The order's page is open to everyone who holds the id, and without the mark the buyer could post `PAID` to `/__events` and skip the processor.
:::

**A webhook delivered twice changes nothing.** One that was already applied is found done in the inbox and answered 200 without reaching the order. A processor that sends a second event for the same payment finds the order in `paid`, where the guard refuses with `duplicate` and no fact is announced. This holds after the instance is let go, because `load` brings it back in `paid`.

## What follows a payment

The order announces `paid` and knows nothing about stock. A flow carries the fact:

```ts title="flows/orders.ts"
export const takeStock = defineFlow({
  from: Order,
  event: 'paid',
  send: (order) => to(Inventory, { type: 'TAKE', lines: order.lines }),
})
```

```ts title="machines/inventory.ts"
const InventoryEvents = events({
  // Sent by the flow that hears an order's `paid`. No browser may send it.
  TAKE: serverOnly<Taken>(),
})
```

`Inventory` is a shared machine anyone may read, so **`TAKE` must be `serverOnly`**, and `stator check` refuses the flow until it is. Its transition lowers the counts in context and its effect writes them to the stock table. The stock is taken once because the fact is announced once, and only after the order's row is written.

## What lives where

| The fact | Lives in | Because |
| --- | --- | --- |
| the order, its status and its deadline | the `orders` table | losing one is an incident |
| the stock counts | the `stock` table | the same |
| a webhook that was answered, and whether it was applied | the `webhook_inbox` table | a 200 is a promise to the processor |
| the cart | the session machine | it is working state |
| what an open page shows | the `Order` instance | it is a copy that `load` rebuilds |

`persist: true` alone is not enough for the order. A saved snapshot is [discarded when the machine's code changes](/guides/persistence/#what-survives-a-deploy), so a deploy that touches `order.ts` would forget every payment. The row is the record: effects write it and `load` reads it back.

## What to watch for

- **A write that fails leaves the order awaiting until the app next starts.** The webhook stays in the inbox, and the processor does not send it again because it was answered 200. Where that is too long to wait, send the inbox's pending rows again on a timer in `boot.ts`. The order refuses the ones it is already writing.
- **The inbox covers what your app was told. It does not cover what it was never told.** A webhook the processor could not deliver at all is found by asking the processor for the status of payments whose orders are still awaiting.
- **The order's status and the stock are two writes, not one transaction.** A process that stops after the order's row is written and before the stock's is leaves the stock untaken. Where the counts must be exact, write both in the order's transaction, or make the stock write safe to repeat and send it again.
- **An expired order can still be paid.** The app's deadline does not stop the processor's form. Either accept the late payment, as this machine does, or cancel the payment with the processor when the order expires.
- **Work that must happen at the deadline needs a clock outside the instance**, such as releasing stock reserved at checkout. Sweep the table from `boot.ts`.

## When not to reach for this

- **The processor answers while you wait.** A charge that completes inside one request needs no webhook: an effect on the session machine is enough, as in the [`desksmith` example](https://github.com/statorjs/stator/tree/main/examples/desksmith).
- **The buyer is signed in.** The webhook half stays the same. Who may see the order is then decided from the buyer's claims, and not by the id alone.
