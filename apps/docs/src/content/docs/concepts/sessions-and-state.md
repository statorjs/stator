---
title: Sessions and state
description: "Where state lives between requests, and the per-session lifecycle."
sidebar:
  order: 8
---

Machines are the canonical state — but a machine instance doesn't sit in memory waiting for the next request. This page explains where state actually lives between requests, and the short lifecycle each request runs.

## Stateless between requests

Stator does **not** keep a long-lived [actor](/concepts/state-machines/#definition-actor-instance) per session in process memory. That would scale with sessions × routes-visited and foreclose multi-replica deployments. Instead, canonical state lives as snapshots in the [store](/guides/persistence/), and each request spins up only the actors it needs, then throws them away.

This was an early, load-bearing decision: going stateless-between-requests turned out cheaper architecturally than persisting live actors, and every later feature (store adapters, SSE, the future inbox) composes cleanly on top of it.

## SessionRuntime lifecycle

Each request creates a `SessionRuntime` that runs a short, predictable cycle:

1. **Load** — `loadGraph` pulls *only* the machines this request reads from the store and **restores** transient actors from their snapshots (what other stacks might call hydrating — Stator reserves *hydration* for the client-side tree re-render it doesn't do). Machines the request doesn't touch are never loaded.
2. **Process** — the event runs through the relevant machine's transition; the runtime records which machines were **touched**.
3. **Flows** — the [flows](/guides/flows/) that hear what those machines emitted run. Each machine a flow sends to is loaded, then handed its event, and joins the touched set.
4. **Persist** — `persistTouched` writes the touched session machines back to the store with a refreshed TTL.
5. **Dispose** — every transient actor is stopped; after dispose the runtime is done.

Only touched machines are written, and only read machines are loaded — the request does the minimum I/O its work requires.

## The Store as the swap point

The runtime never talks to Redis or a `Map` directly; it talks to the `Store` interface. That indirection is the swap point: `InMemoryStore` for development, `RedisStore` (optionally behind `CachedStore`) for production, with no change to machines or templates. TTL is applied **per session** — a whole session expires together on inactivity, so a cart never loses individual line items mid-checkout. See [Persistence](/guides/persistence/).

## A session's life

A session is named by a signed cookie. The server takes back only a session id it issued, which is why an app needs a secret: `STATOR_SECRET` where it is deployed, or `secret` in `stator.config.ts`. A production app does not start without one, and `stator secret` prints a new one. The dev server makes its own.

A session's id is its credential, so it stays inside the framework and is never handed to app code. What app code holds is the session's **claims**, the small record of who this is that a sign-in route sets, and a `SessionRef` where a row needs to name a session. A session that gains claims is given a new id by the framework, so a cookie planted before a sign-in is worth nothing after it.

A session ends in one of three ways, and `Sessions` announces `ended` for each with its reason:

- **`cleared`** — the session cleared itself, as a sign-out does.
- **`expired`** — its time ran out. The framework deletes it and disconnects its live pages.
- **`ended`** — a flow ended it from outside, by returning `endSession(ref)` or `endSessions<Claims>({ field: value })` from its `send`.

A [flow](/guides/flows/) can hear `ended`, so a machine that tracks who is signed in learns of an expiry the same way it learns of a sign-out.

Ending another person's session is the most dangerous thing an app does, and nothing in the flow decides who may do it. A flow acts on a fact a machine announced, so **the guard on the transition that announces the fact is the whole of the check. Write that guard**, and build the fact from the identity the server holds, never from the event's payload.

## Shared machines

`lifecycle: 'shared'` machines are the exception to all of the above. They live in process memory for the server's lifetime, one instance for every session, and by default are **not** persisted: a seeded catalog re-seeds on boot. They're loaded once at startup rather than per request. A machine whose state must survive restarts (shared inventory, an order log) opts in with `persist: true` and a `SharedStore`.

A session machine is reached by its own session and nobody else. A shared machine says who reaches it with an `access` rule over the session's claims, and with none no browser reaches it. See [Shared machines](/guides/shared-machines/).

### A machine with a key

A shared machine that declares a `key` has an instance for each key, named `Machine.at(key)`: one organisation's customers, one place's forecast. An instance starts when something first reaches it and is kept while it is needed, which is while a live page that named it is open or one of its effects is running. After that it is let go (a minute later by default, or the machine's `idle`) and its timers stop with it. The next reach brings it back, from its snapshot with `persist: true` and from `load` otherwise.

`load` fills an instance before anything reads it, and it is also the guard on which keys exist. Answering `undefined` says the key names nothing, which is a page that is not found and an event that is refused. A machine with a key that anyone may reach must have a `load`, because without one a visitor could start an instance for any key they make up. See [An instance per key](/guides/shared-machines/#an-instance-per-key).

## The single-replica boundary

Within one replica, concurrent events to the same session are **serialized by a per-session async lock**, so transitions never interleave and corrupt state. This is correct and sufficient on a single replica.

:::caution[Single replica]
Scaling past one replica needs a Redis pub/sub backplane over the existing fan-out choke point, and reaching idle or non-connected sessions needs the durable inbox. Both are [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). The stateless-between-requests shape is specifically what makes that future swap localized rather than a rewrite.
:::
