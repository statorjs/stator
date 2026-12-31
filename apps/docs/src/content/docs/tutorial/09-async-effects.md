---
title: 9. Checkout with async effects
description: "Build the checkout as two forms bound to machine events, then call a payment API from a transition with the pending-state pattern that keeps machines pure and the after-timer that bounds it."
sidebar:
  order: 9
---

Desksmith renders, reacts, persists, and updates live, but it cannot take an order. In this last step you build the checkout, where each step is a form. You build it synchronous first. Then you upgrade it with the one pattern Stator uses for all async work, **pending state now, completion event later**, and add the timer that keeps a pending state from becoming a trap.

## The checkout machine, synchronous first

This is the tutorial's first machine with more than one state. Every machine so far has stayed in a single state. A checkout moves, from shipping details to payment to done, so its transitions name a target with `to:`. Create `machines/checkout.ts`:

```ts title="machines/checkout.ts"
import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

type CheckoutContext = {
  shippingName: string
  shippingAddress: string
  paymentLast4: string
  orderNumber: string | null
  error: string
}

// What each step's form sends.
const Shipping = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Who is this going to?'), v.maxLength(80)),
  address: v.pipe(v.string(), v.trim(), v.minLength(1, 'Where should it go?'), v.maxLength(200)),
})

const Payment = v.object({
  card: v.pipe(v.string(), v.regex(/^\d{4}$/, 'Enter the last four digits of the card.')),
})

const CheckoutEvents = events({
  SUBMIT_SHIPPING: Shipping,
  SUBMIT_PAYMENT: Payment,
  BACK: null,
  RESET: null,
})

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
          to: 'complete',
          do: (ctx, ev) => {
            ctx.paymentLast4 = ev.card
            ctx.orderNumber = 'ORD-DEMO'   // stamped synchronously — for now
          },
          emit: 'ORDER_PLACED',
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
```

Four things are new here besides `to:`:

- **Events that carry a form.** `SUBMIT_SHIPPING` and `SUBMIT_PAYMENT` are declared with schemas, and each schema lists what its step's form sends. The schema is the door: a blank name or a card that is not four digits is refused before the machine sees it, so the transitions need no guard and the `do` handlers read fields that are already trimmed and the right shape. The messages in the schema are what the visitor will read. See [Dispatching events](/guides/dispatching-events/#payloads-are-checked-against-the-machines-schemas).
- **Each step takes only its own event.** `SUBMIT_PAYMENT` has no transition in `shipping`, so sending it there does nothing. Which fields can be written when is the chart, not a check you write.
- **`emits: ['ORDER_PLACED']` and `emit: 'ORDER_PLACED'`.** The machine announces a fact when the order is placed. Nothing hears it yet. A flow at the end of this step will. Declared emits are how machines compose without importing each other's internals. See [Composition](/concepts/composition/).
- **`error` in context.** It is empty for now. The async upgrade below is what puts something in it.

## A page for the flow

Create `routes/checkout.stator`. The page `match`es on the machine's state. There is no step counter and there are no flags, because the machine's states are the page's states.

```astro title="routes/checkout.stator"
---
import CartMachine from '../machines/cart.ts'
import CheckoutMachine from '../machines/checkout.ts'
import CustomerLayout from '../templates/customer-layout.stator'

const [cart, checkout] = Stator.machines([CartMachine, CheckoutMachine])
---
<CustomerLayout cart={cart}>
  <section>
    <h1>Checkout</h1>
    <p>Current state: {read(checkout, c => c.state)}</p>

    {match(read(checkout, c => c.state), {
      shipping: () =>
        <form on:submit={checkout.submit('SUBMIT_SHIPPING')}>
          <h2>1. Shipping</h2>
          <label>
            Name
            <input name="name" required maxlength="80" value={read(checkout, c => c.shippingName)} />
          </label>
          <p role="alert" error:for="name"></p>
          <label>
            Address
            <input name="address" required maxlength="200" value={read(checkout, c => c.shippingAddress)} />
          </label>
          <p role="alert" error:for="address"></p>
          <button type="submit">Continue to payment →</button>
        </form>,

      payment: () =>
        <form on:submit={checkout.submit('SUBMIT_PAYMENT')}>
          <h2>2. Payment</h2>
          <p>Shipping to {read(checkout, c => c.shippingName)}, {read(checkout, c => c.shippingAddress)}</p>
          {when(read(checkout, c => c.error), () => (
            <p class="error" role="alert">{read(checkout, c => c.error)}</p>
          ))}
          <label>
            Card, last four digits
            <input name="card" inputmode="numeric" required maxlength="4" value={read(checkout, c => c.paymentLast4)} />
          </label>
          <p role="alert" error:for="card"></p>
          <button type="button" on:click={() => checkout.send({ type: 'BACK' })}>← Back</button>
          <button type="submit">Place order</button>
        </form>,

      complete: () =>
        <div>
          <h2>3. Complete</h2>
          <p>Thanks! Order number: <strong>{read(checkout, c => c.orderNumber)}</strong></p>
          <button on:click={() => checkout.send({ type: 'RESET' })}>Start a new order</button>
        </div>,
    })}
  </section>
</CustomerLayout>
```

