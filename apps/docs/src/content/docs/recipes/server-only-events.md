---
title: Server-only events
description: "An effect completion like CHARGE_APPROVED is server truth, not a client intent. Declare it serverOnly and a forged POST that fakes settlement is rejected at the wire boundary."
sidebar:
  order: 8
---

Every event a browser sends arrives as a `POST /__events` with a machine name and an event `type`, and anyone can type one into a devtools console against your running app.

Most events are fine to expose, because a guard decides them. The dangerous ones are the events your machine handles but no browser should ever send: effect completions (`CHARGE_APPROVED`, `SAVE_OK`), `after:` timer events, and the events a [flow](/guides/flows/) sends from another machine. A browser that posts `CHARGE_APPROVED` directly is claiming a settlement that never happened.

## The page's own events are the first gate

Stator refuses most of these for you. `/__events` accepts an event only when the page offers it, meaning a template or island on that page sends that type. A completion no template sends is refused with a 403 before it reaches the machine. [Dispatching events](/guides/dispatching-events/) covers that rule.

`serverOnly` is the explicit statement on top, and it covers the cases that rule cannot:

- A page left **open** by a computed event type, where every handled event is accepted.
- An event some page does send that must never come from a browser on this machine.
- Intent you want a reader, and the type checker, to see in the machine itself.

## Declare them `serverOnly`

Mark the event in the machine's [`events()`](/reference/machine/#declaring-events) map, beside its type:

```ts
// machines/cart.ts
import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'

const CartEvents = events({
  BEGIN_CHECKOUT: browserAllowed(),
  SUBMIT: browserAllowed(v.object({ token: v.string() })),
  // The settlement events come only from the charge effect — the amount is
  // computed from context, never supplied by the client. A forged POST of one
  // is a paid order without a charge.
  CHARGE_APPROVED: serverOnly<{ receiptId: string; amountCents: number }>(),
  CHARGE_DECLINED: serverOnly<{ reason: string }>(),
})

export default defineMachine({
  name: 'CartMachine',
  events: CartEvents,
  // ...
})
```

`serverOnly<T>()` types the payload and runs no validator: the only sender is your own server code, which TypeScript already checks. When a server-only event is built from outside data, such as a webhook's body, give it a schema with `serverOnly(schema)`. An API route's `dispatch` and `app.dispatch` then check the payload before the machine sees it.

`serverOnly()` with nothing marks an event that carries no payload, such as a timer's `POLL`.

A client POST of `CHARGE_APPROVED` to `/__events` is rejected with **403** at the wire boundary, before any dispatch. Your UI is unaffected: it drives checkout with `BEGIN_CHECKOUT`, `SET_CONTACT`, `SET_SHIPPING` and `SUBMIT`, none of which are server-only.

The completion still reaches the machine. When the charge effect returns `{ type: 'CHARGE_APPROVED', ... }`, that event re-enters through the **internal** dispatch path, which never touches `/__events`. The gate blocks the forgeable wire path and leaves the server path open.

## On a shared machine, mark every event the server sends

Every event says who sends it: `browserAllowed(…)` for one a page sends, `serverOnly(…)` for one only the server sends. A machine with an event that says neither is a type error, and the app does not start. **An event a flow, a timer or an effect sends is the server speaking, so it is `serverOnly`.** Marked `browserAllowed`, a visitor could send it too and be taken for the server. That holds on a session machine as much as a shared one: the session's own browser can post an effect's answer before the effect has one.

So on a shared machine an event is either one a visitor may send, with a guard that reads `sender()` where not every visitor may, or it is `serverOnly`.

`stator check` reports an event that a flow or an `after` timer sends to a shared machine and that a browser could send too. A flow or a timer written in a way the check cannot follow is not covered, so the habit still matters.

## It's a coarse gate, not authorization

`serverOnly` answers one question: could a browser ever legitimately send this event? For a completion the answer is no, for everyone, always, so it is a mark on the event and not a per-user rule.

**Whether this visitor may commit an event they are allowed to send is still the guard's job.** A `DELETE_ALL` button on an admin page makes `DELETE_ALL` sendable by every session that renders it. The guard (`when: (ctx) => ctx.role === 'admin'`) decides whether it commits.

## Enforced in dev and prod

The gate behaves the same in dev and production, so a UI that sends a server-only event by accident gets the 403 locally and you catch it while building.

The wire has one more rule beside it. An event type the machine's chart never handles, in any state or at machine level, is refused with **400** naming it: it can never commit, so it is a typo or a client from an older deploy. An event the chart handles in a different state is not refused. It reaches the machine and reports `committed: false`.

## When a completion needs to carry proof

`serverOnly` closes the wire path. To make a completion unforgeable on the internal path as well, for example when a route or a flow sends the same event and you want to prove the charge effect in flight sent this one, make the event **carry its own proof**. The transition stores a server-set nonce in context, its effect hands it back, and the completion's guard requires it.

```ts
// the transition mints a nonce the completion must present
SUBMIT: {
  to: 'charging',
  do: (ctx) => { ctx.pending = crypto.randomUUID() },   // server-set, never sent to the client
  effect: async (ctx) => {
    const receipt = await chargeCard(ctx.totalCents)
    return { type: 'CHARGE_APPROVED', receiptId: receipt.id, nonce: ctx.pending }
  },
},
// ...
CHARGE_APPROVED: {
  when: (ctx, ev) => ev.nonce === ctx.pending,   // a forged completion has no nonce
  to: 'confirmed',
  do: (ctx) => { ctx.pending = '' },
},
```

The [reference storefront](https://github.com/statorjs/stator/tree/main/apps/store) uses `serverOnly` on its cart's charge completions. It is the running example behind this recipe.
