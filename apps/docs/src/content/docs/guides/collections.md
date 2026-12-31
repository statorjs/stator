---
title: Keyed collections
description: "A named set of records that server code writes and pages and machines read: the home for state the app is told about and does not decide."
sidebar:
  order: 11.5
---

A machine is the home for state your app **decides**: a cart, a form draft, a workflow's phase. Some state is not decided at all. A forecast arrives from a weather service. A robot's position arrives from a fleet's database. The app cannot refuse either one. It can only learn of it.

A **keyed collection** is the home for that second kind. It is a named set of records, held in memory, that server code writes and that pages and machines read.

```ts
// collections/forecasts.ts
import { collection } from '@statorjs/stator/collection'

export type Forecast = { name: string; temp: number; wind: number }

export const forecasts = collection<Forecast>({ name: 'forecasts' })
```

## A record or a workflow

One question sorts a piece of state: **can this app refuse the change?**

- **No.** The change happened somewhere else and the app is being told. It is a record, and it belongs in a collection.
- **Yes.** The change is a request the app may guard, sequence or reject. It is a workflow, and it belongs in a machine.

A robot's battery level is a record. Whether an operator has acknowledged that robot's alert is a workflow. Both can be about the same robot, and they live in different places.

## Writing

A collection is written by server code, never by the browser.

```ts
forecasts.set('london', { name: 'London', temp: 11, wind: 18 })
forecasts.delete('oslo')
```

Three places write:

