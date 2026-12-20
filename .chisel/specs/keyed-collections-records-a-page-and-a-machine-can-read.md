---
title: 'Keyed collections: records a page and a machine can read'
status: shipped
created: 2026-12-19
updated: 2026-12-20
area: runtime
---

## What and Why

Stator has one home for state that changes: a machine. State the app only learns, such as a forecast or a row another system writes, either goes in a machine anyway or stays where no page can react to it. `examples/weather` shows the cost. Every place's forecast sits in the context of `ForecastCache`, so all of them are cloned on every event, and a change to one place re-evaluates the bindings of every session on every place. A second machine with no state exists only to join the forecast to a visitor's settings.

This spec adds a keyed collection: a named set of records that server code writes, that a page reads with `read` and `each`, and that a machine can subscribe to and read as a peer. It is the larger part of the 3.3 release in [`implementation-plan-keyed-collections-one-each-and-families`](./implementation-plan-keyed-collections-one-each-and-families.md), which holds the reasons and the decisions this spec does not repeat.

## Success Criteria

- A page reads an entry of a collection. A change to that entry re-evaluates the bindings on that entry and no others.
- A list over a collection, sorted or filtered by a selector, compares keys when the collection changes and re-evaluates only the rows whose entries changed.
- One binding reads a record and a session machine together and is re-evaluated when either changes.
- An app machine subscribes to a collection and reads it as a peer. Its chart decides what a change means.
- Sessions are reset once, by the PR that puts a collection in `subscribes` and `peers`. Every other PR leaves the engine hash as it was, and each is checked by measuring it.
- Every existing test passes unchanged, and the page wire format gains no operation.
- `examples/weather` holds its forecasts in a collection, and `PanelsMachine` is gone.

## Constraints

Read on `main` at f21e5fa6:

- **Bindings are indexed by machine name.** `RenderState.byMachine` maps a name to slot ids (`server/render-context.ts:147`), and `recompute` re-runs every binding under one name (`server/recompute.ts:86`).
- **Fan-out takes machine names.** `fanOut(touched)` walks every connection, intersects `touched` with that connection's `byMachine`, and recomputes per name (`server/sse.ts:327-380`).
- **`read` accepts a machine proxy and nothing else** (`template/read.ts`, through `defForProxy`). An item read is lowered by the compiler to `itemBind`, which is owned by its row (`template/each.ts:59-68`).
- **`each` takes an array or a read**, with an optional `key` (`template/each.ts:23`, `:78`).
- **A peer is resolved by name** through `runtime.proxyFor` (`server/reads-helpers.ts:28-38`). `server/reads-helpers.ts`, `server/session-runtime.ts`, `server/machine-store.ts` and `server/app-dispatch.ts` are all covered by the engine hash (`server/machine-hash.ts:132-156`), so any change to how a peer is resolved or a subscription is wired resets every session.
- **A subscription names a machine and one of its emits.** The store validates it (`server/machine-store.ts:198`), indexes it by source name (`:242`) and wires app-to-app delivery at boot (`:355`).
- **The engine's `computeCapabilities` reads only `name` from a peer** (`engine/define-machine.ts:165`), so a collection needs no change there.
- **`boot` is handed `dispatchToApp`, `config` and `presence`** (`server/boot.ts`), and its teardown runs before the shutdown drain.

## Approach

### Defining a collection

```ts
// collections/forecasts.ts — any module. There is no directory to discover.
// The entry point has no server code in it, so a machine, a page and boot can all import it.
import { collection } from '@statorjs/stator/collection'

export const forecasts = collection<PlaceData>({ name: 'forecasts' })
```

- `collection({ name })` returns the in-memory collection: a map with `set(key, value)`, `delete(key)`, `markReady()` and `markStale(boolean)`. `ready` and `stale` are the values those two write, read as plain properties. It starts not ready. The first `set`, or a call to `markReady()`, makes it ready.
- In dev, `collection({ name })` with a name already known returns the collection that exists. An edit that reaches a collection's module re-imports it (`server/dev-native.ts:153-163`), and `boot` is not run again, so without this `boot` would go on writing to a collection no page reads. A production start has no re-import and rejects a second collection with the same name.
- Keys are strings. Membership order is insertion order.
- A name is unique in an app. It is how a binding and a peer refer to a collection.
- There is no registration and no directory. A collection is an import.
- Only server code writes. A browser changes state through an event or a command.

### Announcing

- A write marks its key and schedules one flush in a microtask. Every write before the flush is one batch of changed and removed keys.
- A flush does three things in order: it delivers to subscribed machines in one dispatch context, it persists the app machines that committed, and it fans out once to pages with both the keys and the touched machines. A page whose bindings depend on the record and on a machine that reacted to it gets one set of patches.
- A read made during a flush sees the values that caused it.
- A flush that throws is logged with the collection's name and does not stop later flushes.

