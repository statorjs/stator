---
title: 'Implementation plan: keyed collections, one each, and families'
status: draft
created: 2026-12-16
updated: 2026-12-19
area: planning
---

## What and Why

The plan for the minors after 3.2. It is written for a general Stator app and not for one service.

Stator has one home for state that changes: a machine. A machine is the right home for state the app decides, with states, guards and refusals. It is the wrong home for state the app only learns, such as a forecast, a row another system writes, or a device's report. Today that state goes in a machine anyway, or it stays in storage where no page can react to it. Any app meets the four gaps that follow:

- State that is not a workflow has nowhere to live that a page can read live.
- A machine cannot react to data it does not own, except through events pushed in from `boot`.
- A list updates as a list. A change to one row re-checks every row.
- One workflow per record has no form.

The direction in one sentence: **records and workflows are different things, and both are read the same way.** A record is state the app learns about: something else owns it and the app cannot refuse a change to it. A workflow is state the app decides: it has states and guards, and it is a machine. An entity is a key. It has one record, usually, and zero or more workflow machines. Both are read through the same keyed collection interface, so a page does not care which one a row is. A feature that only one app needs is a recipe or a library.

| Release | Theme | What ships |
| --- | --- | --- |
| 3.3 | a body schema, keyed collections, and three fixes | a body schema on command routes; the collection interface and an in-memory collection; `read` and `each` over a collection on pages; a `read` with several sources; a collection in a machine's `subscribes` and `peers`; subscribing to a collection from app code; the unkeyed-list resend fixed; a depth limit on app-to-app subscription cascades; a subscriber marked touched only when it commits |
| 3.4 | one `each`, and families | a key required on a live list held in one machine, and its rows as handles; the older list forms deprecated; families as keyed collections of workflow machines |
| 4.0 | removals | the older list forms and the item-read lowering removed |
| not scheduled | identity, access and actions | waits for a second app. See *Not scheduled* |

There are two releases, not four. An earlier version of this plan had the fixes in 3.2.x, the body schema in 3.3, collections in 3.4 and families in 3.5. A session reset does not need a release of its own at this stage, so the first three ship together as 3.3. *Alternatives Considered* and the record under *A live JSON library* keep the numbers they were written with.

Each piece of work needs a spec of its own before it starts. This file holds the order, the gates and the reasons. It continues [`implementation-plan-3-1-through-3-3`](./implementation-plan-3-1-through-3-3.md), whose constraints still apply.

Evidence, from four apps:

- `examples/stockroom` keeps rows and each row's save workflow in one machine, and a row component cannot read its own row live.
- `@indiepub/stator` runs three machines in production that each hold a `Record<key, workflow>` in context.
- `examples/weather` holds every place's fetched forecast in the context of `ForecastCache` (`machines/forecast-cache.ts`). The machine is rightly a machine: its `REFRESH` guard is the policy on when to fetch. The forecasts are records. They are cloned on every event, and a change to one place re-evaluates the bindings of every session on every place. A second machine, `PanelsMachine`, holds no state and exists to join the forecast to two session machines through `peers` (`machines/panels.ts:208`).
- A service in production projects an external document store into live views for an operations team.

The same service shows the cost of having no record. Its robots write their state to the external store themselves, and the service cannot refuse any of it. It still holds one machine per robot, because a machine is the only thing another machine can subscribe to. Its alerts are state it decides and writes back, and those sit well in machines. Around the robot machines it built by hand a window that gathers one robot's updates for five seconds after the first, and a pass outside any chart that decides which alert machines should exist.

This plan was revised four times. The first three aimed at live data routes: a JSON stream of patches from the same state a page reads, then identity, then actions for agents. *Alternatives Considered* records them. The fourth asked what a developer who is not the author would expect to find, and found that the general part was small and the rest was one service's shape. Live JSON streams became a library that is not Stator's, and the release order now follows pages.

## Success Criteria

- Every PR is non-breaking and every release ships from `main`.
- No release resets sessions more than once. 3.3 resets once: the fixes to app-to-app delivery, and a collection as a subscription source and as a peer, edit `server/machine-store.ts`, `server/session-runtime.ts` and `server/app-dispatch.ts`, which the engine hash covers, and they ship together. 3.4 resets once, for families.
- For a collection or a family, the work done for a change is proportional to what depends on the changed key, never to the size of a list. A list held in one machine is compared row by row, and that form of `each` is the only place it happens.
- Existing page list and binding tests pass unchanged through 3.4, and the page wire format does not change.
- Core gains four concepts: a keyed collection, a collection as a machine's source, the one `each`, and a family.
- Each new primitive is used by an example before its release, and by an app that is not an example before the next release builds on it.
- Stator ships no JSON stream format, client for one, envelope, aggregation layer, data store, identity provider integration or MCP server. See *Out of scope*.

## Constraints

From the tree, checked at 3.2.1:

