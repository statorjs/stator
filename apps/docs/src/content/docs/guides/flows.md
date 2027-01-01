---
title: Flows
description: "What happens between machines: a flow hears a fact one machine announces and sends an event to the machines that need it."
sidebar:
  order: 13.2
---

A machine owns its own state and knows nothing about who is listening. When a checkout should reserve stock, or a sign-in should start a log, something has to carry the news from one machine to another. That is a **flow**.

A flow is one rule: when this machine announces this fact, send that event there.

```ts
// flows/orders.ts
import { defineFlow, to } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'
import InventoryMachine from '../machines/inventory.ts'

export const reserveStock = defineFlow({
  from: CartMachine,
  event: 'CHECKED_OUT',
  send: (order) => to(InventoryMachine, { type: 'RESERVE', items: order.items }),
})
```

The cart announces `CHECKED_OUT` with an `emit`. It does not name the inventory, and the inventory does not name the cart. The flow is the only place that knows about both.

```ts
// machines/cart.ts
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({ CHECKOUT: browserAllowed() }),
  emits: {
    CHECKED_OUT: { payload: (ctx) => ({ items: ctx.items }) },
  },
  context: { items: [] as Item[] },
  initial: 'open',
  states: {
    open: { on: { CHECKOUT: { to: 'placed', emit: 'CHECKED_OUT' } } },
    placed: {},
  },
})
```

## Where flows live

Flows go in a `flows/` directory beside `machines/`. Every export of every file there that is a flow is found when the app starts, and named by its file and its export, so `reserveStock` above is `orders.reserveStock` in the logs. Group them however reads best: one file per area of the app works well.

Flows run on the server and nowhere else. `defineFlow`, `to` and the rest are imported from `@statorjs/stator/server`, and the build refuses an island that imports them.

## What a flow hears

`from` is the machine, and `event` is a fact it declares in `emits`. A list handles several facts alike:

```ts
export const noteChange = defineFlow({
  from: CartMachine,
  event: ['ADDED', 'REMOVED'],
  send: (change) => to(AuditMachine, { type: 'NOTED', what: change.sku }),
})
```

`send` is handed the fact's payload, typed from the machine's `emits`. A fact the machine does not declare is a type error.

## Where a flow sends

`send` returns what to deliver. Each delivery names its target, so a fact reaches the machines a flow names and no others.

- **`to(Machine, event)`** sends to a machine with one instance.
- **`to(Machine.at(key), event)`** sends to one instance of a [machine with a key](/guides/shared-machines/).
- **A list** sends several: `[to(A, …), to(B.at(key), …)]`.
- **`null` or `undefined`** sends nothing.

A **session machine** is reached in the session the fact came from, and in no other. A flow cannot send to somebody else's session machine. To tell many visitors something, send to a shared machine their pages read.

A target is made ready before it is handed the event. An instance with a `load` is loaded first, so a flow can send to a key nobody has opened yet.

## Deciding whether to act

`when` says whether the flow acts at all. Anything falsy refuses, and what it returns is handed to `send` as its third argument. That makes it the place to narrow a value that may be missing:

```ts
export const signedIn = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  when: (_changed, { who }) => who.claims(),
  send: (_changed, _helpers, me) => to(StaffMachine, { type: 'SIGNED_IN', ...me }),
})
```

Here `me` is the claims, already known to be there. A session left with no claims never reaches `send`.

## Who is behind a fact

The second argument to `when` and `send` carries `who`, which describes where the fact came from.

- **`who.claims()`** is the claims of the session behind the fact. It is `undefined` when a timer or `boot` raised it, and for a visitor with none.
- **`who.key`** is the key of the instance that announced the fact, for a machine with a key.
- **`who.session`** is a `SessionRef` for the session behind the fact, when there is one. It names a session without being its id, so a machine can keep it and hand it back later.

`who.key` is what keeps one organization's news inside that organization:

```ts
export const noteWrite = defineFlow({
  from: OrgCustomers,
  event: 'CUSTOMER_WRITTEN',
  send: (wrote, { who }) => to(OrgAudit.at(who.key), { type: 'NOTED', what: wrote.name }),
})
```

The key is the announcing instance's own. No event carries it, so no browser can name another organization.

## Reading other machines

A flow that needs to look something up names it in `peers`. Each peer is made ready before `when` is asked, and is read-only.

```ts
export const noteWrite = defineFlow({
  from: OrgCustomers,
  event: 'CUSTOMER_WRITTEN',
  peers: (who) => [OrgCustomers.at(who.key)],
  send: (wrote, { peers, who }) => {
    const row = peers.OrgCustomers?.customer(wrote.id)
    return to(OrgAudit.at(who.key), { type: 'NOTED', what: `${wrote.name} (${row?.seats ?? 0} seats)` })
  },
})
```

A peer named by key may be absent, so it is typed as possibly `undefined`.

## Sessions as a source

`Sessions` is a source the framework provides. It is not a machine. It announces what the framework does to a session:

- **`claimsChanged`** when a request changes a session's claims, whether a route or a middleware wrote them. `who.claims()` is the new claims.
- **`ended`** when a session ends. The fact carries a `reason`: `'cleared'` when the session signed itself out, `'ended'` when a flow ended it, and `'expired'` when its time ran out. `who.session` still names it.

```ts
import { defineFlow, Sessions, to } from '@statorjs/stator/server'

export const left = defineFlow({
  from: Sessions,
  event: 'ended',
  when: (_ended, { who }) => who.session,
  send: (ended, _helpers, session) => to(PresenceMachine, { type: 'LEFT', session, why: ended.reason }),
})
```

### Who is on a page

`Sessions` also says when a session opens a live page and when it leaves one. That is how a machine keeps a list of who is here.

- **`connected`** when a session opens a [live page](/guides/realtime-sse/) it did not already have open. The fact carries the page's `route` pattern and its `params`.
- **`disconnected`** when the session's last connection to that page goes. It carries the same, and a `reason`: `'asleep'` when the browser let the connection go because the tab was hidden, and `'offline'` for anything else, such as a closed tab or a lost network.

```ts
export const joined = defineFlow({
  from: Sessions,
  event: 'connected',
  // A page's params may be missing, and so may the session. Narrow both here.
  when: (page, { who }) =>
    who.session && page.params.id ? { session: who.session, room: page.params.id } : null,
  send: (_page, _helpers, at) => to(Room.at(at.room), { type: 'JOINED', session: at.session }),
})

export const left = defineFlow({
  from: Sessions,
  event: 'disconnected',
  when: (page, { who }) =>
    who.session && page.params.id ? { session: who.session, room: page.params.id } : null,
  send: (page, _helpers, at) =>
    to(Room.at(at.room), { type: 'LEFT', session: at.session, asleep: page.reason === 'asleep' }),
})
```

What to know before you build on it:

- **Two tabs on one page are one arrival and one departure.**
- **A page that reconnects within 30 seconds never left.** A reload or a dropped network sends nothing, so someone on a poor connection is not announced as gone each time it falters. The cost is that a closed tab is announced as `offline` 30 seconds late. `realtime.offlineAfterMs` in `stator.config.ts` sets the wait: shorten it where knowing sooner matters more.
- **A hidden tab goes to sleep after 30 seconds**, which is when a live page lets its connection go. It is announced as `connected` again when the visitor comes back.
- **Do not persist the list.** A restart drops every connection and announces nothing for them. Each page reconnects and is announced again, so a list held in memory refills, and a persisted one would keep names that never left.
- **It is this process's alone**, like everything live.
- **A session that ends with a page open is announced as `disconnected` from it first**, with the reason `offline`, and then as `ended`. A list kept by page hears the departure without waiting.

## A collection as a source

A [keyed collection](/guides/collections/) announces one thing, `changed`, with the keys written and the keys removed since it last did. One fact covers a batch of writes.

```ts
export const reindex = defineFlow({
  from: products,
  event: 'changed',
  send: (change) => to(SearchIndex, { type: 'REINDEX', keys: [...change.changed], gone: [...change.removed] }),
})
```

Nobody is behind a collection's change, so `who` names no session and a session machine cannot be sent to.

## Ending sessions

A flow is also how one session ends another: `send` can return `endSession(session)` or `endSessions({ field: value })`. See [Ending another session](/reference/server/#ending-another-session) and the [authentication recipe](/recipes/authentication/).

## Flows and security

A flow acts as the server. It decides nothing about who is allowed to do what. That decision belongs to the machine that announces the fact.

- **Guard the transition that emits.** If only a moderator may remove a post, the guard goes on the machine's `REMOVE` transition. The flow that hears `removed` trusts it.
- **Take identity from the server.** A payload should carry what the machine holds in its own context, or `who`, and never an id that arrived in a browser's event.
- **Mark what a flow sends as `serverOnly`.** An event a flow delivers to a shared machine is the server speaking. If a browser that may reach that machine could send the same event, it could pass for the server. `stator check` refuses that: declare the event with `serverOnly<T>()`.

```ts
// machines/inventory.ts
events: events({
  RESERVE: serverOnly<{ items: Item[] }>(),
}),
```

## What a flow cannot do

- **Wait.** `when` and `send` are synchronous. Work that takes time belongs in an [effect](/guides/effects/) of the machine the flow sends to.
- **Remember.** A flow holds no state. State belongs in a machine.
- **Run in a browser.** An island's machine talks to the server by dispatching an event, and a flow can hear what follows.

## Loops

One flow's send can announce a fact another flow hears. A chain that leads back to where it began would never end.

`stator check` reads the flows and refuses a loop it can see, naming each flow in it. At run time a chain sixteen deep is taken for a loop and stopped, with an error that shows the chain. What was already sent stays sent.

## When something goes wrong

- A flow that throws is logged and sends nothing. The event that set it off has already committed.
- A machine that refuses an event a flow sent is logged at debug level with the refusal's code.
- A send to a key that names no instance, or to an instance that could not be loaded, is logged and not delivered.

## Testing a flow

A flow is plain data and two functions, so its `when` and `send` can be called directly in a test. To test that the pieces meet, run the app in-process and send the event a page would: see [Testing](/guides/testing/).
