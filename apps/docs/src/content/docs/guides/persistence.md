---
title: Persistence
description: "Store adapters for session state: in-memory, Redis, and cached Redis with per-session TTL."
sidebar:
  order: 9
---

Session-lifecycle state is persisted to a **store** between requests. Swapping stores is an infrastructure change, and your machines and templates never know. In `stator.config.ts` the store lives at `persistence.session`.

## The Store interface

A store implements eight methods over opaque JSON snapshots, and every one is required:

```ts
interface Store {
  get(sessionId: string, machineName: string): Promise<unknown | null>
  set(sessionId: string, machineName: string, snapshot: unknown, opts?: { ttlSeconds?: number }): Promise<void>
  has(sessionId: string, machineName: string): Promise<boolean>
  deleteSession(sessionId: string): Promise<void>
  renameSession(oldSessionId: string, newSessionId: string): Promise<void>
  expiresAt(sessionId: string): Promise<number | null>
  sessionIds(): AsyncIterable<string>
  sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>>
}
```

TTL is **per session**, not per machine. A whole session expires together, so a cart never loses individual lines mid-checkout.

An app whose store lacks one refuses to start and names the method. The stores that ship with Stator have all eight. The first four read, write and delete a session's snapshots, and the framework needs the other four to rotate and expire sessions:

- `renameSession` moves everything stored for one session id to another. A session is moved when it first gains claims, which the framework does without being asked, and when a route rotates it.
- `expiresAt` answers when a session is due to expire, in epoch milliseconds: `ttlSeconds` on from the last `set` that gave one. It answers `Infinity` for a session held with no expiry and `null` when the store holds nothing for the session.
- `sessionIds` lists the id of every session the store holds data for, as an async iterable, so a large store is walked a few at a time. An id may be given twice. The framework uses it to find the sessions a flow ended.
- `sessionsDue` answers the sessions due at or before a time, soonest first, and no more than `limit` of them. Asked with `Infinity` and a limit of one, it says which session is due next.

### The framework expires sessions

