---
title: Shared machines
description: "One instance for the whole app, and a rule for who may reach it: live dashboards, tallies, moderation queues and server-originated events."
sidebar:
  order: 13
---

A `lifecycle: 'session'` machine exists once per visitor. A `lifecycle: 'shared'` machine exists **once per server**, and holds state that more than one session can see. It powers cross-session views: an admin dashboard, a live poll tally, an inventory board.

```ts
export default defineMachine({
  name: 'BoardMachine',
  lifecycle: 'shared',
  access: () => true,
  persist: true,
  events: events({ POST: browserAllowed(v.object({ text: v.string() })), SWEEP: serverOnly() }),
  // …
})
```

## Who may reach it: `access`

A shared machine holds everyone's state, so it says who may reach it from a browser. `access` is given the claims of the session asking, or `undefined` for a visitor with none, and answers yes or no:

```ts
// anyone
access: () => true,

// signed-in members
access: (claims: Member | undefined) => claims !== undefined,

// staff
access: (claims: Member | undefined) => claims?.role === 'staff',
```

**With no `access`, no browser reaches the machine.** It is the app's own: a cache, a rate limiter, a queue only server code touches. Leaving the line out never exposes anything.

The rule covers every way a browser reaches a machine:

| A browser | Without access |
| --- | --- |
| loads a page that reads the machine | `403`, shown as the app's `403.stator` when it has one |
| asks a [data route](/guides/api-routes/) that reads it | `403` |
| sends it an event | `403`, and the machine does not see the event |
| holds a live connection to a page that reads it | the page is told to load again |

The rule is asked again whenever the session's claims change. Writing claims closes the session's live connections in every tab. Each page connects again and is asked afresh: a page the session may no longer see is told to load again, and that request gets the route's own answer. Nothing the machine does in between is sent to the closed connection. A session that gains access is let in by its next request.

Read the claims and nothing else. A fact that decides access, such as a role, belongs in the session's [claims](/guides/middleware/). Set it where the visitor signs in.

**Server code is not asked.** [`boot`](/recipes/startup-and-background-work/), an effect, an `after` timer, a [flow](/guides/flows/) and `app.dispatch` act as the app itself. A route's `dispatch(Machine, event)` sends for the person whose request it is, so it is asked, and a refused one answers the request with a `403`. A route that acts on its own authority says so with [`{ as: system }`](/reference/machine/#reading-who-sent-the-event).

### Asking before reading