- **`boot` runs after the port is open.** `runBoot` is awaited inside the listen callback (`server/create-app.ts:316`). While an async `boot` is pending, every route is served from empty app machines. There is no notion of ready.
- **A data route may return a `Response`** and already serves data that is not in a machine: `QueryRouteResult` is `Response | string | object` (`server/routing.ts:335`), and `revision` is documented with a storage fingerprint.
- **`revision` takes no arguments** and runs before machines load (`server/routing.ts:348`).
- **Reference data does not belong in a machine.** The docs say so (`recipes/where-data-lives.md`), and an action runs on `structuredClone(context)` (`engine/actor.ts:341`), so a machine holding a dataset copies it on every update.
- **A machine change does not say what changed.** Bindings are indexed by machine. A page list is one binding on one machine: on any change to it the selector re-runs, every key is compared, and every retained row re-evaluates its item bindings (`server/recompute.ts:157-216`). The patches are fine-grained; the work is proportional to the list.
- **An item read is owned by its row.** It is lowered by the compiler, it cannot sit inside a `when`, `match` or `defer` arm (`template/each.ts:59-68`), and it does not cross a component boundary.
- **The binding engine emits only DOM patches**, addressed by slot id (`wire/index.ts:34`).
- **The page connection is page-shaped.** `Connection` holds a route and render state (`server/sse.ts:27`), and fan-out also uses its session, client id, backlog and runtime (`server/sse.ts:342-403`).
- **The heartbeat is a data message on purpose.** `EventSource` cannot see SSE comments, so a comment cannot reveal a half-open connection to the client (`server/http.ts:740`).
- **A full queue drops the connection today** (`server/sse.ts:208`).
- **A command route dispatches to session machines only and cannot read state.** The docs call the first a rule of the framework (`guides/app-machines.md`) and the second structural (`guides/api-routes.md`). It also always establishes a session (`server/api-route.ts:51`).
- **A command route has no body schema** (`server/routing.ts:248`).
- **Identity is session claims** (`server/context.ts:40-44`).
- **Guards take the event** and may give a reason for refusing (`engine/types.ts:107`).
- **A machine is told of a change only by another machine.** `subscribes` names a machine and one of its declared emits (`engine/types.ts:331`), and the store validates and indexes it by machine name (`server/machine-store.ts:198`, `:242`). Delivery is a synchronous `send` to the subscriber, so its guards may refuse.
- **The entry point finishes the work, not the listener.** `sendToApp` opens a dispatch context, sends, persists each touched app machine and fans out once (`server/app-dispatch.ts:61-85`).
- **App-to-app delivery has no depth limit and always marks the subscriber touched** (`server/machine-store.ts:355-368`). The limit of 32 hops and the commit check are on the session path only (`server/session-runtime.ts:206-257`).
- **An emit fires in the same pass as its commit. An effect does not.** The host schedules an effect after the commit and the engine never awaits it (`engine/actor.ts:350`).
- **`after` timers are held in memory.** A restore path credits the time already served from a stored `enteredAt` (`server/timers.ts:91-125`). An app machine restored at boot uses it (`server/machine-store.ts:289-292`).
- **The engine hash covers `engine/*`, eight entry modules and the host modules they reach** (`server/machine-hash.ts:132-156`). The entries include `server/machine-store.ts`, `server/session-runtime.ts`, `server/app-dispatch.ts`, `server/effects.ts` and `server/timers.ts`. `server/reads-helpers.ts` is a host module. So an edit to subscription wiring or to how a peer is resolved resets every session. `server/recompute.ts`, `server/render-context.ts`, `server/sse.ts`, `server/api-route.ts` and `server/routing.ts` are outside it. Measured: the delivery fix moves the hash, and the list fix and the body schema do not.
- **Fan-out is per process.**
- **Engine edits reset every session**, and a few files are shared by almost everything. Both rules are in the earlier plan. The shared files this plan touches, in order:

| File | Order of edits |
| --- | --- |
| `server/routing.ts` | body schema (3.3) |
| `server/create-app.ts`, `server/dev-native.ts`, `server/boot.ts` | collections in the boot context (3.3) |
| `server/render-context.ts`, `server/recompute.ts`, `template/each.ts`, `template/read.ts` | the unkeyed list compared by content, a key index beside the machine index, and entry reads (3.3) → a required key, rows as handles and the deprecations (3.4) |
| `server/sse.ts` | fan-out takes announced keys as well as touched machines (3.3) |
| `server/app-dispatch.ts` | one call that announces the changed keys of a collection (3.3) |
| `server/machine-store.ts` | the cascade limit, the commit check and collections in the subscriber index (3.3) → delivery by key (3.4) |
| `engine/types.ts`, `engine/actor.ts` | a collection as a subscription source and a peer (3.3) → families (3.4) |

## Approach

### Records and workflows

The test for any piece of state: can this app refuse the change?

| Answer | Model | Why |
| --- | --- | --- |
| No. The app only learns of it. | a record in a keyed collection | a machine implies authority, and a machine its source of truth can contradict is a cache with ceremony |
| Yes. The app decides. | a workflow machine, keyed by the entity it concerns | it has states, guards and refusals, and those are what an action is advertised and enforced from |

