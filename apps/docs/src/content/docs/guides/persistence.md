---
title: Persistence
description: "Store adapters for session state: in-memory, Redis, and cached Redis with per-session TTL."
sidebar:
  order: 9
---

Session-lifecycle state is persisted to a **store** between requests. Swapping stores is an infrastructure change — your machines and templates never know. In `stator.config.ts` the store lives at `persistence.session`.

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

TTL is **per session**, not per machine — a whole session expires together, so a cart never loses individual lines mid-checkout.

An app whose store lacks one refuses to start and names the method. The stores that ship with Stator have all eight. The first four read, write and delete a session's snapshots, and the framework needs the other four to rotate and expire sessions:

- `renameSession` moves everything stored for one session id to another. A session is moved when it first gains claims, which the framework does without being asked, and when a route rotates it.
- `expiresAt` answers when a session is due to expire, in epoch milliseconds: `ttlSeconds` on from the last `set` that gave one. It answers `Infinity` for a session held with no expiry and `null` when the store holds nothing for the session.
- `sessionIds` lists the id of every session the store holds data for, as an async iterable, so a large store is walked a few at a time. An id may be given twice. The framework uses it to find the sessions a flow ended.
- `sessionsDue` answers the sessions due at or before a time, soonest first, and no more than `limit` of them. Asked with `Infinity` and a limit of one, it says which session is due next.

### The framework expires sessions