- **`boot.ts`**, for a source that runs with the server: a poll, a feed from another system. See [Startup work](/recipes/startup-and-background-work/).
- **An effect**, for a record a machine went and fetched. See [Fetching into a collection](#fetching-into-a-collection) below.
- **A route**, for a record that arrives in a request, such as a webhook.

Writes are announced in batches. Every write in the same tick is gathered into one announcement, so a loop that sets a hundred records tells the page once. Setting a key to the value it already holds announces nothing.

A collection lives in the server's memory. It is empty when the process starts and it is not shared between processes, so whatever fills it must be able to fill it again.

### Loaded, empty and stale

An empty collection and one that has not loaded yet look the same by their keys. Two flags tell them apart:

- **`ready`** is `false` until the first write. A source that turns out to have nothing calls `forecasts.markReady()`.
- **`stale`** is `false` until the writer calls `forecasts.markStale()`, which says the records may be out of date, as after a lost connection. `markStale(false)` clears it. The records stay as they were.

## Reading on a page

A page reads a collection with the same `read` and `each` it uses for a machine.

### One record

`collection.entry(key)` is a handle on one key. `read` takes it like a machine:

```
---
import { forecasts } from '../collections/forecasts.ts'
const london = forecasts.entry('london')
---
<p>{read(london, (f) => f?.temp ?? '–')}°</p>
```

The selector gets the record, or `undefined` when the key is not there. The read runs again when **that key** changes and for no other change to the collection.

### Every record

```
<ul>
  {each(forecasts, (place) => (
    <li>
      {read(place, (f) => f.name)}: {read(place, (f) => f.temp)}°
    </li>
  ))}
</ul>
```

Each row is that record's entry. The list is keyed by the record's key with nothing to pass, so a new record inserts one row and a removed one takes its row away. A change to one record patches the reads on its own row and touches nothing else.

A row is a handle, not the record. `place.key` is the key. Every other field is read through `read(place, …)`, which is what tells Stator the read depends on that record.

### Sorted, filtered, or just the status

`read(collection, selector)` reads the collection as a whole. The selector gets `ready`, `stale` and `members`, each member a `key` and a `value`:

```
{when(read(forecasts, (c) => !c.ready), () => <p>Loading…</p>)}

{each(
  read(forecasts, (c) => c.members.filter((m) => m.value.wind > 30).sort(byName)),
  (place) => <li>{read(place, (f) => f.name)}</li>,
)}
```

There is no sort or filter API. A sorted or filtered list is a selector that returns members in the order you want. The rows are still entries, so a change to one record still patches its own row. The selector runs again on any change to the collection, only to settle which rows there are and in what order.

A selector that returns your own objects in place of members is an ordinary list and takes a [`key`](/guides/keyed-lists/).

### A record and a machine together

A visitor's units are a session machine's business. The forecast is a record. `read` takes both:

```
{read([forecasts.entry(placeId), settings], (f, s) => windLabel(f, s.units))}
```

The selector gets one argument per source and runs again when any of them changes. Machines, entries and whole collections can be mixed, so a list filtered by a visitor's choice is the same form:

```
{each(
  read([forecasts, settings], (c, s) => c.members.filter((m) => m.value.wind >= s.minWind)),
  (place) => <li>{read(place, (f) => f.name)}</li>,
)}
```

This is where to join a record with session state. A machine whose only job is to combine its peers for display is not needed for it.

A selector sees only the sources its `read` was given. One that reaches another machine or a collection some other way, by naming it or through a helper that does, still renders, and then misses every later change to it:

```
---
const low = (qty: number) => qty <= settings.min
---
{read(stock, (s) => low(s.qty))}
```

`stator check` warns on this read and names `settings` and the helper that reached it. Give the read both, `read([stock, settings], (s, t) => s.qty <= t.min)`, and it runs again when either changes.

## Machines and collections

A machine that must **react** to records is sent an event by a flow that hears the collection. A machine that must **consult** them names the collection in `peers`.

### Reacting: a flow

A collection announces one fact, `changed`. A [flow](/guides/flows/#a-collection-as-a-source) hears it and says which machine to tell:

```ts title="flows/alerts.ts"
import { defineFlow, to } from '@statorjs/stator/server'
import { robots } from '../collections/robots.ts'
import Alerts from '../machines/alerts.ts'

export const tellAlerts = defineFlow({
  from: robots,
  event: 'changed',
  send: (change) =>
    to(Alerts, { type: 'ROBOTS_CHANGED', changed: [...change.changed], removed: [...change.removed] }),
})
```

The machine reads the records themselves through `peers`:

```ts title="machines/alerts.ts"
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { robots } from '../collections/robots.ts'

export default defineMachine({
  name: 'Alerts',
  lifecycle: 'shared',
  access: () => true,
  peers: [robots],
  events: events({
    ROBOTS_CHANGED: serverOnly<{ changed: string[]; removed: string[] }>(),
  }),
  context: { raised: [] as string[] },
  initial: 'watching',
  states: {
    watching: {
      on: {
        ROBOTS_CHANGED: {
          do: (ctx, ev, { peers }) => {
            for (const id of ev.changed) {
              const faulty = peers.robots.get(id)?.fault === true
              const raised = ctx.raised.includes(id)
              if (faulty && !raised) ctx.raised.push(id)
              if (!faulty && raised) ctx.raised = ctx.raised.filter((r) => r !== id)
            }
          },
        },
      },
    },
  },
})
```

- The fact carries **keys**, `changed` and `removed`. The machine reads the records through `peers`.
- One fact is announced per batch of writes, not one per record.
- `when` decides whether to act, and what it returns is handed to `send` as its third argument: `when: (change) => change.changed.length > 0`. Returning nothing from `send` sends nothing. Both are synchronous.
- **Mark the event `serverOnly`.** The machine above is open to every browser, and the event is the server speaking. Without the mark a browser could send `ROBOTS_CHANGED` itself, and `stator check` refuses the flow until the event has it.
- A flow from a collection sends to a **shared machine**, with `to(Machine, event)` or `to(Machine.at(key), event)`. Nobody is behind a collection's change, so there is no session to deliver to, and an event sent to a session machine is not delivered.
- **A flow is told what is already there.** When the app starts and the collection is ready, the flow hears every key present, once, as `changed`. Machines built after the records arrived, as they all are when `stator dev` rebuilds after an edit, do not wait for the next change to learn of them.

### Consulting: `peers`

A collection in `peers` appears under its name with `get`, `keys`, `ready` and `stale`, in guards, actions and selectors. It has nothing that writes.

`peers` is keyed by name, so the name is given to `collection` as a type:

```ts
export const robots = collection<Robot, 'robots'>({ name: 'robots' })
```

A collection declared without the second argument works everywhere else and is a type error in `peers`, with the fix in the message.

A page that reads a machine whose selectors derive from a collection is re-run when the collection changes. For display, prefer reading the collection on the page directly: a read of one entry listens to one key, where a selector over the collection runs again on every change.

### A machine never writes during a transition

A collection refuses `set`, `delete`, `markReady` and `markStale` while a machine is handling an event. Guards, actions and selectors only read.

Think of a write as one of two things:

- **An output**, made by an effect after the event has been handled.
- **An input**, made outside any machine, by `boot.ts`, a route or a listener, which machines may then react to.

One loop is still yours to prevent. A machine whose effect writes a collection, and that a flow tells of that collection's changes, is sent its own write. Give the transition a guard that ends it, or write only when the value differs.

## Fetching into a collection

When a machine decides that a record is needed, its effect fetches it, writes it, and reports back with the key:

```ts
loading: {
  entry: async (ctx): Promise<Events> => {
    try {
      forecasts.set(ctx.placeId, await fetchForecast(ctx.placeId))
      return { type: 'LOADED', key: ctx.placeId }
    } catch {
      return { type: 'LOAD_FAILED', key: ctx.placeId }
    }
  },
  on: { LOADED: { to: 'ready' }, LOAD_FAILED: { to: 'failed' } },
},
```

The record goes to the collection, where every page that reads that key is patched. The machine keeps what it decides: that a load is in flight, that it failed, when to try again. The forecast itself never enters the machine's context, so it is not cloned on each transition or written to the session store.

## Listening from app code

`collection.subscribe(listener)` calls the listener once per batch with `{ changed, removed, status }` and returns a function that stops it. It is for server code that is neither a page nor a flow, such as [a second collection that follows the first on an interval](/recipes/a-collection-on-an-interval/).

## Naming

A name belongs to one collection. A second `collection()` with a name already taken is an error. Export the collection from one module and import it where it is used. Under `stator dev`, an edit that reaches the module answers the collection already there, so the records that `boot.ts` wrote survive the edit.