- An entity is not a machine. It is a key that a record and any number of workflow machines share.
- Membership is a collection, not ownership. "The devices at a site" is a filtered collection whose members can change. A parent machine that owns child machines is the wrong model for it.
- State that an app derives over time, such as "offline after thirty seconds without a report", is a decision of the app. It may be a small workflow machine per key.
- When a workflow moves to another app, its machine here becomes a link. The record half of the view does not change.
- A collection of records is written by server code only. A client changes state through an event or a command and nothing else.
- State a machine decides stays in that machine. A machine that copies its state into a collection for others to watch has two copies that can drift. Others learn of it through its emits, or by reading it as a collection of one key.
- A dependency is on a key, never on a machine. Whoever reads or watches an entry does not know whether a record or a machine is behind it.

### Keyed collections

- **A keyed collection** has a membership key and one key per entry, and its membership is ordered. It announces which keys changed, one key or a set, and reports ready and stale. A read made inside an announcement sees the value that caused it.
- **Stator ships one collection.** It is a map in memory with `set`, `delete`, `ready` and `stale`. A single value is a collection of one key. An app whose records live elsewhere writes them into it from `boot`. Wrapping a store that is not Stator's is parked.
- **Three things implement it:** the in-memory collection. A family, whose entries are machine instances (3.4). And a single app machine, which is a collection of one key.
- **`each(collection, fn)`** depends on membership only.
- **An entry is a handle.** It exposes its key and nothing else, and every field is read through `read`, including one that never changes. A family's entry is a machine instance, which can only be read that way, so a record's entry is the same and a reader cannot tell them apart. There is no read that is not tracked until an app asks for one.
- **`read(entry, selector)`** depends on that entry only. It is an ordinary read of a key, so it may sit inside a `when` or `match` arm and it crosses a component boundary. A selector may return an object.
- **`read([a, b], selector)`** takes several sources. The binding is registered under each key and re-runs when any of them changes. It is how a value is joined from a record and a session machine, such as a forecast and a visitor's units, with the precision of the record's key kept. A machine with no state that joins its peers still works and is not taught.
- **An entry's key is fixed when its read is created.** A key that depends on other state is expressed by the `each` or `match` around the read, which already removes and re-registers the bindings in its scope.
- **A record a machine fetches is written by the effect.** The effect writes the collection and returns its completion event, which carries keys. The machine keeps the policy and what is in flight. An action cannot write a collection, because an action only changes its draft.
- **A collection is read whole with `read(collection, selector)`.** The selector sorts, filters and maps in plain code, and its result goes through the keyed form of `each`. So a collection is exact and a selector's result is walked. Stator adds no list operations. A selector worth reusing is an exported function. A list too large to walk is a second collection that the source keeps in the order it wants.
- **Rows read their entries.** The selector of a whole-collection read sees each member as its key and its value. When it returns members of the collection, filtered or in another order, each row is that member's entry: the walk decides membership and order only, and a row's fields are read exactly, by key. When it returns anything else, such as mapped objects, the list is an ordinary keyed list and its rows are compared in full. A sorted table is the common list, and without this the common list would be the slow one.
- **A filtered view is a selector.** "The devices at one site" is the collection of all devices read through a selector. Stator has no filtered collection, and the source does not need to supply one.
- **A collection reads like a machine and is not one.** A machine can be read as a collection. A collection is not defined as a machine with no events: a machine is one key and clones its context on every change.
- **A collection holds the latest value and no history.** A consumer that needs each value in between subscribes and keeps its own.
- **The index** maps a key to the bindings that depend on it. An announcement looks its key up and nothing walks. It is added beside the machine index. Existing machine bindings are not moved.
- Announcements in the same tick are batched. A machine's commit announces in the same pass, so one delivery that reaches several machines gives one batch.
- **A page does not wait for a collection.** It renders at once. An entry that is missing reaches the selector as `undefined` and the author renders a placeholder. Its arrival is an ordinary patch. The collection's own `ready` and `stale` are read through the same `read`, which is how a list tells empty from not yet loaded.
- **A collection is read by import. A machine is still read through the instance its route declares.** Whether an app machine may be read by its imported definition is decided in the families spec, where an instance is a definition and a key and an app machine is the case of one key.
- **Subscribing is public.** App code and libraries subscribe to a collection as a machine does. Subscribing to an app machine from app code is parked: one library wants it, and nothing in an app reads an app machine outside a route or another machine, so there is no place for it yet.

### One `each`

Today a live list is `each(read(m, (i) => i.rows), fn)`: an array that came out of a selector (`template/each.ts:78`). When the machine commits, nothing says which row changed, so the selector re-runs and every row is checked. An option gives the rows keys (`template/each.ts:23`), and without it any change re-renders the whole list.

`each` has two sources and one callback:

- `each(collection, fn)` is exact. Only an announced key is touched.
- `each(read(m, selector), fn, { key })` is a list held in one machine. It is compared row by row on each commit of that machine, and its selector may filter and sort as it likes, since the list is walked anyway.

In both the row is a handle, read through `read`. So `<StockRow row={row} />` reads its own row, and the rule that an item read is owned by its row goes. A plain array with no `read` is a list that never updates.

What changes for the second form is small: a key is required, and a row that uses `row.field` directly reads it through `read`. The compiler already recognises the item parameter, so a codemod is likely. How far it can go is for the 3.4 spec. The compiler no longer lowers `read(item, …)` once the older behaviour is gone.

