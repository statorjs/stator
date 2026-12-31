---
title: Collections of workflows
description: "One machine, many records, each with its own async workflow: the context-map pattern, and why completions belong in machine-level on:."
sidebar:
  order: 6
---

Admin tools, dashboards and queues share a shape: one machine owns a set of records, and it has two independent state axes. The machine-wide axis says whether its snapshot of the datastore is fresh. The per-record axis says this row's save is in flight and that one hit a conflict. Stator's flat states can put exactly one of those in the chart. This recipe is the pattern for the other.

## The shape

Put the machine-wide axis in `states:`. Put the per-record axis in a context map keyed by record id, moved only by declared events:

```ts
// machines/alerts.ts
import { defineMachine } from '@statorjs/stator/machine'

type SavePhase = { phase: 'committing' } | { phase: 'conflict'; message: string }

export default defineMachine({
  name: 'AlertsMachine',
  lifecycle: 'shared',
  // Staff only. Everyone this lets in can send SAVE and RELOAD.
  access: (claims: { role: string } | undefined) => claims?.role === 'staff',
  events: AlertEvents, // an events({ … }) map; completions are serverOnly<T>()
  context: { entries: [] as AlertEntry[], saves: {} as Record<string, SavePhase> },
  initial: 'loading',
  states: {
    loading: {
      entry: () => load(),
      on: { LOADED: { to: 'ready', do: applyEntries } },
    },
    ready: {
      on: {
        SAVE: {
          when: (ctx, ev) => !ctx.saves[ev.id], // one workflow per record
          do: (ctx, ev) => {
            ctx.saves[ev.id] = { phase: 'committing' }
          },
          effect: (ctx, ev, meta) => commitSave(ctx, ev, meta.effectId),
        },
        RELOAD: { to: 'loading' },
      },
    },
  },
  // Completions land HERE — see below.
  on: {
    COMMIT_OK: (ctx, ev) => {
      delete ctx.saves[ev.id]
      applySaved(ctx, ev)
    },
    COMMIT_CONFLICT: (ctx, ev) => {
      ctx.saves[ev.id] = { phase: 'conflict', message: ev.message }
    },
  },
  selectors: {
    entries: (ctx) => ctx.entries,
    saveOf: (ctx) => (id: string) => ctx.saves[id] ?? null,
  },
})
```

This machine is shared, so its `access` rule is the guard on the whole of it: a session it lets in reads every record and can send every event not marked `serverOnly`. The completions are marked, since only the save effect raises them. Where only some of the people who can see the table may save, `SAVE` takes a guard that reads `sender()`.

## Why completions go in machine-level on:

A completion event is an ordinary event, and the engine drops an event that no state handles. For a machine with one workflow that is correct: if the machine moved on, the completion is stale. For a machine with many records it is a trap, because the machine-wide axis moves for reasons unrelated to any one record.

```
ready    SAVE(A)              saves[A] committing, effect A in flight
ready    SAVE(B)              saves[B] committing, effect B in flight
ready    COMMIT_CONFLICT(B)   B's base was stale → RELOAD → 'loading'
loading  COMMIT_FAILED(A)     dropped?! A's effect fired on schedule
```

If `COMMIT_FAILED` is declared only under `ready`, record A is stranded in "committing" forever: transition effects run at most once and nothing replays the event. Declaring completions in the machine-level `on:` map makes them deliverable in any state that does not override them, so the freshness axis can move freely and no record's workflow is lost.

## Guards read the map

Per-record rules are ordinary guards over the map. `when: (ctx, ev) => !ctx.saves[ev.id]` above means one in-flight save per record. The same map backs display: a keyed list row reads its record's phase and renders the badge, spinner or conflict banner:

```astro
{each(read(alerts, (a) => a.entries), (entry) => (
  <AlertRow entry={entry} save={read(alerts, (a) => a.saveOf(entry.key))} />
), { key: (entry) => entry.id })}
```

## The honest limit

The chart shows the freshness axis. The per-record workflow, the more interesting one, lives in a map and can be read only through the actions that move it. That costs you some of the ability to audit the machine by reading the chart. Keep the map's phases a closed union, move it only in declared events, and put every completion in machine-level `on:`.

## When each record gets its own machine

A shared machine with a `key` has an instance per key, and each instance has its own chart, effects and timers. When a record's workflow is worth reading as a chart and the record has a page of its own (an order being fulfilled, a document under review), give it one:

```ts
// machines/order.ts
import { defineMachine } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { findOrder } from '../lib/orders.ts'

export default defineMachine({
  name: 'Order',
  lifecycle: 'shared',
  key: v.string(),
  access: (claims: { role: string } | undefined) => claims?.role === 'staff',
  // Undefined for an id that names no order: a page that is not found.
  load: async (key) => {
    const order = await findOrder(key)
    return order ? { state: order.status, context: { order } } : undefined
  },
  // …
})
```

```astro
---
const [order] = Stator.machines((request) => [Order.at(request.params.id)])
---
```

A change to one order patches the pages that show that order and no others, and a completion cannot be stranded by another record, because no other record shares the chart. `load` is the guard on which keys exist, so it answers only for a record the server holds. [Shared machines](/guides/shared-machines/) covers keys in full.

The map is still the pattern for a table. A page names its machines from the request alone, before anything is read, so a list page cannot name an instance for each row it is about to show. Many rows on one page, each with a small phase, is one machine and a map.

The worked example is the [`stockroom` example](https://github.com/statorjs/stator/tree/main/examples/stockroom), a live inventory table built on this pattern: freshness axis in the chart, per-row saves in a context map, completions in machine-level `on:`, and optimistic-concurrency conflicts shown per row.
