---
title: App machines
description: "One shared instance per server: live dashboards, tallies, and server-originated events."
sidebar:
  order: 13
---

A `lifecycle: 'session'` machine exists once per visitor. A `lifecycle: 'app'` machine exists **once per server** — shared state every session can see. It's what powers cross-session views: an admin dashboard, a live poll tally, an inventory board.

```ts
export default defineMachine({
  name: 'BoardMachine',
  lifecycle: 'app',
  persist: true,
  subscribes: [{ from: Ping, event: 'pinged', dispatch: 'BUMP' }],
  // …
})
```

## How events reach an app machine

Two ways, by design:

**From sessions, via emits.** A session machine `emit`s; the app machine `subscribes`. The framework injects `sourceSessionId` into the dispatched event so the app machine knows who triggered it. This is the path for "every order updates the shared board."

**From server code, via `dispatchToApp`.** Webhooks, cron jobs, and anything else with no HTTP session use the typed server-originated entry point — a method on the app object (`createApp` and `createDevApp` both return it):

```ts
import Board from './machines/board.ts'

const app = await createApp({ /* … */ })

// e.g. inside a webhook handler or a setInterval:
await app.dispatchToApp(Board, { type: 'BUMP', by: 5 })
```

`dispatchToApp` sends the event, persists the machine if it opted in, and fans the change out to every live SSE connection whose route reads it — a cron job can move a dashboard in real time.

**The browser never sends an event to an app machine.** Every client event goes to a session machine; when shared state has to change, the session machine emits and the app machine subscribes. This is a rule of the framework, not a gap waiting to be filled:

- A session machine holds one visitor's state, so the worst a forged event can do is change the sender's own session. An app machine holds everyone's, so a handler the browser could reach would be a public endpoint for shared state.
- A browser's event arrives through a session machine, which is one place to decide what a visitor may ask for at all. The app machine's guard can still ask who it was: an event passed on by a subscription keeps its sender, read with [`sender()`](/reference/machine/#reading-who-sent-the-event).
- The app machine's `subscribes` stays the complete list of what can change it.

**Mark an app machine's events `serverOnly`.** The rule above is what keeps a browser out today, and the mark changes nothing yet. 4.0 is planned to drop the rule and let a browser send any event that is not marked to a machine it may reach, so an event left unmarked would open. `stator dev` lists the unmarked events of app machines when it starts. Declare each with `serverOnly<T>()`, or `serverOnly(schema)` to keep its schema, as in [server-only events](/recipes/server-only-events/).

The rule is enforced in three places. `stator check` and the editor report a template `machine.send(…)` or an island `dispatch(Machine, …)` aimed at an app machine as a type error at the call. At runtime, `/__events` refuses one with a 403.

## Buttons that drive shared state: the gateway pattern

When a page needs to command an app machine — an admin "restock" button, a "close poll" control — route it through a **gateway session machine**. The gateway's guards are the authorization boundary (they run against the session's own context); the app machine's `subscribes:` stays the complete audit of who can change it:

```ts title="machines/admin.ts"
// lifecycle: 'session'
export default defineMachine({
  name: 'AdminMachine',
  lifecycle: 'session',
  events: events({ REQUEST_RESTOCK: v.object({ sku: v.string() }) }),
  emits: { restockRequested: { payload: (_ctx, ev) => ({ sku: ev.sku }) } },
  context: { isAdmin: false },
  initial: 'ready',
  states: {
    ready: {
      on: {
        REQUEST_RESTOCK: {
          when: (ctx) => ctx.isAdmin, // ← the gate
          emit: 'restockRequested',
        },
      },
    },
  },
  selectors: {},
})
```

```ts title="machines/inventory.ts"
// lifecycle: 'app'
subscribes: [{ from: Admin, event: 'restockRequested', dispatch: 'REQUEST_RESTOCK' }],
```

The button sends to the gateway (its own session state — always legal), the guard authorizes, the emit crosses lifecycles with `sourceSessionId` attached, and persistence, effects, and SSE fan-out all behave normally from there.

:::caution[Gateways don't launder authority]
A gateway's `REQUEST_*` events are ordinary session events — dispatchable from browser devtools via `/__events` like any other. Authority in the emit payload must come from the session's **context** (put there by a verified handler or guard, as `isAdmin` is above), never from fields on the incoming event — otherwise any visitor can forge the request the gateway was supposed to gate. If a handler has no choice but to thread authority through the event itself, make the event prove itself: sign the claims server-side (an HMAC with a server secret) and verify in the guard — guards are synchronous, and so is `node:crypto`.
:::

## Effects and timers on app machines

[Entry effects and `after` timers](/guides/effects/) work on app machines exactly as on session machines, with one difference in *when*: they fire on wall clock, with no session attached — an app machine's clock is process housekeeping, not work done on behalf of a viewer. That makes app machines the legitimate home for a self-revalidating cache or a circuit breaker:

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

Completions dispatch back into the machine and fan out to live routes like any other app-machine change. The dev server's poll-loop lint deliberately skips app machines — a non-durable server clock belongs here, not on a session machine.

## Surviving restarts: `persist: true`

App machines live in process memory and reset on deploy — often correct (a cache should reset). When state must survive, opt in:

```ts
lifecycle: 'app',
persist: true,
```

Persisted app machines snapshot through an **AppStore** — a deliberately separate interface from the session store (one blob per machine, no TTL). `InMemoryAppStore` is the default; pass `RedisAppStore` for real durability:

```ts
import { RedisAppStore } from '@statorjs/stator/server'

const app = await createApp({
  // …
  persistence: { app: new RedisAppStore(process.env.REDIS_URL!) },
})
```

On boot, a persisted snapshot restores the actor before it starts. An unusable snapshot logs loudly and boots fresh — restart-fresh is the safe default. Writes are event-driven: whenever a transition touches the machine, the new snapshot is saved.

Setting `persist: true` on a *session* machine is a define-time error — session machines always persist through the session store.

## The single-replica caveat

App machines are in-process singletons. Two replicas would each run their own copy and drift; the AppStore assumes a single writer. Multi-replica app state is deferred with a designed path (leader/backplane) — don't scale out with persisted app machines until it lands.

## Mutual machine relationships

Sometimes two machines relate in both directions: a session cart names the shared inventory in `peers:` (stock-ceiling guards) while inventory `subscribes:` to the cart's `orderPlaced`. Declaring each half in its own module would make the two files import each other — a cycle the module loader resolves by handing one side `undefined` (Stator diagnoses this at boot with a named error).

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

The store still validates the emit name at construction, so the wiring stays checked. First-class support (lazy refs or name-based subscribe) is a design candidate.