The shape of the call says which list it is. No adapter with a name of its own is added.

The walk stays for the second form. Removing it needs the engine to know what an action wrote, which can land later with no change to a template. See *Parked*.

The path is additive: the collection form in 3.3, rows as handles and a `stator check` warning on a live list with no key or with a direct field in 3.4, removal of the older behaviour in 4.0.

### Machines that watch a collection

A page is one consumer of a collection. A machine is the other. Today a machine can subscribe only to another machine, so state the app merely learns has to be put in a machine before anything can react to it.

```ts
subscribes: [
  { from: every(robots, 5_000), dispatch: (keys) => ({ type: 'ROBOTS_CHANGED', keys }) },
]
```

- `from` takes a collection as well as a machine. A collection has two kinds of change, changed and removed, in place of a named emit.
- `dispatch` may be a pure function from the changed keys to the event. The event carries keys and not records. `peers` accepts a collection as it accepts a machine, so a machine has one list of what it reads. An action or a guard reads the entry there, so it decides on the current record and no document is copied into an event or a log.
- Delivery is a `send`, so the chart decides what a change means. One announcement is one dispatch context: one persist and one fan-out, whatever the number of keys.
- Subscribers are app machines. A session machine cannot subscribe, for the reason app-to-session is refused today.
- A collection is a source and never a controller, which is the rule `boot` already follows.

### Wrapping a collection

How often a consumer reacts is the consumer's choice. A rule that raises an alert is content with five seconds and a page someone is watching is not. So the interval does not belong to the source, and Stator does not ship one. A wrapper is a collection that reads another and announces on its own schedule. `every` above is app code.

One window in production use is per key: it opens at an entry's first change and delivers five seconds later. It always delivers, however often the entry changes, and it keeps a burst of writes to one entry together. A single flush on a global tick would split such a burst. Which window to use is the app's choice, which is why this is a recipe.

A wrapper needs one thing from Stator, and it is public: `subscribe`. It is a second in-memory collection that a listener on the first one writes to, on whatever schedule it keeps. It holds references to the same values, so nothing is copied. Its timer is the app's, cleared from the `boot` teardown.

Two machines that each wrap the same collection flush at different moments. To react to the same batch they share one exported wrapper.

### 3.3: three fixes

- **The unkeyed list.** An unkeyed `each` with no item bindings re-rendered whole when its items were not reference-equal (`server/recompute.ts:288`), and every action clones the context, so any event on the machine resent the list. Confirmed by a failing test and fixed by comparing content.
- **Two fixes to app-to-app delivery**, before collections feed the same path: the depth limit the session path has, and marking a subscriber touched only when it commits. Both are in `server/machine-store.ts`, which the engine hash covers, so they reset sessions.

### 3.3: a body schema on command routes

One small change, with a spec of its own: [`a-body-schema-on-command-routes`](./a-body-schema-on-command-routes.md).

- `defineApiRoute({ body })` takes a Standard Schema. A body that fails it is answered 422 with the refusal shape the event door uses.

Example: an example with a command route that reads a JSON body declares its schema.

### 3.3: keyed collections

- The keyed collection interface, the in-memory collection, and registration of a record source in config or `boot`.
- A page may `each` over a collection and `read` an entry of it, through the key index. An entry is a handle, and a page renders without waiting for the collection.
- `read` with several sources.
- A collection as a source in `subscribes` and as a peer, with the call that announces changed keys beside `sendToApp`.
- Subscribing to a collection is public.
- The guides gain the record and workflow test, next to `where-data-lives`.

Example: `examples/weather` holds its forecasts in a collection, written by the fetch effect, and keeps the refresh policy and the in-flight marks in its machine. Its tiles read a forecast and the visitor's settings together, and `PanelsMachine` becomes plain functions. A second example has a machine that subscribes to a collection written from `boot`.

### 3.4: one `each`, and families

Two lanes. Neither waits for the other.

**Lane 1: one `each`.**

- The row of a live list held in one machine is a handle, read through `read`, and it crosses a component boundary.
- A live list with no key, and a row field read directly, each get a `stator check` warning that names the replacement.
- **To consider: a record chosen by other state.** An entry's key is fixed when its read is created, so "the record this machine points at" has no direct form. `examples/weather` shows the cost: the app bar's "updated" time reads the whole `forecasts` collection and scans its members for the active place, and so re-runs on every change to any forecast. Any page with a selected record will meet this. The existing answer, a `match` or keyed `each` around the read, does not fit a single value in place. Candidates to weigh in the 3.4 spec: an entry whose key is a read (`forecasts.entry(read(weather, (w) => w.activeId))`), or a key function in a read of several sources. Either must say what the binding listens to as the key moves.

**Lane 2: families.**

[`per-record-child-machines-…`](./per-record-child-machines-composing-a-collection-of-workflows.md) is the workflow half of this plan: one machine definition, instances by key. An instance is an entry in a keyed collection, so `each` and `read` take a family as they take a record source. Its scope is per-record workflows. It is not a way to hold records.

