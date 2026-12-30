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
  events: events({ POST: v.object({ text: v.string() }), SWEEP: serverOnly() }),
  // …
})
```

## Who may reach it: `access`

A session machine belongs to one visitor, so there is nothing to decide about who reaches it. A shared machine holds everyone's state, so it says who may reach it from a browser. `access` is given the claims of the session asking, or `undefined` for a visitor with none, and answers yes or no:

```ts
// anyone
access: () => true,

// signed-in members
access: (claims: Member | undefined) => claims !== undefined,

// staff
access: (claims: Member | undefined) => claims?.role === 'staff',
```

**With no `access`, no browser reaches the machine.** It is the app's own: a cache, a rate limiter, a queue only server code touches. Opening a machine is something you write, and leaving the line out never exposes anything.

The rule covers every way a browser reaches a machine, and gives one answer for all of them:

| A browser | Without access |
| --- | --- |
| loads a page that reads the machine | `403`, shown as the app's `403.stator` when it has one |
| asks a [data route](/guides/routing/) that reads it | `403` |
| sends it an event | `403`, and the machine does not see the event |
| holds a live connection to a page that reads it | the page is told to load again |

The rule is asked again whenever the session's claims change. Writing claims closes the session's live connections, in every tab. Each page connects again by itself and is asked afresh: a page the session may no longer see is told to load again, and that request gets the route's own answer, the `403` or the redirect the fence writes after `canReach`. Nothing the machine does in between is sent to the closed connection. A session that gains access is let in by its next request.

Read the claims and nothing else. The rule is asked on every request, and a fact that decides access, such as a role, belongs in the session's [claims](/concepts/sessions-and-state/). Set it where the visitor signs in.

**Server code is not asked.** [`boot`](/recipes/startup-and-background-work/), an effect, an `after` timer, a subscription and `app.dispatch` act as the app itself. A route's `dispatch(Machine, event)` sends for the person whose request it is, so it is asked, and a refused one answers the request with a `403`. A route that acts on its own authority says so with [`{ as: system }`](/reference/machine/#reading-who-sent-the-event).

### Asking before reading

A page that reads a machine its visitor may not reach is refused whole, with a `403`. So a page asks first, with `Stator.request.canReach(machine)`, and decides what such a visitor gets:

```astro title="routes/desk.stator"
---
const [board] = Stator.machines([BoardMachine])
if (!Stator.request.canReach(board)) return Stator.response.redirect('/login', 303)
---
<p>{read(board, (b) => b.open)} open tickets</p>
```

**The types hold you to it.** A machine whose `access` reads the claims cannot be read until the page has asked. A `read`, a `send` or a property of it before the question is a type error in the editor and in `stator check`, and the error names `AskCanReachFirst`. After the question the machine is typed as itself. A machine with `access: () => true` reaches everyone, so it needs no question.

A page lists its machines once, for every visitor, so a page for guests and members alike names a members' machine for both. Ask in the frontmatter, keep the answer, and read the machine only where it is yes:

```astro title="routes/index.stator"
---
const [auth, prefs] = Stator.machines([AuthMachine, PrefsMachine])
const watches = Stator.request.canReach(prefs)
---
{watches && (
  <footer>watching: {read(prefs, (p) => p.watchedBy(auth.userId).length)}</footer>
)}
```

A guest's page never reads `PrefsMachine`, so it renders. The answer is the request's, taken once: a visitor whose access changes sees the difference when the page next loads.

A data route asks the same way, with its handler's `request`:

```ts
handler: (request, { machines }) => {
  if (!request.canReach(machines.BoardMachine)) return new Response(null, { status: 403 })
  return { open: machines.BoardMachine.open }
}
```

**What a refused visitor sees.** A page that reads without asking, in code the types did not check, still answers `403`. The app's [`routes/403.stator`](/guides/routing/#a-page-for-any-other-status) is shown for it when there is one, and that page can redirect to sign-in for the whole app.

### What the rule does not do

`access` decides whether a session reaches the machine at all. It does not choose what that session sees of it, or which events it may send:

- **What a visitor sees** is the page's choice. A selector takes what it needs to know about the viewer as an argument, as in `read(board, (b) => b.visibleTo(isMember))`.
- **What a visitor may send** is each event's own matter, below.

## An instance per key

A shared machine has one instance. Give it a `key` and it has one per key: an organisation's customers, a document's editors, a room's messages. The key is a schema, as an event's payload is, and it gives a string or a number:

```ts title="machines/org-customers.ts"
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/)),
  access: (claims: Member | undefined, key: string) => claims?.orgId === key,
  events: events({
    SEATS: v.object({ id: v.string(), by: v.picklist([1, -1]) }),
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

The function runs before the rest of the frontmatter, and the page renders once every instance it names is ready. That is why it is a function and not a line of frontmatter: it is given the request, and it uses nothing else the frontmatter declares. A key comes from what the request carries, such as a URL parameter, a query value or the session's claims. It is an arrow that returns its array directly, with no body of statements, so the page's machines are still known when it is compiled. A key in it is read, and not computed: the request and what is on it, such as `request.claims<Member>()?.orgId` or `request.headers.get('x-org')`, a constant, and `??` for a fallback. Calling anything else there is a compile error, because the function runs for every request the page takes. A key that needs to change shape, from the `'42'` in a URL to the number `42`, is changed by the key's schema. A page whose machines have no key keeps the list: `Stator.machines([StaffMachine, CartMachine])`.

Server code names an instance the same way where it sends:

```ts
// a route, a webhook, boot
await dispatch(OrgCustomers.at(orgId), { type: 'SEATS', id, by: 1 })
```

- **`access` is given the key**, and `meta.key` in an effect is the same value, typed as the schema gives it. In `access` you write the key's type yourself, and a type that is not the schema's is an error. It is what makes a key from the URL safe: the page at `/orgs/acme/customers` names `acme`'s instance, and the rule checks the visitor against that organisation. The key is checked against the schema first, and the rule is asked before anything is started, so a visitor who may not reach an instance never brings one into being.
- **A key that does not fit is a page that is not found.** In `dispatch` it is a refusal with `code: 'invalid'`, as for a payload.
- **No key names nothing.** `at(undefined)` and `at(null)` are taken, for a key that comes from claims a visitor may not have: `OrgCustomers.at(request.claims<Member>()?.orgId)`. Nothing is reachable through it, so `canReach` says no and the page answers as it does for anyone else who may not reach the instance.
- **An instance starts when something first reaches it**: a page a visitor may read, or an event from server code.
- **`load` fills it first.** It is given the key, may await, and answers where the instance starts: `{ context, state? }`. The framework awaits it before the page that named the instance renders, every instance a page names at once, so the first reader is shown a full page and the page's render stays synchronous. A second reader finds the instance held and waits for nothing.
- **`load` says which keys exist.** Answering `undefined` means the key names nothing: no instance is held, the page is not found, and an event sent to it is refused. A machine with a key that anyone may reach must have a `load` for this reason, or anyone could start an instance for every key they type. It is an error to define one without.
- **Effects are handed the key** as `meta.key`, for a write that follows a change.
- **Each instance is its own.** Its state, its effects and its `after` timers are separate, and a live page is patched when its own instance changes and not when another does.
- **A page's events go to the instance it named.** The browser cannot redirect one to another key: an event for an instance the page did not render is refused, with the answer a visitor who may not reach it gets.
- **An island names an instance the same way**: `dispatch(OrgCustomers.at(orgId), event)`. It reaches an instance the island's page named, and no other.
- **A number stays a number.** A schema that turns the `'42'` in a URL into `42` names instance `42`, and `at('42')` and `at(42)` are the same instance.

A machine named without a key where it has one is a type error, in a page and in `dispatch`.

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
- **Then it is let go.** It leaves memory, and its `after` timers are cancelled. A timer does not keep an instance, so a machine that polls on a timer stops when nobody is looking and starts again when somebody is.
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

:::caution[What an instance per key does not do yet]
`peers` and `subscribes` are not available on a machine with a key. A timer that must fire while nobody is looking needs something outside the process to send its event.
:::

## What a browser may send

A browser the rule lets in may send the machine any event that is not marked `serverOnly`. So an event only server code should send carries the mark, in the [`events()` map](/reference/machine/#declaring-events):

```ts
events: events({
  POST: v.object({ text: v.string() }),      // a visitor's
  SWEEP: serverOnly(),                        // a timer's
  IMPORTED: serverOnly<{ rows: Row[] }>(),    // an effect's
}),
```

`stator dev` lists, when it starts, each event a timer or a subscription sends that a browser could send too. An event that needs more than "may reach the machine" asks in its guard who sent it, with [`sender()`](/reference/machine/#reading-who-sent-the-event):

```ts
CLOSE: {
  when: (_ctx, _ev, { sender, refuse }) => {
    const who = sender<Member>()
    return who.system || who.claims?.role === 'staff' || refuse('forbidden')
  },
  to: 'closed',
},
```

:::danger[A guard is the only thing that decides who may send an event]
`access` lets a session reach the machine. After that, every event not marked `serverOnly` can be sent by every session it lets in, whatever the page draws. Hiding a button does not withhold the event: anyone can post it by hand.

So an event that only some of those people may send needs a guard that reads `sender()` and refuses the rest. Write the guard first, and treat the button as decoration. Nothing in the framework can tell that a guard is missing, because an event with no guard is a legitimate thing to write.

Check each event of a shared machine against three questions. Should a browser send it at all? If not, mark it `serverOnly`. May everyone the machine lets in send it? If not, guard it on `sender()`. Does it name a record? Then the guard checks that the record is one this sender may change.
:::

`stator check` and the editor report a `machine.send(…)` or an island `dispatch(Machine, …)` aimed at a shared machine with no `access` as a type error at the call.

## Events from the server

**From other machines, through emits.** A machine `emit`s and the shared machine `subscribes`. When the source is a session machine the framework adds `sourceSessionId` to the event, so the shared machine knows which session it came from. This is the path for "every order updates the shared board".

**From server code, through `app.dispatch`.** Webhooks, cron jobs and anything else with no HTTP session use the typed entry point on the app object, which `createApp` and `createDevApp` both return:

```ts
import Board from './machines/board.ts'

const app = await createApp({ /* … */ })

// e.g. inside a webhook handler or a setInterval:
await app.dispatch(Board, { type: 'SWEEP' })
```

`app.dispatch` sends the event, persists the machine if it opted in, and fans the change out to every live connection whose page reads it. A cron job can move a dashboard in real time.

## When the authority lives in a session machine

`access` and `sender()` read the session's claims. Sometimes what decides is state a session machine holds, such as a step a visitor has reached in a flow. Then the session machine is the gate: the page sends to it, its guard decides, and the shared machine subscribes to what it emits.

```ts title="machines/checkout.ts"
export default defineMachine({
  name: 'CheckoutMachine',
  lifecycle: 'session',
  events: events({ PLACE: null }),
  emits: { orderPlaced: { payload: (ctx) => ({ items: ctx.items }) } },
  context: { items: [] as Item[], paid: false },
  initial: 'ready',
  states: {
    ready: {
      on: {
        PLACE: { when: (ctx) => ctx.paid, emit: 'orderPlaced' },
      },
    },
  },
})
```

```ts title="machines/inventory.ts"
// lifecycle: 'shared', with no access: only the subscription changes it
events: events({ ORDER_PLACED: serverOnly<{ items: Item[] }>() }),
subscribes: [{ from: Checkout, event: 'orderPlaced', dispatch: 'ORDER_PLACED' }],
```

:::caution[The payload comes from context]
The session machine's events are ordinary browser events, and anyone can send them from devtools. What the emit carries must come from the session's **context**, put there by a guard or a verified handler, and never from fields on the incoming event.
:::

## Effects and timers on shared machines

[Entry effects and `after` timers](/guides/effects/) work on shared machines exactly as on session machines, with one difference in *when*: they fire on wall clock, with no session attached — a shared machine's clock is process housekeeping, not work done on behalf of a viewer. That makes shared machines the right home for a self-revalidating cache or a circuit breaker:

```ts
states: {
  fresh: {
    after: [{ delay: CACHE_TTL_MS, send: { type: 'EXPIRE' } }],
    on: { EXPIRE: { to: 'stale' } },
  },
  stale: {
    entry: async (): Promise<Events> => ({ type: 'REFRESHED', data: await fetchUpstream() }),
    on: { REFRESHED: { to: 'fresh', do: (ctx, ev) => { ctx.data = ev.data } } },
  },
},
```

Completions dispatch back into the machine and fan out to live routes like any other change to a shared machine. The dev server's poll-loop lint skips shared machines: a server clock that need not survive a restart belongs here, not on a session machine.

## Surviving restarts: `persist: true`

Shared machines live in process memory and reset on deploy, which is often correct (a cache should reset). When state must survive, opt in:

```ts
lifecycle: 'shared',
persist: true,
```

Persisted shared machines snapshot through an **SharedStore**, a separate interface from the session store (one blob per machine, no TTL). `InMemorySharedStore` is the default. Pass `RedisSharedStore` for real durability:

```ts
import { RedisSharedStore } from '@statorjs/stator/server'

const app = await createApp({
  // …
  persistence: { shared: new RedisSharedStore(process.env.REDIS_URL!) },
})
```

On boot, a persisted snapshot restores the actor before it starts. An unusable snapshot logs loudly and boots fresh, which is the safe default. Writes are event-driven: whenever a transition touches the machine, the new snapshot is saved.

Setting `persist: true` on a *session* machine is a define-time error: session machines always persist through the session store.

## The single-replica caveat

Shared machines are in-process singletons. Two replicas would each run their own copy and drift, and the SharedStore assumes a single writer. Run one replica of an app with persisted shared machines.

## Mutual machine relationships

Sometimes two machines relate in both directions: a session cart names the shared inventory in `peers:` (stock-ceiling guards) while inventory `subscribes:` to the cart's `orderPlaced`. Declaring each half in its own module would make the two files import each other, a cycle the module loader resolves by handing one side `undefined`. Stator reports it at boot with a named error.

The pattern: **the importing end owns both halves.** The machine that already imports the other attaches the reverse subscription after definition:

```ts title="machines/cart.ts"
// already imports inventory for peers:
const CartMachine = defineMachine({ peers: [InventoryMachine], /* … */ })

InventoryMachine.subscribes.push({
  from: CartMachine,
  event: 'orderPlaced',
  dispatch: 'ORDER_PLACED',
})

export default CartMachine
```

The store still validates the emit name at construction, so the wiring stays checked.
