---
title: Why Stator
description: "The problems Stator solves, the tradeoffs it makes, and when (not) to reach for it."
sidebar:
  order: 3
---

Stator exists because the dominant way we build interactive apps — canonical state in the browser, mirrored to the server — creates a class of problems that never fully go away. Stator makes the server's state canonical and gives the client a precise, declared window into it.

## The problem

Client-canonical architectures share three recurring costs:

- **State drift.** The same fact lives in two places (client store and server database), and keeping them honest is a permanent tax — optimistic updates, refetching, cache invalidation, reconciliation bugs.
- **Hydration cost.** The server renders HTML, then the client re-renders the same tree to "attach" behavior, shipping and executing a component runtime to do it.
- **Invisible boundaries.** Which code runs where is encoded in conventions (`"use client"`, file location, framework magic) that are easy to get subtly wrong and hard to see when reading a file.

## How Stator answers it

- **One canonical state.** A machine is the single source of truth for the state your app decides. There is no second copy to reconcile, and the client holds no authoritative state unless you deliberately put it in an island. Records the app is told about live in a [keyed collection](/guides/collections/), and durable facts live in your own database. See [Where data lives](/recipes/where-data-lives/).
- **Explicit reads.** A node says exactly what state it shows with `read(machine, selector)`. Nothing is auto-tracked, so what updates — and why — is legible from the template.
- **A boundary you can see.** Where a machine runs is decided by where you import it: in a `.stator` file's frontmatter (server) or its `<script>` (client). The compiler checks that a machine using a server-only capability never ends up on the client.

## Tradeoffs you accept

Stator is opinionated, and the opinions cost something:

- **A server round-trip for server-state events.** Changing canonical state is a request. For server-authoritative apps this is correct; for state that should be instant and local, you use a client island instead.
- **Explicit `read()` over auto-tracking.** You declare dependencies rather than having them inferred. More to type, far less to debug.
- **No client-side JSX re-render.** The browser does not re-run your template. DOM creation in the browser happens through native APIs inside a client component, never a render loop.

## The latency question

The round-trip tradeoff deserves a straight answer, because it's the first question anyone with a SPA background asks.

An event POST carries a small JSON body and returns a patch list, not a page — on an ordinary connection the update lands in tens of milliseconds, comparable to what a SPA spends reconciling and re-rendering after its own state change. For forms, lists, dashboards, and flows — the apps Stator is for — that is beneath notice. The framework owns the seams you'd otherwise hand-roll: the dispatching element carries [`data-stator-pending`](/reference/client/#runtime-signals) while its POST is in flight (a CSS hook, no loading flag to manage), failed POSTs retry under an idempotency key so a flaky link can't double-commit, and a 10-second deadline turns a dead connection into an explicit error instead of a hang.

What Stator deliberately does **not** do is optimistic updates. An optimistic layer is a second copy of the truth — a client-side guess at what the machine will decide — and reconciling guesses against outcomes is precisely the class of bug this architecture exists to remove. Guards decide on the server; a button that pretends a guarded event committed is lying to the user. When an interaction genuinely can't wait for the network, that's the signal it isn't server state — put it in a [client island](/guides/client-components/), where it updates synchronously because it truly lives in the browser.

Client-side *prediction* (a preview the server's answer always overwrites, never a commit) is a design direction we've explored and parked — it stays out until it can ship without reintroducing a second source of truth.

## When to use Stator

Stator is a strong fit when:

- State is **server-authoritative** — carts, dashboards, admin tools, multi-step flows, server-rendered content sites with an admin or live parts, anything backed by a database or shared across a session.
- You want **fine-grained updates** without owning a client state-management stack.
- You value a **readable, statically analyzable** boundary between server and client.

## When not to (yet)

:::caution[Not a fit today]
Reach for something else if you need heavy **offline / local-first** behavior, are building a **canvas-heavy app** where nearly everything is client state, must run **multi-replica from day one**, or depend on **deep statechart features** (nested/parallel states, history, invoked actors). These are deferred or out of scope.
:::

This is the full list of limits. Other pages give a short version and link here.

- **Single replica.** SSE fan-out, shared machines and keyed collections live in one process. Horizontal scaling over a Redis backplane is designed and not shipped.
- **No offline or local-first mode.** Every change to server state needs the server. A dropped connection is handled (a failed POST retries under an idempotency key, and a live page resyncs when it reconnects), but the app does not work offline.
- **Not for canvas-heavy client-state apps.** A design tool or a whiteboard keeps nearly all of its state in the browser. Client islands are for the parts of a page that belong there, not for a whole application.
- **Not a static site generator.** Every page needs a running server. A server-rendered content site is a fit, and a site that must deploy as static files is not.
- **Flat machines.** No nested, parallel or history states and no `invoke`.
- **No optimistic updates.** A server-state event is a round trip, for the reasons in [The latency question](#the-latency-question).
- **Effects are at-most-once.** If the process dies mid-effect, a transition effect is lost and the machine stays in its pending state. Durable, retried effects are deferred. See [Effects](/guides/effects/).
- **Frontmatter, guards and selectors are synchronous.** A page cannot `await` a query in its frontmatter. Read through a synchronous storage API such as `node:sqlite`, stream an async region with `defer()`, or load through a machine's entry effect. See [Where data lives](/recipes/where-data-lives/).
- **Machine state is working state.** A session's machines reset when the session expires and when the machine's code changes, in development and on deploy alike. Anything whose loss would be an incident belongs in the session's claims or in your own database. See [What survives a deploy](/guides/persistence/#what-survives-a-deploy).

## What ships and what's deferred

Stator ships today:

- The custom isomorphic engine (with [async effects](/guides/effects/)), typed machine-mediated dispatch, the `.stator` compiler, server rendering with slot patches, [live lists](/guides/keyed-lists/), client islands with a [production build](/guides/production/), [event payload schemas](/guides/dispatching-events/), [keyed collections](/guides/collections/), file-based routing, API routes, [flows](/guides/flows/) between machines, per-session persistence (in-memory or Redis), [shared machines](/guides/shared-machines/) with an instance per key and opt-in persistence, server-originated dispatch for webhooks and cron, and **opt-in SSE with cross-session fan-out on a single replica**.
- Its own toolchain: the [`stator` CLI](/reference/cli/) with a first-class [`stator.config.ts`](/reference/config/), a [native dev server](/reference/dev-and-build/) that runs your app the way production does, and a dev inspector showing the wire and every machine's live state.
- The security substrate: a [`middleware.ts` seam](/guides/middleware/) with framework defaults, a signed session cookie, session identity primitives (claims, rotation, [sealed cookies](/recipes/sealed-state/)), sessions the framework expires and a flow can end, `access` rules on shared machines, [`serverOnly` events](/recipes/server-only-events/), and a [`boot.ts` hook](/recipes/startup-and-background-work/) for long-lived server sources.

Deferred, each with a designed path:

- **The durable inbox** — delivering an event to another session's machines, and reaching sessions with no open connection.
- **Horizontal scaling** — a Redis pub/sub backplane over the existing fan-out choke point.
- **Statechart richness** — nested/parallel/history/invoke; machines are flat today, with extension points where depth would land.

## Where to go next

- [The mental model](/introduction/mental-model/) — the whole model in one read.
- [Quick start](/introduction/quick-start/) — see it run.