**A page that reads a machine its visitor may not reach is refused whole, with a `403`.** So a page asks first, with `Stator.request.canReach(machine)`, and decides what such a visitor gets. A machine whose `access` reads the claims cannot be read until the page has asked: a `read` or a `send` before the question is a type error. A machine with `access: () => true` needs no question. [Routing and pages](/guides/routing/#asking-before-reading-a-shared-machine) shows how to ask in a page and in a data route.

### What the rule does not do

`access` decides whether a session reaches the machine at all. It does not choose what that session sees of it, or which events it may send:

- **What a visitor sees** is the page's choice. A selector takes what it needs to know about the viewer as an argument, as in `read(board, (b) => b.visibleTo(isMember))`.
- **What a visitor may send** is each event's own matter, below.

## An instance per key

A shared machine has one instance. Give it a `key` and it has one per key: an organization's customers, a document's editors, a room's messages. The key is a schema, as an event's payload is, and it gives a string or a number:

```ts title="machines/org-customers.ts"
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/)),
  access: (claims: Member | undefined, key: string) => claims?.orgId === key,
  events: events({
    SEATS: browserAllowed(v.object({ id: v.string(), by: v.picklist([1, -1]) })),
    LOADED: serverOnly<{ rows: Customer[] }>(),
  }),
  load: async (orgId) => ({ context: { rows: await loadRows(orgId) } }),
  context: { rows: [] as Customer[] },
  initial: 'ready',
  states: {
    ready: { on: { SEATS: adjustSeats } },
  },
})
```

**`Machine.at(key)` names an instance.** On a page, which instance depends on the request, so the page's machines are a function of it:

```astro title="routes/orgs/[org]/customers.stator"
---
const [staff, customers] = Stator.machines((request) => [
  StaffMachine,
  OrgCustomers.at(request.params.org),
])
if (!Stator.request.canReach(customers)) return Stator.response.notFound()
---
<ul>{each(read(customers, (c) => c.rows), (row) => <CustomerRow row={row} />, { key: (r) => r.id })}</ul>
```

The function runs before the rest of the frontmatter, and the page renders once every instance it names is ready. A key comes from what the request carries, such as a URL parameter, a query value or the session's claims. [Routing and pages](/guides/routing/#declare-machine-reads) has the rules for what the function may contain.

Server code names an instance the same way where it sends:

```ts
// a route, a webhook, boot
await dispatch(OrgCustomers.at(orgId), { type: 'SEATS', id, by: 1 })
```

A [flow](/guides/flows/) names one where it sends, with `to(OrgCustomers.at(key), event)`, and the instance is loaded before it is handed the event.

- **`access` is given the key**, and `meta.key` in an effect is the same value, typed as the schema gives it. In `access` you write the key's type yourself, and a type that is not the schema's is an error. It is what makes a key from the URL safe: the page at `/orgs/acme/customers` names `acme`'s instance, and the rule checks the visitor against that organization. The key is checked against the schema first, and the rule is asked before anything is started, so a visitor who may not reach an instance never brings one into being.
- **A key that does not fit is a page that is not found.** In `dispatch` it is a refusal with `code: 'invalid'`, as for a payload.
- **No key names nothing.** `at(undefined)` and `at(null)` are taken, for a key that comes from claims a visitor may not have: `OrgCustomers.at(request.claims()?.orgId)`. Nothing is reachable through it, so `canReach` says no and the page answers as it does for anyone else who may not reach the instance.
- **An instance starts when something first reaches it**: a page a visitor may read, or an event from server code.
- **`load` fills it first.** It is given the key, may await, and answers where the instance starts: `{ context, state? }`. The framework awaits it before the page that named the instance renders, every instance a page names at once, so the first reader is shown a full page and the page's render stays synchronous. A second reader finds the instance held and waits for nothing.
- **`load` says which keys exist.** Answering `undefined` means the key names nothing: no instance is held, the page is not found, and an event sent to it is refused. Not every machine with a key has a record to load: a machine of each person's settings, keyed by their id, has none. What every one needs is something that says which keys a visitor may reach. That is a `load`, or an `access` rule that is given the key and checks it, as `(claims, key) => claims?.userId === key` does. A machine with a key and neither is an error to define.
- **Each instance is its own.** Its state, its effects and its `after` timers are separate, and a live page is patched when its own instance changes and not when another does.
- **A page's events go to the instance it named.** The browser cannot redirect one to another key: an event for an instance the page did not render is refused, with the answer a visitor who may not reach it gets.
- **An island names an instance the same way**: `dispatch(OrgCustomers.at(orgId), event)`. It reaches an instance the island's page named, and no other.
- **A number stays a number.** A schema that turns the `'42'` in a URL into `42` names instance `42`, and `at('42')` and `at(42)` are the same instance.

A machine named without a key where it has one is a type error, in a page and in `dispatch`.

:::danger[`load` is the guard on which keys exist]
`access` answers who may reach an instance. It does not answer whether the instance should exist. When the rule lets in anyone, or anyone who is signed in, a key is whatever a visitor types into a URL, and every key they invent would start an instance and run whatever the machine does when it starts.

So `load` checks the key against something the server already holds, a row or a list of known ids, and answers `undefined` for the rest. Do the check there and nowhere else: a page that looks the key up first does not cover an event or a flow that names the same instance.
:::

A `load` that throws fails every request that waited for it, a page as a `500`, and the next request asks again. One that takes longer than ten seconds is treated the same way. `loadTimeout` on the machine sets the time in milliseconds. The framework cannot stop the work itself, so `load` is handed a `signal` that is aborted when its time is up. Pass it to the query or the fetch:

```ts
loadTimeout: 3_000,
load: async (orgId, { signal }) => ({ context: { rows: await loadRows(orgId, signal) } }),
```

For a machine with one instance, a `load` that runs out of time stops the app from starting and the error names the machine.

### How long an instance is kept

An instance is in memory while it is needed, and is let go a minute after:

- **It is needed while a live page that named it is open**, and while one of its effects is running.
- **A page with no live connection, an event and a `dispatch` each keep it a minute more.**
- **Its own work does not keep it.** An `after` timer of its own that fires and an effect of its own that completes are not a reach, so neither starts the minute again.
- **Then it is let go.** It leaves memory, and its `after` timers are cancelled. A machine that polls on a timer stops when nobody is looking and starts again when somebody is.
- **The next reach brings it back**, awaited as the first was.

What it comes back with depends on what the machine has:

| The machine has | An instance comes back from | So it comes back with |
| --- | --- | --- |
| `persist: true` | its saved snapshot | everything it held. A timer whose time passed while it was away fires when it is back |
| `load` | `load`, asked again | what `load` answers. Anything else starts from the defaults |
| both | the snapshot when one is saved, and `load` when not | |
| neither | nothing | it is never let go, and is held until the process ends |

A machine with `load` alone is a view of what `load` reads, so what it changes it writes there. A machine with `persist` is its own record: each instance is saved under its own id when it changes, and read back by a process that starts later.

`idle` sets the time in milliseconds:

```ts
persist: true,
idle: 10 * 60_000,
```

### An instance that is finished

Some instances end: an auction closes, a game is over, a draft is published. Mark the state `final`:

```ts
states: {
  open: { on: { BID: { /* … */ }, CLOSE: { to: 'closed' } } },
  closed: { final: true },
},
```

An instance that enters a final state is finished:

- **Its saved snapshot is deleted.**
- **It leaves memory as soon as no live page that named it is open**, without waiting out its idle time. A page that is open goes on showing where it ended.
- **The next reach of that key starts a new instance**, from `load` when the machine has one and from the defaults when not. What should outlast the instance is written somewhere `load` reads, by the transition that ends it.

A final state is an end, so it declares no `on`, `entry` or `after`. It is also the one way a machine with neither `persist` nor `load` lets an instance go.

A machine holds at most 10,000 instances at once. At that limit the one reached longest ago that nobody needs is let go to make room, and when none can be, the new key is refused.

A timer that must fire while nobody is looking needs something outside the process to send its event, since an instance that was let go has no timers.

## What a browser may send

Each of a machine's events says who sends it. `browserAllowed(schema)` is an event a page, a form or an island sends, and `browserAllowed()` is one with no payload. `serverOnly<T>()` is an event only server code sends, such as a timer's or a flow's. An event that says neither is a type error, and the app does not start.

An event that needs more than "may reach the machine" asks in its guard who sent it, with [`sender()`](/reference/machine/#reading-who-sent-the-event):

```ts
CLOSE: {
  when: (_ctx, _ev, { sender, refuse }) => {
    const who = sender()
    return who.system || who.claims?.role === 'staff' || refuse('forbidden')
  },
  to: 'closed',
},
```

`sender()` is the system for the app's own code (a timer, an effect's completion, `boot`, `app.dispatch`, a route that passes `{ as: system }`) and a person, with their claims, for a browser's event and a route's `dispatch`. A shared machine belongs to no session, so `claims()` is not there to call in its guard: it is a type error, and `sender()` is what to read.

**Who someone is comes from `sender()`, never from the event.** A payload is whatever the browser sent, so a `userId` field in it proves nothing. An action is handed `sender()` as a guard is, and a transition's effect reads it as `meta.sender()`, so a shared machine can record who asked without an id in the event:

```ts
POST: {
  when: (_ctx, _ev, { sender, refuse }) => {
    const who = sender()
    return (!who.system && who.claims !== undefined) || refuse('forbidden')
  },
  do: (ctx, ev, { sender }) => {
    const who = sender()
    if (who.system || !who.claims) return
    ctx.posts.push({ text: ev.text, by: who.claims.userId })
  },
},
```

A state's entry effect follows no event, so it has no `sender`.

:::danger[A guard is the only thing that decides who may send an event]
`access` lets a session reach the machine. After that, every event marked `browserAllowed` can be sent by every session it lets in, whatever the page draws. The mark says a browser may send the event. It does not say which visitor may. Hiding a button does not withhold the event: anyone can post it by hand. Nothing in the framework can tell that a guard is missing, because an event with no guard is a legitimate thing to write.

Check each event of a shared machine against three questions. Should a browser send it at all? If not, mark it `serverOnly`. May everyone the machine lets in send it? If not, guard it on `sender()`. Does it name a record? Then the guard checks that the record is one this sender may change.
:::

`stator check` and the editor report a `machine.send(…)` or an island `dispatch(Machine, …)` aimed at a shared machine with no `access` as a type error at the call.

## Events from the server

Server code reaches a shared machine two ways, and neither is asked the `access` rule.

- **A [flow](/guides/flows/)** carries a fact another machine announces, with `to(BoardMachine, event)` or `to(OrgCustomers.at(key), event)`. To the guard, `sender()` is whoever sent the event that led to the fact.
- **[`app.dispatch`](/guides/dispatching-events/#where-dispatch-happens)** sends from code with no request behind it, such as a webhook, a cron job or `boot`. To the guard, `sender()` is the system.

Sometimes what decides is state a session machine holds, such as the step a visitor has reached in checkout, and not the claims. Then the session machine is the gate. The page sends to it, its guard decides, it announces a fact with `emit`, and a flow carries that fact to a shared machine that has no `access`. **What the fact carries must come from the session machine's context, and never from fields of the incoming event.**

## Reading another machine: `peers`

A machine that needs to consult another names it in `peers`. Its guards, actions and selectors are then handed that machine's selectors under its name:

```ts title="machines/cart.ts"
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import InventoryMachine from './inventory.ts'

export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  peers: [InventoryMachine],
  events: events({ ADD: browserAllowed(v.object({ sku: v.string() })) }),
  context: { lines: [] as string[] },
  initial: 'open',
  states: {
    open: {
      on: {
        ADD: {
          when: (_ctx, ev, { peers }) => (peers.InventoryMachine.stock[ev.sku] ?? 0) > 0,
          do: (ctx, ev) => { ctx.lines.push(ev.sku) },
        },
      },
    },
  },
})
```

**Peers are read-only.** A machine reads a peer's state and never sends to it. Sending between machines is a flow's. The cart above reads the inventory, a flow takes a placed order off it, and the inventory never imports the cart.

A list names machines that have no key, and [collections](/guides/collections/#consulting-peers). To read one instance of a machine with a key, write `peers` as a function of who the machine is:

```ts
// a machine with a key reads the instance that shares its key
peers: (who) => [Plan.at(who.key)],

// a session machine reads the instance its claims name
peers: (who) => [Plan.at(who.claims()?.orgId)],
```

- **`who` is the machine's own key or session**: `who.key` on a machine with a key, and `who.claims()` on a session machine. The parameter needs no type written on it.
- **A peer named by key may be absent**, so it is typed `T | undefined`. Its key may name nothing, or the claims it is read from may not be there: `peers.Plan?.seats ?? 0`.
- **The function names the same machines whoever asks.** Only the key changes. It is asked once with no key and no claims when the machine is defined, so let a key be absent, as `who.claims()?.orgId` does.
- **The instance read is held in memory while its reader is.**
- **Machines that read one another in a circle are refused** where they are defined, by name. Two machines that each wait on the other's `load` are reported when the app starts.

## Effects and timers on shared machines

[Entry effects and `after` timers](/guides/effects/) work on a shared machine as they do on a session machine, with no session attached. A completion is sent back into the machine and reaches live pages like any other change. On a machine with a key, each instance runs its own effects and timers. A shared machine is the right home for a clock every visitor shares, such as a cache that refreshes itself: see [Who owns the clock](/guides/effects/#who-owns-the-clock).

## Surviving restarts: `persist: true`

A shared machine lives in process memory and starts fresh on a deploy, which is often correct: a cache should reset. When state must survive, opt in:

```ts
lifecycle: 'shared',
persist: true,
```

The machine is saved through the shared store whenever a transition changes it, and restored before it starts. It survives restarts while its code is unchanged. [Persistence](/guides/persistence/#shared-machines) covers the store and what survives a deploy. `persist: true` on a session machine is an error where the machine is defined, because a session machine is always saved through the session store.

## The single-replica caveat

Shared machines are in-process singletons. Two replicas would each run their own copy and drift, and the shared store assumes a single writer. Run one replica of an app with persisted shared machines.
