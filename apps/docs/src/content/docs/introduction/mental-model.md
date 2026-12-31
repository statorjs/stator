---
title: The mental model
description: "The big idea: canonical state lives in machines, events change it, templates read it, and import location decides where code runs."
sidebar:
  order: 6
---

Everything in Stator follows from four ideas. Hold these and the rest of the framework reads as consequences rather than rules to memorize.

1. State lives in machines.
2. Events are the only way state changes.
3. Templates read state; they never own it.
4. Where code runs is decided by where you import it.

## State lives in machines

A **machine** is the canonical source of truth for a slice of state. It owns a `context` (the data), a set of `states`, and the transitions between them. Nothing else holds an authoritative copy — not the template, not the DOM, not a client store.

Machines hold the state your app decides. Two other homes sit beside them: a [keyed collection](/guides/collections/) holds records the app is told about and cannot refuse, such as a forecast or a device's status, and durable facts live in your own database. [Where data lives](/recipes/where-data-lives/) draws the lines.

Machines have a **lifecycle** that says how long an instance lives:

- `lifecycle: 'session'` — one instance per browser session (a cart, a form, a wizard). Persisted between requests via the [store](/concepts/sessions-and-state/).
- `lifecycle: 'shared'` — one instance for the whole server process (a live poll tally, feature flags). Its `access` rule says which sessions reach it, and with no rule no browser does. A shared machine that declares a `key` has an instance per key instead (one organisation's customers, one place's forecast), named `Machine.at(key)`.

```ts
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  context: { items: [] },
  // states, transitions, selectors…
})
```

### Shared-machine persistence caveat

Shared-lifecycle machines live in process memory and by default re-seed on boot; a machine that must survive restarts opts in with `persist: true` and a [`SharedStore`](/guides/shared-machines/#surviving-restarts-persist-true). Durable delivery from the server to another session's machines does not exist yet — that's the deferred [inbox](/introduction/why-stator/#what-ships-and-whats-deferred) work.

## Events are the only way state changes

You never mutate a machine from the outside. You **send it a typed event**, and a transition decides what happens:

```ts
on: {
  ADD_ITEM: { do: (ctx, ev) => { ctx.items.push(/* … */) } },
}
```

Dispatch is **machine-mediated**: you address a machine by its imported definition and send an event from its declared union, so the event is type-checked at the call site. There are no magic strings. See [Events and dispatch](/concepts/events-and-dispatch/) for the full path from click to commit, and [Dispatching events](/guides/dispatching-events/) for each dispatch surface.

### Guards are the security model

Because events are the only way in, the rules about who may do what live in one place: the machine. A shared machine's `access` rule says who reaches it. An event only server code raises is declared `serverOnly`, so no browser can send it. A transition's guard (`when`) decides everything else, and reads who sent the event from `sender()`. Identity always comes from the server's own state, the session's claims or the machine's context, and never from an event's payload, which is whatever a browser chose to send. An app is as secure as its guards, so write them. See [Who may send, and who sent](/concepts/events-and-dispatch/#who-may-send-and-who-sent).

## Templates read; they never own state

A template declares, on each node, which piece of machine state that node shows:

```astro
<h1>Total: {read(cart, c => c.total)}</h1>
```

`read(machine, selector)` registers a **binding**. Only `read(...)`, or its `read:` shorthand on an element, produces a live slot. A machine's value written bare, as `{cart.total}`, would render once and never update, so `stator check` refuses it. Nothing is auto-tracked — the dependency is exactly what you wrote — which is why the server can update precisely the bound node and nothing else. See [Reactivity and reads](/concepts/reactivity-and-reads/).

## The boundary is import location

A machine definition is **location-agnostic** — the same definition can run on the server in one place and in the browser in another. What decides where it runs is a single, visible thing: **where you import it.**

- Imported in a `.stator` file's **frontmatter** → runs on the **server**.
- Imported in a `.stator` file's **`<script>`** → runs in the **browser** (a [client island](/guides/client-components/)).

There is no `"use client"`, no file coloring, no viral transitivity. The import site *is* the declaration. See [The server/client boundary](/concepts/server-client-boundary/).

### One reactivity model both sides

`read(machine, selector)` is the one display primitive on both sides of the boundary: *declare on a node what state it shows.* The compiler lowers it by the machine's location — a server machine updates by wire patch, a client machine by a local subscription — and the spelling never changes.

### Portability is checked, not inferred

Some machines can only run on the server, because they read another machine or a collection through `peers`. Putting such a machine in a client `<script>` is a **compile error** that names the offending capability — placement is your decision, legality is the compiler's.

## A request's lifecycle

When an event arrives, the server runs a short, stateless cycle:

1. **Hydrate** — load only the machines this route reads, from the store.
2. **Apply** — run the event through the relevant machine's transition, then run the flows that hear what it emitted.
3. **Recompute** — re-evaluate the bindings registered during render and diff them against their last values.
4. **Patch** — send back the minimal target/op patch list for the bindings that changed.
5. **Persist & dispose** — write touched session machines back to the store and tear down the per-request actors.

[Actors](/concepts/state-machines/#definition-actor-instance) — the engine's running machines — are created per request and thrown away; canonical state lives in the store between requests. This is what keeps the runtime cheap and the scaling story clean. See [Sessions and state](/concepts/sessions-and-state/).

## Cross-machine composition

Machines compose two ways:

- **`peers`** — synchronous, read-only access to another machine's state (the cart reads the shared inventory to cap a quantity at what is in stock).
- **`emits` and flows** — a machine announces a fact with `emits`, and a flow in `flows/` hears it and says what to send to which machine (an order that is paid for takes its items out of stock). The flow is the only file that names both ends.

```ts title="machines/cart.ts"
peers: [InventoryMachine],
```

```ts title="flows/orders.ts"
import { defineFlow, to } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'
import InventoryMachine from '../machines/inventory.ts'

export const takeFromStock = defineFlow({
  from: CartMachine,
  event: 'orderPlaced',
  send: (placed) => to(InventoryMachine, { type: 'ORDER_PLACED', items: placed.items }),
})
```

A peer is read-only: a machine never sends to another machine, and its state changes only through its own events and guards.

On a single replica this also powers live cross-session updates over [SSE](/guides/realtime-sse/). Multi-replica fan-out is [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). See [Composition](/concepts/composition/) and the [flows guide](/guides/flows/).

## Where to go next

- [Core Concepts](/concepts/state-machines/) — each idea above, in depth.
- [Tutorial](/tutorial/01-setup/) — put the whole model to work building a real app.
