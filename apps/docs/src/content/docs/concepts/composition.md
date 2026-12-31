---
title: Composition
description: "Machines compose via peers and flows, and components compose via children."
sidebar:
  order: 7
---

Stator composes at two levels: **machines** compose into a state graph, and **components** compose into a UI tree. They're separate mechanisms with separate jobs.

## Reading and telling

Machines relate to each other in exactly two ways. A machine **reads** another through `peers`, and what one machine's change **tells** another is a flow. A machine never sends to another machine itself.

### peers

`peers` is a synchronous read. A machine declares the machines it depends on, and its guards, actions and selectors read their current state:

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

When the peer is a [machine with a key](/guides/shared-machines/#an-instance-per-key), `peers` is a function of who the reader is, and it names the one instance to read:

```ts
peers: (who) => [OrgCustomers.at(who.key)],
```

`who.key` is the reader's own key on a machine that has one, and `who.claims<T>()` is the session's claims on a session machine. An instance named by a key may not exist, so it is typed `T | undefined` and read as `peers.OrgCustomers?.customer(id)`. Machines that read one another in a circle are refused where they are defined.

### emits and flows

A machine announces facts with `emits`. It names what happened and what the fact carries, and it knows nothing about who hears it:

```ts title="machines/checkout.ts"
emits: ['ORDER_PLACED'],
```

```ts title="machines/cart.ts"
emits: { ITEM_ADDED: { payload: cartSnapshot } },
```

A payload selector runs after the transition commits, so the fact describes the state the transition left.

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

Where `peers` is "I need your state right now", a flow is "when this happened, send that". A flow holds no state and awaits nothing. It can read machines through its own `peers`, decide with `when` whether to act, and return one event, several, or none. Work that waits belongs in an [effect](/guides/effects/) of the machine the flow sends to.

Machines are not the only sources. `Sessions` announces `claimsChanged` and `ended`, so a machine learns of a sign-in or an expiry as a fact, and a [keyed collection](/guides/collections/) announces `changed`. A flow can also end sessions, by returning `endSession` or `endSessions` from `send`. The [flows guide](/guides/flows/) covers each of these.

## Where a flow's event goes

`send` names every target, and nothing is delivered to a machine a flow did not name. A machine's [lifecycle](/concepts/state-machines/#lifecycle-is-not-placement) decides how it is named:

- **A shared machine with one instance** is named by itself, `to(InventoryMachine, event)`.
- **A shared machine with a key** is named by instance, `to(OrgAudit.at(who.key), event)`. The instance is loaded first, then handed the event.
- **A session machine** is named by itself and means the one in the session the fact came from. A flow reaches no other session, and a fact with no session behind it (a timer, `boot`, a collection) is not delivered to a session machine.

:::caution[Deferred]
Sending an event to another session's machine needs the durable inbox and is [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). What other sessions *see* still updates: a shared machine's change reaches every live page that reads it over [SSE fan-out](/guides/realtime-sse/).
:::

## Guards decide, flows only carry

A flow is server code, so it is not asked a shared machine's `access` rule and it may send an event marked `serverOnly`. That is what makes the common shape safe: a browser sends to its own session machine, that machine's guards decide what the person may do, and the fact it emits carries the identity the server holds. The shared machine takes only `serverOnly` events, so the flow is the only road to it.

It also means nothing in a flow is a security check. **Who may cause a fact is the guard of the machine that announces it.** If an event should be refused, refuse it there, and build a fact's payload from the machine's own context or from `sender()`, never from an identity the event's payload claims. `stator check` refuses an event that a flow sends to a shared machine and that a browser the machine lets in could send too. Mark such an event `serverOnly`.

## Component invocation

In a template, a **capitalized** tag invokes a Stator component; a lowercase tag is a plain HTML element:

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

Note this is `<children>` + `child="..."`, **not** the Web Components `<slot>` element — it's a compile-time composition feature, resolved in a single eager render pass, with no shadow DOM involved. We deliberately don't call these *slots*: in Stator docs a **slot** is always a patch target on the [wire](/concepts/rendering-and-patches/), and `<slot>` already belongs to Web Components. The compiler validates that a `child="x"` marker matches a declared `<children name="x" />`.

## .stator route pages

A route page is the same composition model with a frontmatter that uses `Stator.machines([...])` instead of `Stator.props`. It pulls the machines it needs and composes layout and page components in its body — see [Routing](/guides/routing/). The page *is* a component; "route" just means "discovered under `routes/` and given request access."