Four notes:

- **`c.state` is built in.** Every instance exposes the name of its current state alongside your selectors, so matching on state takes one line.
- **`checkout.submit('SUBMIT_SHIPPING')` binds the form to the event.** When the form is submitted, the page runtime reads its controls into the event: the input named `name` is the event's `name`. There is no island and no route. The editor and `stator check` compare the form with the event's schema, so a misspelled control name is an error before you run anything.
- **`error:for` marks where a refusal goes.** The element renders hidden. When the schema refuses a field, its message is shown there, the input is marked invalid and focused, and what was typed stays put.
- **The next state is the answer.** An accepted form is not emptied or replaced by the runtime. The machine moved to `payment`, so the `payment` arm is what the page shows. Going back shows the shipping form again, filled from what the session holds.

The finished example splits this markup into a `templates/checkout-page.stator` component. The [forms guide](/guides/forms-and-inputs/) has the rest: what each kind of control sends, refusals from guards, and forms that post to a route.

**Checkpoint**: run the dev server and open `/checkout`. Use made-up details, since this is a demo. Go through the steps: enter a name and address, continue, enter `4242`, and place the order. The state label goes `shipping → payment → complete` and the order number reads `ORD-DEMO`. Then try a name of only spaces. It passes the browser's `required`, and the schema refuses it, with "Who is this going to?" under the field. Try a card of `12` for the same under the card field.

## The problem effects solve

`SUBMIT_PAYMENT` stamps an order number synchronously, and no money moves. A real payment call takes hundreds of milliseconds against someone else's server. Actions, the `do` handlers you have written since [step 2](/tutorial/02-your-first-machine/), are **synchronous by contract**: they compute the next state and nothing else. A charge cannot live inside one, and you would not want the user's POST or the session lock held open while it runs.

So a transition that needs I/O splits into three declared pieces: the state you enter immediately, the async work, and the events that resolve it.

## From synchronous to pending

First, create a demo payment processor in `lib/payments.ts`. It decides by the card's digits, so you can reach every path below from the page:

```ts title="lib/payments.ts"
export async function chargeCard(
  last4: string,
  idempotencyKey: string,
): Promise<{ receipt: string }> {
  if (last4 === '9999') return new Promise(() => {}) // never answers
  await new Promise((resolve) => setTimeout(resolve, 600))
  if (last4 === '0000') throw new Error('card declined')
  return { receipt: `ORD-${idempotencyKey.slice(0, 6).toUpperCase()}` }
}
```

Add the three completion events to `CheckoutEvents`, and add `serverOnly` to the import from `@statorjs/stator/machine`. The machine's own effect and timer raise these events, never a page, so they are declared `serverOnly`. A browser that posts one is refused. The only sender is your own code, so they are typed and need no schema. Name the map's type as well, for the effect's return annotation below:

```ts title="machines/checkout.ts"
const CheckoutEvents = events({
  SUBMIT_SHIPPING: Shipping,
  SUBMIT_PAYMENT: Payment,
  CHARGE_OK: serverOnly<{ receipt: string }>(),
  CHARGE_FAILED: serverOnly<{ reason: string }>(),
  CHARGE_TIMEOUT: serverOnly(),
  BACK: null,
  RESET: null,
})
type CheckoutEvent = typeof CheckoutEvents
```

Next, change `SUBMIT_PAYMENT` so it does not go straight to `complete`. It enters a new `placing` state and declares the charge as its effect. Add `import { chargeCard } from '../lib/payments.ts'` at the top of the machine file:

```ts title="machines/checkout.ts"
SUBMIT_PAYMENT: {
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
```

Then add the `placing` state between `payment` and `complete`. It declares how each outcome resolves it:

```ts title="machines/checkout.ts"
placing: {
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
```

Two things moved. The order number and the `emit: 'ORDER_PLACED'` left `SUBMIT_PAYMENT` and live on `CHARGE_OK`, because **the announcement belongs where the fact becomes true**. Read the `payment → placing → complete` path aloud: it is the business process. That is why the pending state is required. Every state the user can see is a state you declared.

## What happens on SUBMIT_PAYMENT, step by step

1. The POST arrives, and the transition commits `placing` synchronously. The response carries the patches for that, so your page shows the placing step right away.
2. The effect runs after the response, with snapshots of `ctx` and `ev` taken at commit. Nothing is blocked: the session lock is free, and other events go through.
3. The returned event (`CHARGE_OK` or `CHARGE_FAILED`) dispatches like any other event. The state persists. A [live route](/tutorial/08-going-live-sse/) sees it over SSE, and a plain page shows it on the next request.

