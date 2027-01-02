---
title: Sessions and state
description: "Where state lives between requests, and the per-session lifecycle."
sidebar:
  order: 8
---

Machines are the canonical state, but a machine instance does not sit in memory waiting for the next request. This page explains where state lives between requests, and the short lifecycle each request runs.

## Stateless between requests

Stator does not keep a long-lived [actor](/concepts/state-machines/#definition-actor-instance) per session in process memory. That would scale with sessions × routes-visited and rule out multi-replica deployments. Canonical state lives as snapshots in the [store](/guides/persistence/). Each request creates only the actors it needs, then throws them away.

## SessionRuntime lifecycle

Each request creates a `SessionRuntime` that runs a short, predictable cycle:

1. **Load.** `loadGraph` pulls only the machines this request reads from the store and restores transient actors from their snapshots. Machines the request does not touch are never loaded. Other stacks might call this step hydrating. Stator keeps the word *hydration* for the client-side tree re-render, which it does not do.
2. **Process.** The event runs through the relevant machine's transition, and the runtime records which machines were touched.
3. **Flows.** The [flows](/guides/flows/) that hear what those machines emitted run. Each machine a flow sends to is loaded, then handed its event, and joins the touched set.
4. **Persist.** `persistTouched` writes the touched session machines back to the store with a refreshed TTL.
5. **Dispose.** Every transient actor is stopped, and the runtime is done.

## The Store as the swap point

The runtime never talks to Redis or a `Map` directly. It talks to the `Store` interface, which is the swap point: an in-memory store for development and Redis for production, with no change to machines or templates. A whole session expires together on inactivity, so a cart never loses individual line items mid-checkout. See [Persistence](/guides/persistence/).

## A session's life

A session is named by a signed cookie, which is why a deployed app needs a secret. See [Production](/guides/production/).

A session's id is its credential, so it stays inside the framework and is never handed to app code. What app code holds is the session's **claims**, the small record of who this is that a sign-in route sets. A session that gains claims is given a new id, so a cookie planted before a sign-in is worth nothing after it. See [Middleware](/guides/middleware/).

A session ends when it clears itself, as a sign-out does, when its time runs out, or when a [flow](/guides/flows/) ends it from outside. Each ending is announced as a fact a flow can hear, so a machine that tracks who is signed in learns of an expiry the same way it learns of a sign-out. See [Persistence](/guides/persistence/) for expiry and [Ending another session](/reference/server/#ending-another-session).

**Ending another person's session is the most dangerous thing an app does, and nothing in the flow decides who may do it.** The guard on the transition that announces the fact is the whole of the check. Write that guard, and build the fact from the identity the server holds, never from the event's payload. The worked pattern is in [Authentication](/recipes/authentication/).

## Shared machines

`lifecycle: 'shared'` machines are the exception to all of the above. They live in process memory, one instance for every session, and are loaded once when the app starts instead of per request. By default they are not persisted, and a machine whose state must survive restarts opts in.

A session machine is reached by its own session and nobody else, and an `access` rule can narrow that to the sessions whose claims it lets in. **A shared machine says who reaches it with an `access` rule, and with none no browser reaches it.**

A shared machine can also have an instance for each key: one organization's customers, one place's forecast. An instance starts when something first reaches it, is kept while it is needed, and is let go after that. Its `load` fills it and decides which keys exist, so **a machine with a key that anyone may reach must have a `load`**, or a visitor could start an instance for any key they make up. See [Shared machines](/guides/shared-machines/).

## The single-replica boundary

Within one replica, concurrent events to the same session are serialized by a per-session async lock, so transitions never interleave.

:::caution[Single replica]
Scaling past one replica needs a Redis pub/sub backplane over the existing fan-out choke point, and reaching idle or non-connected sessions needs the durable inbox. Both are [deferred](/introduction/why-stator/#what-ships-and-whats-deferred). Because nothing is held between requests, that change stays local to the runtime and is not a rewrite.
:::