A session expires when it has gone unused for `sessions.ttlSeconds`. The framework does this itself. When a session's time comes it deletes what is stored, disconnects the session's live pages, and has the `Sessions` source announce `ended` with the reason `expired`. A [flow](/guides/flows/#sessions-as-a-source) can hear that, so a machine that tracks who is signed in learns of an expiry as it learns of a sign-out. A session past its time is refused by a request, an effect, a timer and a flow alike, whichever comes first.

The store's part is to keep its sessions in the order they fall due and to say which are due. The server keeps one timer, set for the next session, and nothing for each session.

- **Keeping the order is cheap.** The order is by due time. Sessions are mostly given the same life, so a session that is extended is due after all the others, and the in-memory store moves it to the end of a list. It sorts once if a session is ever given a shorter life. The Redis store updates one entry in a sorted set, in the same round trip as the write.
- **A session that is due is still held.** The framework reads it once more to say whose it was, then deletes it. A store may drop a session on its own a day after it was due, in case nothing came to delete it.
- A session that fell due while the server was stopped is expired when the server starts, and announced like any other.
- An open page does not keep a session alive. Only a request that uses the session does.
- With the in-memory store, sessions are lost when the process stops, and nothing is announced for them.

## In-memory (default)

`InMemoryStore` keeps snapshots in a `Map`. It needs no configuration and suits development, but **state is lost on restart**, so it is not for production.

```ts
persistence: { session: new InMemoryStore() }
```

## Redis

`RedisStore` persists to Redis so state survives restarts and deploys:

```ts
persistence: { session: new RedisStore(process.env.REDIS_URL) }
```

## Cached Redis

`CachedStore` fronts any store with an in-memory cache (write-through), cutting Redis command counts on chatty sessions:

```ts
persistence: {
  session: new CachedStore(new RedisStore(url), {
    memoryTtlSeconds: 300,
    maxEntries: 10_000,
  }),
}
```

A crash loses only the cache, not committed state.

## Choosing from the environment

Most apps want Redis in production and nothing to install locally. You can write that conditional yourself:

```ts
// Works, but degrades in silence
const store = url ? new RedisStore(url) : new InMemoryStore()
```

Written this way, an app with no URL in production runs, looks healthy and loses every session on restart, and the framework cannot tell that from a deliberate choice. `sessionStore` moves the conditional inside, so it can warn you:

```ts
import { sessionStore } from '@statorjs/stator/server'

export default defineConfig({
  persistence: {
    session: sessionStore({
      redisUrl: process.env.REDIS_URL,
      cache: { memoryTtlSeconds: 300, maxEntries: 10_000 },
    }),
  },
})
```

A URL means Redis, wherever it comes from, so pointing CI at a test Redis only takes setting the variable. An absent, empty, or whitespace-only value means in-memory, which is silent in development and, in production, reported by name:

```
stator: REDIS_URL is empty, so session state is in memory and will not survive a restart
```

Passing the key is what says you want durability from the environment. Calling `sessionStore()` with nothing, or omitting `persistence.session` entirely, chooses in-memory deliberately and is never reported. `sharedStore` does the same for [persisted shared machines](#shared-machines). Neither ever refuses to start: persistent storage is assumed to be what you want, never required.

## Knowing what you got

Every startup states the posture, at any log level, so a deploy log never leaves it to inference:

```
stator v4.0.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions CachedStore
stator v4.0.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions in-memory
```

In production, anything at risk also logs a warning: session machines on ephemeral storage, or `persist: true` shared machines with no durable shared store. An app with no session machines has no session state to lose and is left alone. `stator build` notes it when your config declares no session store at all. Which store a declared one resolves to depends on the production environment, which a build machine doesn't have.

## What persists

Only `lifecycle: 'session'` machines are stored through the session `Store`. A shared machine lives in process memory and starts fresh with the process unless it opts in with `persist: true`. See [Sessions and state](/concepts/sessions-and-state/).

## Shared machines

A shared machine with [`persist: true`](/guides/shared-machines/#surviving-restarts-persist-true) is saved through a **SharedStore**, a separate interface from the session store: one blob per machine, and one per instance for a machine with a key, with no TTL. A store you write yourself provides `load`, `save` and `delete`, the last for an instance that reached a [final state](/guides/shared-machines/#an-instance-that-is-finished). `InMemorySharedStore` is the default. Pass `RedisSharedStore` for real durability:

```ts
import { RedisSharedStore } from '@statorjs/stator/server'

const app = await createApp({
  // …
  persistence: { shared: new RedisSharedStore(process.env.REDIS_URL!) },
})
```

When the app starts, a saved snapshot restores the machine before it starts. An unusable snapshot is logged as an error and the machine starts fresh, which is the safe default. Writes are event-driven: whenever a transition touches the machine, the new snapshot is saved. The shared store assumes a single writer, so run one replica.

## What survives a deploy

Machine state is **working state with a TTL, not persistence**. Stator keeps a session's machines across requests, live connections, and deploys that leave their code untouched, and lets them go when the session expires, when a server with no configured store restarts, or when the machine's code has changed.

That last rule is the one to design around: **sessions never outlive the code that made them.** Every persisted snapshot carries a hash of the machine's code (the machine file and every module it reaches, tree-shaken), and a snapshot whose hash does not match the running machine is discarded at the next hydration. The machine starts fresh, as it would for a new session, and a line is logged. A guard you rewrote can never run against state it would not have allowed, and a state you renamed can never strand a session. The rule is the same in `stator dev`, where a save resets the affected machines on their next request, and in production, where a deploy resets the machines whose code changed and `stator build` prints which. It holds for every `Store`.

So anything whose loss would be an incident is a **durable fact**, and durable facts belong outside the machine: in the session's claims, or in your own database. A fresh start then rebuilds the working copy from them, whether for a new session, after TTL expiry or after a reset.

The first durable fact every app meets is **sign-in**. A session's claims survive a reset (they are what middleware gates on), but a machine that keeps "signed in" as state comes back at `initial` and renders the sign-in form to a session that already passed it. `seed` closes that gap. Given the session's claims, it says where a fresh start begins: synchronously, before the first render, with no event and nothing on the wire. It is never consulted when a snapshot hydrates, because the snapshot is the state.

```ts
type Me = { userId: string }

export default defineMachine({
  name: 'AuthMachine',
  lifecycle: 'session',
  context: { userId: '', name: '', role: '' },
  initial: 'anonymous',
  // Every fresh start: claims name the user, the row is read again (nothing is
  // trusted from a cookie), and the session starts signed in. No claims, or a
  // user that no longer exists: start at `initial` with the defaults.
  seed: (session) => {
    const me = session.claims()
    const user = me && findUserById(me.userId)
    return user
      ? { state: 'authenticated', context: { userId: user.id, name: user.name, role: user.role } }
      : undefined
  },
  states: {
    anonymous: { on: { LOGIN: { /* the guarded transition that mints the claims */ } } },
    authenticated: { on: { LOGOUT: { to: 'anonymous' } } },
  },
})
```

`seed` runs under the same rules as a guard: synchronous and quick. A local lookup is fine and a network call is not. A seeded state is entered for real: its entry effect fires and its `after` timers arm, as for any fresh start.

When the database is async, `seed` cannot read the row, so the claims carry what the first render needs, such as the name and role, and `seed` returns them as they stand. The claims are then a copy of the row, and a role changed in the database does not reach a session that is already signed in. Treat a role change as the end of that person's sessions, so they sign in again and get fresh claims. The [authentication recipe](/recipes/authentication/) has the sign-in route, the `seed` and the flow that ends a person's sessions.

Facts that need I/O belong in an **entry effect**, which runs after the commit and reloads them by identity. It knows whose data to load from `meta.session`, which carries the session's [claims](/guides/middleware/):

```ts
type Me = { userId: string }

export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  context: { items: [] as Item[] },
  initial: 'loading',
  states: {
    loading: {
      // Runs on every fresh start — new session, expired session, snapshot
      // reset — and rebuilds the working copy from the durable cart.
      entry: async (_ctx, meta): Promise<CartEvents> => {
        const me = meta.session?.claims()
        const cart = me ? await loadCart(me.userId) : null
        return cart ? { type: 'LOADED', cart } : { type: 'EMPTY' }
      },
      on: {
        LOADED: { to: 'ready', do: (ctx, ev) => { ctx.items = ev.cart.items } },
        EMPTY: { to: 'ready' },
      },
    },
    ready: {
      on: {
        ADD: {
          do: (ctx, ev) => { ctx.items.push(ev.item) },
          effect: async (ctx, _ev, meta) => {
            await saveCart(meta.session!.claims()!.userId, ctx.items)
            return null
          },
        },
      },
    },
  },
})
```

With that shape a reset is a cache miss: deploys, restarts, TTL expiry, a flushed Redis and a second replica all become the same non-event. The first render of a fresh machine shows its `loading` state and the `LOADED` completion lands moments later, over SSE on a [live route](/guides/realtime-sse/) or on the next request otherwise. That is also why sign-in uses `seed` instead: a gate should not flash. `meta.session` and `seed` are for session machines only. Shared machines and islands have no session.

`persist: true` shared machines follow the same rule: they survive restarts while the machine's code is unchanged. A shared tally or counter that must outlive a code change is a durable fact too.

Three things reset a machine:

- **A change to code that can execute as part of it**: states, defaults, guards, actions, effects, selectors, and the used exports of anything it imports. A machine that imports another machine is reset when that machine changes too, because an import may carry values (a default mirrored into context), not only identity.
- **A change to the framework's engine or actor host**, the part of Stator that builds actors, hydrates snapshots and runs effects and timers. A release that touches only the compiler, CLI, renderer or editor tooling leaves sessions alone.
- **A version change in any package the machine's code reaches.** A chart re-exported from a package resets when that package is bumped. Package code itself is never bundled, so its version stands in for its contents.

These do not reset it: comments and formatting, exports nothing in the machine uses, and anything that is not code, such as environment variables, database contents and config.