### Reading on a page

```
---
const tile = read([forecasts.entry(placeId), settings], (f, s) => windVM(f, s.units))
---
<ul>
  {each(read(forecasts, (c) => c.members.sort(byName)), (place) => (
    <li>{read(place, (p) => p.forecast?.temp)}</li>
  ))}
</ul>
```

- **`collection.entry(key)`** is a handle, an `Entry<T>`. It exposes `key` and nothing else. `read(entry, selector)` gives the selector a `T`. From `entry(key)` that is the value or `undefined`, since the key may not be there. A row of `each` is an `Entry` of the value alone. It is one type, so a row passes to a component as it is.
- **`each(collection, fn)`** renders a row per member in membership order. The row is an entry whose value is present.
- **`read(collection, selector)`** reads the whole collection. The selector sees `ready`, `stale` and `members`, each member a key and a value. A result that is a list of members gives rows that are those entries, and no `key` option is taken. Any other list is an ordinary keyed list and needs `key`.
- **`read([a, b], selector)`** takes machines, entries and collections together. The selector gets one argument per source.
- A collection is outside the machine store, so its records survive the store being rebuilt in dev. Today an edit that reaches any machine rebuilds the store and starts every app machine from its initial context (`server/dev-native.ts:440-449`), and `boot.ts` is not run again, so whatever `boot` dispatched at startup is gone until the process restarts. Two apps have met this as state missing from the page after an edit.
- A page does not wait for a collection. A missing entry is `undefined`, and its arrival is a patch.
- An entry read is not owned by a row. A component that was passed the entry reads it with `read`. Written directly in a `when` or `match` arm of a row, `read(row, …)` is still refused by the compiler, which cannot tell a collection's row from an array's and lowers both the same way. Until rows are handles everywhere (3.4), an arm reads its row from a component the row is passed to.

How it is built:

- A collection source has an id that no machine name can equal, and its bindings sit in `byMachine` under that id, beside the machine bindings. `RenderState.sources` maps the id back to the collection and key. One index and one `recompute` serve both. A binding that reads several sources comes with `read([a, b], …)`.
- The SSE layer listens to a collection from the first time a page binds it, and delivers a flush with `fanOutSources`: the collection as a whole first, then each changed or removed key.
- `fanOut` for machines is unchanged in this step. The two are joined, so that one change gives one set of patches, when a collection can be a machine's source.
- `itemBind` checks whether the current row is an entry. If it is, it registers a read of that entry. The compiler is not changed.
- A list over members registers one binding on the collection for membership and order. It emits the `insert`, `remove` and `move` operations the keyed list emits today.

### Machines

```ts
export default defineMachine({
  name: 'Alerts',
  lifecycle: 'app',
  peers: [robots],
  subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }],
  // …
  on: { ROBOTS_CHANGED: { when: (ctx, ev, { peers }) => ev.changed.some((k) => peers.robots.get(k)?.fault) } },
})
```

- `from` takes a collection. There is no `event` field for one.
- `dispatch` as a string delivers `{ type, changed, removed }`, each a list of keys. `dispatch` as a function maps the batch to an event, or to `null` to deliver nothing. It is pure.
- The event carries keys. The machine reads values through `peers`, where a collection appears under its name with `get`, `keys`, `ready` and `stale`.
- A subscriber is an app machine. A session machine that names a collection in `subscribes` is an error at construction, as app-to-session is. A session machine may name one in `peers`.
- Delivery is a `send`, counted against the cascade limit with the collection named in the trail.
- **A machine is told what is already there.** When a subscription is wired and the collection is ready, the machine is delivered every key present, once, as changed. Wiring happens at boot and, in dev, each time the store is rebuilt. Without this a machine built after the records arrived would wait for the next change to learn of any of them.
- This is the one part of the collections work that resets sessions, and it lands as one PR. The delivery fixes reset them too, in the same release. The changeset says so.

How it is built: the subscriber index and its validation in `server/machine-store.ts` take a collection as a source. `runtime.proxyFor` answers a collection's name with its read-only view, and `loadGraph` skips a peer that is a collection. `SubscribeEntry` and `PeersMap` widen in `engine/types.ts`. The fixes to app-to-app delivery are in the same file and ship in the same release.

### Subscribing from app code

`collection.subscribe(listener)` calls the listener once per flush with the changed and removed keys, and returns a function that stops it. It is what a wrapper is built on: a second in-memory collection that a listener on the first writes to on its own schedule. The guides show one for an interval. Stator ships none.