The scope is smaller than that spec's sixth piece of evidence asked for. There each robot was a machine and each rule a machine per robot, which needed one family to address another, an event sent to a group, and settlement per group. A robot is a record. With robots in a collection, what is left is:

- An instance is created by the first event addressed to its key, and it stays. No guard decides whether it exists: a rule that does not hold is an instance at rest. A key removed from the source collection ends its instances.
- One source key may concern several instances. How a subscription addresses them is for the families spec.
- A family announces a key when its instance commits. Whatever summarizes a group subscribes to the family and reads it. Nothing waits for the instances to finish.
- A wait is a state with `after`, per instance.
- An instance may persist. The spec says whether a restored instance's `after` resumes with the time left.
- Inspection groups instances by family.
- Nothing walks every instance for an event. A few thousand instances at rest is the size to design for.

One batch of engine edits, so one session reset, stated in the changeset.

Example: `examples/stockroom` moves its per-row save workflow into a family and its row component reads its own instance.

### Not scheduled: identity, access and actions

Earlier revisions planned a per-request identity, an `allow` check on every route kind, and a read of the commands valid for a caller now, for JSON consumers and agents. One service asked for them. They stay a direction and take no release until a second app has built them by hand. What the earlier work settled, for whoever picks it up:

- Identity and session claims should be one concept.
- The check that admits a caller and the check that advertises a command are one check, and enforcement happens inside the transition.
- Actions come from the workflow half of an entity. A record has no guards, so it advertises nothing.
- Whether a command route may dispatch to an app machine, or read state to answer, reverses documented rules and needs a spec of its own.

### A live JSON library, outside Stator

A stream of JSON patches from live state is wanted by apps that are not on Stator as well as by one that is, so it is a library with a source interface of its own. In a Stator app it is called from a data route, which may already return a `Response`.

What Stator owes it:

- Subscribing to a collection is public, in 3.3. In a Stator app the library streams collections. Machine state reaches it when a machine writes what it wants streamed into a collection from an emit, until subscribing to an app machine has a design.
- Nothing more for shutdown. A `Response` from a data route is passed through untouched (`server/query-route.ts:203`), and the drain hangs up only the page connections Stator registered (`server/shutdown.ts:93`). A stream it does not know holds `server.close()` open until the deadline, five seconds by default, and is then destroyed with no final frame. The `boot` teardown runs before that, so the library closes its own streams there. This is a recipe, not a hook.
- Such a stream does not count toward presence, which is about pages.

The design below was worked out in the earlier revisions. It is kept as a record for that library. None of it is a commitment of Stator's, and the releases it names are those of the third revision.

A live route is written as a view, in plain TypeScript, with no compiler step:

```ts
export const GET = defineDataRoute({
  output: DeviceList,
  live: ({ params }) => ({
    type: 'device-list',
    site: read(sites.entry(params.site), (s) => s.name),
    open: read(Alerts, (m) => m.openCount),
    devices: each(devicesAt(params.site), (device) => ({
      device: read(device, (d) => ({ id: d.id, status: d.status })),
      alerts: each(alertsFor(device), (alert) => read(alert, (a) => ({ code: a.code, since: a.since }))),
    })),
  }),
})
```

- The view runs once per view instance. The markers it returns sit at properties, so one walk of the result gives every binding its path.
- **One `read` per dependency, not per field.** A source says which entry changed, never which field, so every field bound to an entry is re-evaluated together whatever the syntax. A page binds per field to keep DOM state; a JSON view has none to keep. Splitting an entry into two reads is worth it only when the parts depend on different keys.
- `each` over a keyed collection gives an array in membership order. A member added, removed or moved becomes an `add`, `remove` or `move` at its index, with no comparison of rows. These are the operations the page list already produces, and they are what the two renderers share. A plain array in a view is replaced whole.
- A `read` that returns an object is compared field by field and only the changed fields are sent. The cost is the size of the entry.
- A marker is not spread into its parent. A spread copies the marker's own properties, and the walk no longer finds it at a property. See *Open Questions*.
- The view decides every property outside the markers, so an app's envelope is ordinary properties beside them. A route may declare the media type of its snapshot.
- The view instance holds the current value and patches it in place. A snapshot for a new connection and a one-shot `GET` read that value; nothing re-runs.
- A data route with a plain `handler` stays one-shot. A route is live only in the view form, so there is no slower path to fall into.

**Records and machines in one view.** The evidence service has both kinds of route today: some share out records it cannot change, and some show state it owns behind machines. A live view takes either, and both together.

- A view reads an app machine by its imported definition, as `dispatchToApp` addresses one. The machine is a collection of one key, and the selector sees what a page's selector sees.
- Bindings are indexed by key, whatever is behind the key. One view may read records and machines side by side, as `site` and `open` do above.
- A record's change and the machine commits it causes in the same pass reach a view as one frame. If a wrapper delays the machine, the view shows the record first and the machine's answer when it arrives. That is the machine's chosen interval made visible, and the docs say so.
- A machine is one key. Every read on it is re-evaluated when it commits, and only changed fields are sent. An array in its context is a plain array and is replaced whole. Once families ship, each instance is an entry and an `each` over them is exact.
- Session machines are refused. A shared view has no session to read them from.

