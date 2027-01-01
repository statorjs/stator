---
title: Composition
description: "Machines compose via peers and flows, and components compose via children."
sidebar:
  order: 7
---

Stator composes at two levels. Machines compose into a state graph, and components compose into a UI tree. The two are separate mechanisms with separate jobs.

## Reading and telling

Machines relate to each other in exactly two ways. A machine **reads** another through `peers`, and what one machine's change **tells** another is a flow. A machine never sends to another machine itself.

### peers

`peers` is a synchronous read. A machine declares the machines it depends on, and its guards, actions and selectors read their state:

```ts
peers: [ProductsMachine],
// inside a transition:
do: (ctx, ev, { peers }) => {
  const product = peers.ProductsMachine.byId(ev.productId)
  if (product) ctx.items.push({ productId: ev.productId, unitPrice: product.price, quantity: 1 })
},
```

`peers.ProductsMachine` is typed from the declared list, with the peer machine's selectors preserved. Peers resolve on the server, which is why a machine that reads another is [server-pinned](/concepts/state-machines/#capabilities).

A peer is read-only. There is no way to send to one, so a machine's state changes only through its own events and its own guards.

**A peer read is a recent read, not a lock.** It tells the reader what the peer held a moment ago, which is enough to show a value or to turn away a request early. It does not hold the peer still. A decision that has to be right is made by the machine that owns the data, in the guard on its own event: a cart may read the stock to refuse an obvious oversell, and the inventory's guard on the event that takes stock is what refuses the last one twice.

When the peer is a machine with a key, `peers` is a function that names the one instance to read. Machines that read one another in a circle are refused where they are defined. See [Shared machines](/guides/shared-machines/).

### emits and flows

A machine announces facts with `emits`. It names what happened and what the fact carries, and it knows nothing about who hears it:

```ts title="machines/checkout.ts"
emits: ['ORDER_PLACED'],
```

A fact can carry a payload, computed after the transition commits, so it describes the state the transition left.

A **flow** is one rule that hears a fact and says what to send. It lives in `flows/`, beside `machines/`, as a named export:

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

Neither machine imports the other. The cart is whole without the checkout, the checkout is whole without the cart, and the one line that connects them is in a file whose only job is to say what happens between machines.

Where `peers` is "I need your state as it is", a flow is "when this happened, send that". A flow holds no state and awaits nothing. Work that waits belongs in an [effect](/guides/effects/) of the machine the flow sends to.

A flow names every target it sends to. A session machine as a target means the one in the session the fact came from, and a flow reaches no other session. Sessions and collections announce facts too, so a flow can also hear a sign-in, an expiry or a changed record. The [flows guide](/guides/flows/) covers targets, sources and conditions.

:::caution[Deferred]
Sending an event to another session's machine needs the durable inbox and is [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). What other sessions see still updates: a shared machine's change reaches every live page that reads it over [SSE fan-out](/guides/realtime-sse/).
:::

**Nothing in a flow is a security check.** A flow is server code and carries whatever fact it hears, so who may cause a fact is the guard of the machine that announces it. Build a fact's payload from the machine's own context or from `sender()`, never from an identity the event's payload claims. See [Flows](/guides/flows/).

## Component invocation

In a template, a capitalized tag invokes a Stator component, and a lowercase tag is a plain HTML element:

```astro
<CartPage cart={cart} products={products} />   <!-- component -->
<section class="cart"> … </section>            <!-- HTML element -->
```

Components receive machines and data as props via `Stator.props<...>()`, and the children render eagerly at the call site.

## Named children

A component declares insertion points for content with `<children>`, and callers target them with `child="..."`:

```astro
<!-- in BaseLayout.stator -->
<header><children name="header" /></header>
<main><children /></main>
```

```astro
<!-- a caller -->
<BaseLayout>
  <nav child="header"> … </nav>   <!-- fills <children name="header"> -->
  <p>Goes to the default children.</p>
</BaseLayout>
```

`<children>` is not the Web Components `<slot>` element. It is resolved at compile time in a single eager render pass, with no shadow DOM involved. In Stator a **slot** is always a patch target on the [wire](/concepts/rendering-and-patches/). The compiler checks that a `child="x"` marker matches a declared `<children name="x" />`.

## .stator route pages

A route page is a component that was discovered under `routes/` and given request access. Its frontmatter calls `Stator.machines([...])` instead of `Stator.props`, and its body composes layout and page components. See [Routing](/guides/routing/).