### PRs, in order

1. `collection()` at `@statorjs/stator/collection`, the in-memory collection, `subscribe`, the flush, and reuse by name in dev. No consumer.
2. Sources on a binding, the index beside `byMachine`, `collection.entry`, `each(collection)` and entry reads through `read` and `itemBind`.
3. `read(collection, selector)` with `ready`, `stale` and rows that are members.
4. `read` with several sources.
5. A collection in `subscribes` and in `peers`.
6. Guides: where a record lives, fetching into a collection from an effect, a wrapper for an interval.
7. `examples/weather`, after 3.3 is on npm.

Each PR carries its changeset. The release is tried through snapshot releases under the `next` tag.

## Out of scope

- List operations on a collection. A selector sorts, filters and maps.
- Persistence of the in-memory collection. It is refilled by whatever wrote it.
- A collection written from the browser.
- History, and every value between two flushes.
- A collection over a store that is not Stator's. An app writes its records into the in-memory collection.
- Subscribing to an app machine from app code.
- The row of a list held in one machine as a handle. That is 3.4.
- Families. That is 3.4.

## Alternatives Considered

The plan records the larger ones. Particular to this spec:

- **`collection({ source })` over an app's own store, with `start` and `stop`.** Cut. No app has asked for it, and it raised a question of its own about a source that is slow to list its keys. A wrapper does not need it.
- **The collection exported from `@statorjs/stator/server` or `/machine`.** Rejected: the first brings the server into a machine file's imports, and the second is where a machine that can run in a browser comes from.
- **Two handle types, one for a row and one for a key that may be missing.** Rejected: one type with a parameter says the same and passes between them.
- **Running `boot` again on every rebuild in dev.** Not taken here: it is a larger change to dev than a collection needs. It is parked in the plan, where it is noted as already wanted.
- **A `collections/` directory, discovered like `machines/`.** Rejected: a collection has no lifecycle Stator must own beyond start and stop, and an import is enough to find it.
- **Arranging the work to avoid a reset**, by wiring subscriptions from a module outside the engine hash. Rejected: a peer cannot be resolved without an edit the hash covers, so the reset happens anyway, and code placed to dodge the hash is code in the wrong place. Sessions do not outlive the code that made them.
- **A compiler change so that `read(row, …)` over a collection is not lowered.** Not needed. The compiler cannot see whether `each` was given a collection, and `itemBind` can.
- **Flushing on each write.** Rejected: a source that writes ten records in a loop would fan out ten times.
- **A separate fan-out for collections.** Rejected: a page that binds a record and a machine that reacted to it would get two sets of patches for one change.

## Open Questions

None.

## Implementation Notes

Not started. Written 2026-12-19 from the plan and from a read of the files in *Constraints*. Its five open questions were closed the same day. PR 1 merged as #342. PR 2 is on `feat/collection-on-pages`, with the engine hash the same as on `main`, measured. It keeps one index for machines and collection sources where this spec first described two, and it leaves the compiler's rule against a row read in an arm in place. PRs 2 and 3 merged as #343 and #344. PR 4 is on `feat/read-several-sources`, with the engine hash unchanged, measured. A binding carries the list of ids it is indexed under, and the selector of a read of several sources resolves every source itself, so it is the same run whichever source changed. `class:list` and `style:list` moved to one binding under all their sources, which fixed a missed patch on a spec that read two machines. PR 5 is split. Its first half, a collection in `subscribes`, is on `feat/collection-subscribes-peers` and changes the engine hash, measured. `defineMachine` keeps collection subscriptions apart from machine ones in `collectionSubscribes`, so everything that walks `subscribes` is untouched. One listener per collection lives in `server/collection-delivery.ts`, where the store registers its machines and the SSE layer its pages: machines are sent first, and a page gets the record's patches and the machines' in one message. A store built later replaces the handler of the one before it. A flush that changed only `ready` or `stale` is delivered too, with empty key lists. The second half, a collection in `peers`, waits on a typing question: `collection<V>({ name })` cannot infer the name as a literal while `V` is given, so `peers.robots` cannot be keyed by it as written. The question was settled with the author: the name is a second type argument, `collection<Robot, 'robots'>({ name: 'robots' })`, and a collection without it is a type error in `peers` whose text is the fix. The view is resolved in the peers map itself, by `engine/collection-peer.ts`, so `runtime.proxyFor` is unchanged and a bare actor in a unit test reads a collection peer with no resolver. A def keeps its collection peers in `collectionPeers`, apart from `peers`. The view does not stop an imported collection being written in a guard, so a collection refuses any write made while a dispatch is running, and an app effect, which starts inside the send that entered its state, is run as outside it.