**Output schema.** `defineDataRoute({ output })` takes a Standard Schema. It types the view. Validation follows `events.schemas`: reported in dev, off under test, never blocking in production.

**The stream.**

- The same URL answers a JSON `Accept` with the snapshot and `Accept: text/event-stream` with the snapshot followed by patches. Responses carry `Vary: Accept`.
- Frames: `snapshot` with the whole value, `patch` with the changes, `ping` as a data message, and `status` when a collection becomes stale or recovers.
- Inside Stator a patch is an operation, a path as a list of segments, and a value. The JSON stream encodes it as a subset of JSON Patch: `add`, `replace`, `remove` and `move`, several operations to a frame. Other encodings can be added later as media types without touching routes or the core.
- **Coalescing.** If a path changes more than once before its frame is written, only the latest value is sent.
- Each `snapshot` and `patch` carries an `id` that is the snapshot's ETag. It is derived from a hash per entry, combined so that one change updates it without hashing the view. The order of members is part of it. A live route does not take a `revision`.
- A reconnect gets a snapshot in the first version. The id is in every frame, so skipping the snapshot when `Last-Event-ID` is current can be added with no change to the format.
- A consumer whose queue overflows has its backlog dropped and receives one fresh snapshot, ordered through the same queue.
- A view that throws, loses its entity or loses access ends the stream with a final frame that says why.

**Readiness.**

- A view does not send a snapshot until every collection it reads is ready, up to a time limit. A stream is held, not refused, because `EventSource` does not retry after a response that is not 200.
- A one-shot `GET` waits the same way and answers 503 with `Retry-After` at the limit.
- A stale collection sends `status` to every view on it. The data stays; the consumer knows not to trust it as current.

**Sharing.** One view instance per route and params, shared by every connection on it: one re-evaluation and one encoded frame per change. It is created by the first subscriber and dropped with the last.

**Transport.**

- Live views have a connection registry of their own. It needs none of the page connection's session, client id or originator logic.
- The bounded queue and drain loop are extracted from `server/sse.ts` and shared. Page behaviour does not change.
- The shutdown drain and presence count both kinds of connection.

### Gates

| Gate | Before | Passes when |
| --- | --- | --- |
| Collections in use | work on 3.4 starts | an app that is not an example reads a collection on a page and has a machine subscribed to one |
| A second app | identity, access or actions take a release | two apps have built the feature by hand |

### Release mechanics

- One spec, one changeset and one worktree per lane, as for 3.1. PRs stay small and non-breaking.
- 3.3 is tried before release through snapshot releases under the `next` tag (`changeset version --snapshot next`, then `changeset publish --tag next`). Pre mode is not used, so patches keep shipping from `main`.
- Example changes that use a new API land after that release is on npm, because `create-stator` fetches examples from `main` and pins the published version.
- The record and workflow test gets a page in the guides, next to `where-data-lives`. The list guide says when a list belongs in one machine and when it is a collection.

## Out of scope

Each stays in a library or a recipe:

- A JSON stream of patches, its wire format and its client.
- An envelope or media type for representations, and a link helper for them.
- Aggregating several services, or a gateway.
- A data store or sync engine. Stator defines the keyed collection interface and is told that a key changed. The collection in the box is a map in memory, with no persistence and no queries.
- Integrations with identity providers.
- An MCP server, and a route manifest for one.
- An interval or a window on a subscription. See *Wrapping a collection*.
- Reads of a family by part of a key or by state, and a machine that summarizes a group. An app keeps its own index through the public subscription until two apps want the same one.

## Parked

| What | Trigger |
| --- | --- |
| A draft for actions that shares structure, drops a write of the same value and records the paths written, in place of the clone per action | the walk of a list held in one machine, or the clone, measured as the cost |
| Holding traffic until `boot` resolves | an app that serves wrong pages until its `boot` finishes, where a placeholder over a collection that is not ready does not cover it |
| A collection over a store that is not Stator's | an app whose records are too many to hold in memory a second time |
| Subscribing to an app machine from app code | the JSON stream library reaching the point where it needs machine state directly |
| Running `boot` again on a rebuild in dev | module state that `boot` fills going stale after an edit, somewhere that reuse by name does not reach. Already met once outside collections |
| A first-party interval or window wrapper for a collection | the same wrapper written in a second app |
| A subscription to a change in another machine's selector, with no declared emit | a bug caused by a transition that forgot its emit |
| One run of a selector shared by every connection that holds it, for a read of shared sources alone. It needs the compiler to hoist a selector that captures nothing, so that two renders hold the same function. A selector that captures a value, as most sorted and filtered lists do, is not covered | selector runs measured as the cost when many tabs share a view |
| A read of an entry that is not tracked | a row with enough fields that never change for their bindings to be measured as a cost |
| An instance created only if its first transition commits | a family whose instances at rest are measured as the cost |
| An output schema on data routes | a consumer of it in core |
| Fan-out across processes | an app that cannot give each process its own source |

## Alternatives Considered

Earlier revisions are kept as written. Where they disagree with the fourth, the fourth holds.

From the fourth revision:

- **Every row of a selector's result compared in full.** Rejected for members of a collection. Nearly every real list is sorted, so the exact form would have covered almost none of them.
- **Finding a row's entry by the identity of its value.** Rejected: a copied object loses its entry with no warning, and a collection over another store would have to return the same object for an unchanged key.
- **A selector that returns bare keys.** Rejected: a list of keys cannot be told from a list of strings.
- **A comparator on the in-memory collection, and a filter as a first-party wrapper.** Rejected: they are the first two of a full set of list operations. A selector in plain code does both.
- **A collection defined as a machine with no actions or guards.** Rejected: it brings back one key and a clone per change, and the fix for that inside a machine is a machine per record. It also rules out a collection over another store.
- **Selectors declared on a collection.** Not needed. A machine declares selectors because its context is private. A collection's entries are not.
- **A named adapter for a list held in one machine.** Dropped. The keyed form of `each` over a read already exists. Requiring its key and making its rows handles is the whole change, with no new name to learn.
- **A stateless machine as the place to join sources.** Kept working and no longer taught. `read` with several sources joins at the binding and keeps the key's precision.
- **A new mechanism for an entry whose key depends on other state.** Not needed. `each` and `match` already re-register what is inside them.
- **A declared way for a machine to write records.** Not needed. The effect writes them.
- **History in a collection.** Not Stator's, for the reason the inspector does not offer time travel.
- **An entry as the row's data.** Rejected. A family's entry is a machine instance and cannot be plain data, so data for records alone would bring back the difference between the two. It also lets a field read without `read` go stale with no warning.
- **Holding a page until its collections are ready.** Rejected. A placeholder and a patch is what `examples/weather` already does, and it needs no mechanism.
- **Reading an app machine by its imported definition, now.** Deferred to the families spec. Until an instance is addressed by a definition and a key, it is a second way to do what the route declaration does.
- **Live data routes in core.** Moved to a library. The stream format was the most permanent thing in the plan and had one consumer, and that consumer also needs it in apps that are not on Stator. The earlier objection to a package was the surface Stator would have to expose. The collection interface, with a public subscription, is most of that surface and is wanted anyway.
- **One dependency core under two renderers.** Not needed with one renderer in core. Pages gain a key index beside the machine index.
- **A release order set by one service.** Replaced by the order a page author meets the gaps in: a home for records, then lists, then families.
- **Identity, access and actions on the schedule.** Removed from it until a second app asks.
- **Reads of a family by group and by state, a summary machine, and a `dispatch` that returns several events, written into the plan.** They are how one app should be built. The plan keeps the seams they rely on.
- **A breaking rework of `each`.** Not needed. The collection form is additive, the keyed form already exists, and 4.0 only removes the older behaviour.
- **Selectors as declared paths**, so that a written path maps to a rendered one with no comparison. Rejected: it gives up selectors as functions, and the comparison it saves is bounded by one entry.

From the third revision:

- **The page move ahead of live views.** Reordered. It is the riskiest change in the plan and no app waits on it. The core is designed against both renderers so that the move in 3.5 joins one registry and does not build a second.
- **Identity ahead of families.** Reordered. Families have evidence from two apps in production. Identity has an open question about its relation to claims, and `allow` earns its place only when actions reuse the check.
- **An output schema on its own in 3.3.** Moved to 3.4. Alone it repeats what the type of a handler says. Its consumer is the live view.
- **Boot gating.** Parked. A collection's readiness answers the evidence case with a held stream and a 503, and two notions of ready is one too many.
- **A typed link helper and a route manifest in core.** The first serves an envelope, which is a library's. The second has no consumer yet.

- **A reactive store with tracked reads and computed values**, in the manner of MobX. Rejected: it is the implicit tracking Stator does not do, an ambient tracking context is fragile on a server that runs many sessions across awaits, and computed graphs pull Stator toward holding the data. A collection with explicit writes, and `read` with a selector, covers the need.
- **A machine per record, so that others can subscribe to it.** What the evidence service did. Replaced by a collection as a subscription source.
- **A machine that copies its decided state into a collection** for a consumer to watch. Not the end state: a family is already that collection, it cannot drift, and it is right at boot. It is the interim until families ship.
- **A `transform` on a subscription that also delays delivery.** Rejected: a function that decides when to deliver hides time from the chart, needs a timer of its own under test, and is an operator API that grows. Split into a pure `dispatch` and a wrapper in `from`.
- **The interval as an option of a subscription.** Left to app code as a wrapper. Consumers want different intervals and different windows.
- **Holding announcements until a delivery finishes**, as a rule of its own. Not needed: a delivery is one synchronous pass and same-tick batching already groups it.
- **Creating an instance only when a guard passes.** Parked. It keeps a decision about existence outside the states of the chart.

From the second revision:

- **Re-run the handler and compare the output.** Rejected: the cost is the size of the view on every change, which is the virtual DOM trade. It also could not have been replaced later without changing how routes are written.
- **A machine per entity, holding the entity's state.** Rejected: the app cannot refuse what its source reports, the copy can drift or come back stale at boot, and ownership of state moves between apps over time. Machines are kept for workflows.
- **A parent machine that owns its members.** Rejected for membership that is a query: a member that moves would have to change parents.
- **A `read` per field.** Not required: it adds no precision, because a source names the entry and not the field.
- **A compiled syntax for JSON views.** Parked. JSX exists because markup in JavaScript is awkward; a JSON view in TypeScript is already an object literal, its type is the output type, and a second file type has a real tooling cost.
- **Tracking field reads at runtime with a proxy.** Rejected: it is the implicit tracking Stator does not do.
- **A binding registry for JSON built alongside the page one.** Replaced by one core under both. The duplication would have been the list rules, which is where pages are weakest.
- **A binary stream.** Parked behind a measurement. `EventSource` carries text only, so it means leaving SSE and its reconnect; it loses reading a stream with `curl`; and patches are small in any format.
- **JSON Merge Patch.** Rejected: it cannot tell "set to null" from "remove", and the core already knows exact paths.
- **A content hash of the whole view as the stream id.** Replaced by per-entry hashes combined incrementally. Hashing the view on every change is the cost the bindings remove.

From the first revision:

- **Live routes that read app machines only** (the first draft). Rejected after review: it contradicts the docs on where data lives, makes live routes narrower than data routes, and asks the evidence service to copy its dataset into a machine.
- **A standalone package** for snapshot, patch and shared views, with Stator adopting it later. It would work today for data that is not in a machine, since a data route may return a `Response`. Not taken: to be more than a second SSE stack it needs Stator's queue, its machine-change notification, its shutdown drain, presence and readiness exposed as public primitives. That is more public surface than the feature, and of a worse kind. The risk it was meant to reduce, a frozen format with one consumer, is handled by the preview label.
- **Refactor the page connection behind a view seam.** Replaced by a separate connection registry that shares only the queue. The seam is wider than it looked.
- **Sharing keyed by the identity fields a handler read.** Replaced by a declared `vary`. Reads can be conditional, and inferring them is the automatic tracking Stator does not do.
- **A user-supplied `revision` as the stream id.** Rejected: a revision that misses one of the view's inputs leaves consumers stale with no signal, and a counter does not survive a restart or a second process.
- **SSE comments as the heartbeat.** Rejected: the page path sends data messages so a client can see liveness.
- **Generalize `RenderState` to cover JSON.** Rejected as stated: most of it is HTML-only. What is shared is the layer beneath it.
- **Actions derived from a machine's event table.** Replaced by anchoring on command routes.
- **Pre mode for the preview.** Rejected: it blocks patch releases while it is on.

## Open Questions

None in this plan. The collections spec, [`keyed-collections-records-a-page-and-a-machine-can-read`](./keyed-collections-records-a-page-and-a-machine-can-read.md), carries its own.

## Implementation Notes

Not started. Written 2026-12-16 from the direction discussion and revised the same day after an independent review. Revised again 2026-12-17: views with known paths in place of comparing output, one dependency core under pages and data routes, and records separated from workflows. The code references were read at 3.2.1. Revised a third time 2026-12-19 after a review against the evidence service's machines: a collection as a subscription source, the in-memory collection, wrappers, ordered membership in views, and a smaller scope for families. The same day the releases were cut down and reordered: command schemas alone in 3.3, live views ahead of the page move, families in 3.5, identity with actions in 3.6, and a view that reads records and app machines together. The subscription, timer and fan-out references were read on this branch. Revised a fourth time the same day: rewritten for a general app, with keyed collections on pages in 3.4, one `each` and families in 3.5, live JSON streams left to a library, and identity, access and actions off the schedule. Then decided with the author: an entry is a handle, a page does not wait for a collection, and reading an app machine by definition waits for the families spec. `examples/weather` and the shutdown path for a streamed `Response` were read the same day. Seven open questions were then closed with the author: `read` with several sources, a fixed key per read, the effect as the writer of a fetched record, the keyed form of `each` in place of a named adapter, no history, and a collection read whole through a selector in place of any list operations. Then: rows of such a selector read their entries, and a filtered view is a selector. The engine hash and the restore of app machine timers were read and are in *Constraints*. Work started 2026-12-19. The three 3.2.x fixes are written with tests on `fix/app-subscription-delivery` and `fix/unkeyed-list-resend`: both delivery bugs and the list bug were reproduced by a failing test first. `server/reads-helpers.ts` was read, and a collection as a peer needs no edit there. In `examples/weather` the panels sit inside a keyed `each` over the session's places (`routes/index.stator:38-44`), which is the enclosing scope the plan relies on. Its row reads `p.id` directly, so it is one of the rows that changes when a row becomes a handle. An earlier revision of this file said that `server/machine-store.ts` and `server/session-runtime.ts` were outside the engine hash and that 3.4 would reset no session. That was a misreading of `server/machine-hash.ts`: both are entry modules of the hash. It was caught by measuring the hash on each branch, and corrected here. The 3.4 spec's five questions were then closed with the author, and two of them by cutting: a collection over another store, and subscribing to an app machine from app code, are both parked. The releases were renumbered the same day: the fixes, the body schema and collections are one minor, 3.3, and one `each` with families is 3.4.