A session expires when it has gone unused for `sessions.ttlSeconds`. The framework does this itself. When a session's time comes it deletes what is stored, disconnects the session's live pages, and has the `Sessions` source announce `ended` with the reason `expired`. A [flow](/guides/flows/#sessions-as-a-source) can hear that, so a machine that tracks who is signed in learns of an expiry as it learns of a sign-out. A session past its time is refused by a request, an effect, a timer and a flow alike, whichever comes first.

The store's part is to keep its sessions in the order they fall due and to say which are due. The server keeps one timer, set for the next session, and nothing for each session.

- **Keeping the order is cheap.** Every session is given the same life, so a session that is extended is due after all the others. The in-memory store moves it to the end of a list. The Redis store updates one entry in a sorted set, in the same round trip as the write. Neither sorts anything.
- **A session that is due is still held.** The framework reads it once more to say whose it was, then deletes it. A store may drop a session on its own a day after it was due, in case nothing came to delete it.
- A session that fell due while the server was stopped is expired when the server starts, and announced like any other.
- An open page does not keep a session alive. Only a request that uses the session does.
- With the in-memory store, sessions are lost when the process stops, and nothing is announced for them.

## In-memory (default)

`InMemoryStore` keeps snapshots in a `Map`. Zero-config and ideal for development, but **state is lost on restart** — not for production.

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

Most apps want Redis in production and nothing to install locally, which is a conditional you can write yourself:

```ts
// Works, but degrades in silence
const store = url ? new RedisStore(url) : new InMemoryStore()
```

The problem isn't the fallback — it's right for development, and right for CI, where a build machine has no business holding production credentials. The problem is that in production it means the app runs, looks healthy, and quietly loses every session on restart. Written this way, the framework cannot tell that outcome from a deliberate choice, so it cannot warn you.

`sessionStore` moves the conditional inside, which is enough to change that:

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

A URL means Redis, wherever it comes from — so pointing CI at a test Redis is nothing special, just the variable being set. An absent, empty, or whitespace-only value means in-memory, which is silent in development and, in production, reported by name:

```
stator: REDIS_URL is empty, so session state is in memory and will not survive a restart
```

Passing the key is what says you want durability from the environment. Calling `sessionStore()` with nothing — or omitting `persistence.session` entirely — chooses in-memory deliberately, and is never reported. `sharedStore` does the same for [persisted shared machines](/guides/shared-machines/). Neither ever refuses to start: persistent storage is assumed to be what you want, never required.

## Knowing what you got

Every startup states the posture, at any log level, so a deploy log never leaves it to inference:

```
stator v4.0.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions CachedStore
stator v4.0.0 · http://localhost:3000/ · 4 machines · 4 routes · sessions in-memory
```

In production, anything actually at risk also logs a warning — session machines on ephemeral storage, or `persist: true` shared machines with no durable shared store. An app with no session machines has no session state to lose and is left alone. `stator build` says its part too: if your config declares no session store at all, the build notes it, because whether a store is *declared* is knowable from the code while which store it *resolves to* depends on the production environment a build machine doesn't have.

## What persists

Only `lifecycle: 'session'` machines are stored through the session `Store`. Shared machines live in process memory and re-seed on boot unless they opt in with `persist: true`, which saves them through the `SharedStore` — see [Sessions and state](/concepts/sessions-and-state/).

## What survives a deploy

Machine state is **working state with a TTL, not persistence**. Stator keeps a session's machines across requests, live connections, and deploys that leave their code untouched, and lets them go when the session expires, when a server with no configured store restarts, or when the machine's code has changed.

That last rule is the one to design around: **sessions never outlive the code that made them.** Every persisted snapshot carries a hash of the machine's code — the machine file and every module it reaches, tree-shaken — and a snapshot whose hash no longer matches the running machine is discarded at the next hydration. The machine starts fresh, exactly as it would for a new session, and a line is logged. A guard you rewrote can never run against state it would not have allowed, and a state you renamed can never strand a session. The rule is the same in `stator dev` (a save resets the affected machines on their next request) and in production (a deploy resets the machines whose code changed — `stator build` prints which), and it holds for every `Store`.

So anything whose loss would be an incident is a **durable fact**, and durable facts belong outside the machine: in the session's claims, or in your own database. A fresh start then rebuilds the working copy from them — for a new session, after TTL expiry, and after a reset alike.

The first durable fact every app meets is **sign-in**. A session's claims survive a reset (they are what middleware gates on), but a machine that keeps "signed in" as state comes back at `initial` and renders the sign-in form to a session that already passed it. `seed` closes that gap: given the session's claims, it says where a fresh start begins — synchronously, before the first render, with no event and nothing on the wire. It is never consulted when a snapshot hydrates; the snapshot is the state.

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
    const me = session.claims<Me>()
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

`seed` runs under the same rules as a guard: synchronous and quick (a local lookup is fine; a network call is not). A seeded state is entered for real — its entry effect fires and its `after` timers arm, exactly as for any fresh start.

When the database is async, `seed` cannot read the row, so the claims have to carry what the first render needs, such as the name and role. `seed` then returns them as they stand:

```ts
seed: (session) => {
  const me = session.claims<StaffClaims>()
  return me ? { state: 'signedIn', context: { ...me } } : undefined
},
```

That makes the claims the durable fact for the life of the session, and a copy of the row. Claims are kept on the server under the session id and are never in the cookie, so a visitor cannot edit them. What can go stale is the copy: a role changed in the database does not reach a session that is already signed in. Treat a role change as the end of that person's sessions, so they sign in again and get fresh claims. Correcting the role inside a running session is the riskier fix, because the session can hold other state that was built for the old role and all of it would have to be found and cleared. The [authentication recipe](/recipes/authentication/#with-an-async-database-the-route-verifies) has the sign-in route that sets these claims.

Facts that need I/O belong in an **entry effect**, which runs after the commit and reloads them by identity. It knows *whose* data to load from `meta.session`, which carries the session's claims, the same claims middleware reads with [`stator(c).claims()`](/guides/middleware/):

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
        const me = meta.session?.claims<Me>()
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
            await saveCart(meta.session!.claims<Me>()!.userId, ctx.items)
            return null
          },
        },
      },
    },
  },
})
```

With that shape a reset is a cache miss: deploys, restarts, TTL expiry, a flushed Redis, and a second replica all become the same non-event. Effects run after the commit, never inline, so the first render of a fresh machine shows its `loading` state and the `LOADED` completion lands moments later — over SSE on a [live route](/guides/realtime-sse/), or on the next request otherwise. That is the ordinary entry-effect rhythm, and it needs nothing from the client; it is also why sign-in uses `seed` instead — a gate should not flash. `meta.session` and `seed` are for session machines only; shared machines and client islands have no session.

`persist: true` shared machines follow the same rule: they survive restarts while the machine's code is unchanged. A shared tally or counter that must outlive a code change is a durable fact too.

What resets a machine, precisely: any change to code that can execute as part of it — states, defaults, guards, actions, effects, selectors, and the used exports of anything it imports — plus a change to the framework's engine or actor host (the part of Stator that builds actors, hydrates snapshots and runs effects and timers; a release that touches only the compiler, CLI, renderer or editor tooling leaves sessions alone), and a version change in any package the machine's code reaches (a chart re-exported from a package resets when that package is bumped; package code itself is never bundled, so its version stands in for its contents). A machine that imports another machine is reset when that machine changes too — an import may carry values (a default mirrored into context), not only identity. What does not reset: comments and formatting, exports nothing in the machine uses, and anything that is not code — environment variables, database contents, config.