Add the `// @stator live` pragma to the top of the frontmatter of `routes/checkout.stator`. Without it the user would have to refresh to see how the charge ended.

Three details matter here:

- **The `: Promise<CheckoutEvent | null>` annotation is required.** TypeScript defers inference for arrow functions inside `defineMachine`, so you annotate. In return, an effect that returns an event type the machine does not declare is a compile error.
- **Effects never throw outward.** Catch inside the effect and return your failure event. A throw is logged and dropped, which is a backstop and not a plan.
- **`meta.effectId`** is unique per logical invocation. Pass it to the payment API as an idempotency key. Here the receipt derives from it, so a retried charge yields the same order number.

## Rendering the phases

Add one arm to the `match` in `routes/checkout.stator`, for `placing`:

```astro title="routes/checkout.stator"
placing: () =>
  <div>
    <h2>2½. Placing your order…</h2>
    <p>The charge runs as a transition effect; this pending state is what
    you see until its completion event lands.</p>
  </div>,
```

The payment form needs nothing new.

**Checkpoint**: place an order with `4242`. The page shows the placing step for about 600ms, then the receipt, with an `ORD-…` number from the processor. Then try `0000`. You are back at the payment step, with "card declined" in the error line you added earlier and `0000` still in the input.

There are two kinds of no here. A card of `12` is refused at the door, and the form shows it beside the field through `error:for`. A declined card was accepted, since four digits is a valid form, and the charge found the problem later. That answer arrives after the request is over, so it is machine state (`error`), shown with `read()` like any other.

## When the completion never comes

Try the silent card, `9999`. The processor never answers. Without help the machine would stay in `placing` forever. A pending state is a promise to the user, and a promise needs a deadline.

That is what the `after` line at the top of `placing` is for. After eight seconds without a completion, the machine sends itself back to `payment` with an honest error. `after` bounds a wait on the outside world: it fires once, into a state you chose. Two properties come with it:

- **Only one outcome wins.** If `CHARGE_OK` lands first, the machine has left `placing`, the timer is cancelled on exit, and a late `CHARGE_TIMEOUT` finds no handler and is dropped. The rescue cannot resolve the charge a second time.
- **The countdown survives restarts.** A timer is set again on restore, with credit for the time already elapsed, so a server that dies and returns in the middle of the wait still keeps the deadline. The charge is a **command-role** transition effect: it runs at most once and is never invoked again, which is what you want for money. The [effects guide](/guides/effects/) covers the load and command roles.

## Close the loop: the cart empties itself

The order is placed, but the cart still shows its items. The checkout machine should not reach over and clear it, and the cart should not have to know a checkout exists. What happens between two machines is a **flow**: one rule that hears a fact a machine emits and says what to send. Flows live in `flows/`, beside `machines/`, and Stator finds them the same way. Create `flows/shop.ts`:

```ts title="flows/shop.ts"
import { defineFlow, to } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'
import CheckoutMachine from '../machines/checkout.ts'

/** An order that is placed empties the cart of the session that placed it. */
export const clearCart = defineFlow({
  from: CheckoutMachine,
  event: 'ORDER_PLACED',
  send: () => to(CartMachine, { type: 'CLEAR' }),
})
```

When `ORDER_PLACED` is emitted, the flow sends the cart its own `CLEAR`, the event you declared in [step 2](/tutorial/02-your-first-machine/). The cart is a session machine, so the flow reaches it in the session the fact came from: this shopper's cart and nobody else's. Neither machine imports the other, and the emit name is the whole contract.

A flow acts on a fact and decides nothing about who may cause it. That was settled in the chart: `ORDER_PLACED` is emitted only on `CHARGE_OK`, which is `serverOnly`, so no browser can announce an order that was never charged. The [flows guide](/guides/flows/) has the rest.

**Checkpoint**: add items, place an order with `4242`, and watch the cart count in the header drop to zero when the receipt appears.

## What you built · where to go

That completes Desksmith, and the tour. You built:

- typed machines for the catalog, the cart and the checkout, and a flow between them
- forms bound to machine events, with refusals shown beside their fields
- server rendering with slot patches, and layouts through `<children>`
- a theme toggle that runs only in the browser
- Redis persistence, and live updates across sessions
- async I/O, bounded by a rescue timer, that never leaks into your state logic

From here:

- [Core Concepts](/concepts/state-machines/) explains why each piece works the way it does.
- [Guides](/guides/templates/) are pages for one task each, including [effects](/guides/effects/) in more depth, [flows](/guides/flows/), [live lists](/guides/keyed-lists/), [shared machines](/guides/shared-machines/), and [shipping to production](/guides/production/).
- [API Reference](/reference/overview/) lists every stable export.
