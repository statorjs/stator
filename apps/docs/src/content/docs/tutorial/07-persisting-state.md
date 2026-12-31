---
title: 7. Persisting state
description: "Keep the cart across requests and restarts with a Store."
sidebar:
  order: 7
---

The cart already survives navigation — click around and it stays full. That's the store doing its job. This step explains how, and how to swap the in-memory store for Redis so the cart also survives a server restart.

## Sessions & state lifetime

A `lifecycle: 'session'` machine belongs to one visitor, identified by a session cookie Stator sets automatically. Between requests, the cart isn't a live object sitting in memory — it's a snapshot in the **store**, keyed by session. Each request restores the machines it needs, runs the event, and writes the touched ones back. (Shared-lifecycle machines like the catalog are the exception — they live in the process and aren't per-session.)

This is why the runtime stays cheap: there's no long-lived machine object per visitor, just snapshots that load and save around each request.

## The Store interface

A store is anything implementing the `Store` interface. Four methods hold the snapshots, and four more let the framework move a session to a new id and expire it when its time comes:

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

Snapshots are opaque JSON — the store never needs to understand your machine, just persist its serialized form. TTL is **per session**, not per machine, so a whole cart expires together rather than losing line items mid-checkout. The store holds a session until the framework deletes it, and the framework is what expires one: it disconnects the session's live pages and announces that it ended. The stores that ship with Stator provide all eight methods, so you only meet this interface when you write a store of your own. See [Persistence](/guides/persistence/).

## In-memory default

`InMemoryStore` (what we've used so far) keeps snapshots in a `Map`. It's perfect for development and zero-config, with one catch: **state lives only as long as the process.** Restart the dev server and every cart is gone. You'll see a warning to that effect on boot, which is your reminder that it's not for production.

## Swapping in Redis

Move to durable persistence by adding a `stator.config.ts` — no entry file to touch, and nothing in your machines or templates changes. Stator ships `RedisStore` and a `CachedStore` wrapper that fronts Redis with an in-memory cache to cut command counts:

```ts
// stator.config.ts
import { defineConfig } from '@statorjs/stator/config'
import { InMemoryStore, RedisStore, CachedStore, type Store } from '@statorjs/stator/server'

const store: Store = process.env.REDIS_URL
  ? new CachedStore(new RedisStore(process.env.REDIS_URL), { memoryTtlSeconds: 300, maxEntries: 10_000 })
  : new InMemoryStore()

export default defineConfig({
  persistence: { session: store },
  sessions: { ttlSeconds: 86_400 }, // 24h idle window, refreshed on each cart action
})
```

Nothing in your machines or templates changes — the store is a pure infrastructure swap. Set `REDIS_URL` and carts now survive restarts, and deploys that leave the cart machine's code untouched. A deploy that changes a machine's code resets that machine's sessions, so anything whose loss would be an incident belongs in your own database. See [What survives a deploy](/guides/persistence/#what-survives-a-deploy).

A deployed app needs one more thing besides a store: `STATOR_SECRET`, which signs the session cookie. The dev server makes its own, so nothing changes while you follow along, and an app does not start in production without one. See [Shipping to production](/guides/production/).

### What persists vs not

- **Session machines** (the cart) — persisted to the store. On Redis they survive restarts, until the session expires or the machine's code changes.
- **Shared machines** (the catalog) — live in process memory; re-seeded on boot by default. A machine whose shared state must survive restarts opts in with `persist: true` and a `SharedStore` — see [Shared machines](/guides/shared-machines/#surviving-restarts-persist-true). For a seeded catalog, re-seeding is exactly right.

:::caution
Persisted shared state assumes a single writer — cross-replica sharing is [deferred](/introduction/why-stator/#what-ships-and-whats-deferred).
:::

## What you built · next

A cart that persists across requests and — on Redis — across restarts, with no change to your application code. In [step 8](/tutorial/08-going-live-sse/) we make a page update live as state changes elsewhere.
