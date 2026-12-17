---
title: 'Implementation plan: live data routes, identity and actions'
status: draft
created: 2026-12-16
updated: 2026-12-17
area: planning
---

## What and Why

The plan for the minors after 3.2. Stator today tells an HTML page what it can see and do, and keeps it current with patches. This plan gives the same to clients that do not render HTML: a JSON consumer or an agent reads a data route, can keep it open as a stream of patches, and is told which commands are valid for it now.

The direction in one sentence: **one state graph, every client.** Pages, JSON consumers and agents are each told what they can see and do, from the same guards and schemas, live. A feature that does not serve that sentence belongs in a library.

Two ideas carry the plan:

- **One dependency core, two renderers.** Pages and live data routes share the tracking of what depends on what. They differ only where a change is turned into a patch: a slot id and a DOM operation for a page, a path and a JSON operation for a data route.
- **Records and workflows are different things.** A record is state the app learns about: something else owns it and the app cannot refuse a change to it. A workflow is state the app decides: it has states and guards, and it is a machine. An entity is a key. It has one record, usually, and zero or more workflow machines. Both are read through the same keyed collection interface, so a view does not care which one a row is.

| Release | Theme | What ships |
| --- | --- | --- |
| 3.2.x | patches | `stator test` without the events report (#336, merged); the unkeyed-list re-render, if the investigation confirms it |
| 3.3 | schemas and readiness | an output schema on data routes, a body schema on command routes, and an opt-in that holds traffic until `boot` resolves |
| 3.4 | keyed collections and live data routes (preview) | keyed collections as change sources; the list core shared by pages and data routes; a data route that streams a snapshot and patches from a view with known paths; shared views; readiness and staleness; a reference client |
| 3.5 | identity and access | a per-request identity; an access check on every route kind; a typed link helper; streams that close when identity expires |
| 3.6 | actions and families | the commands valid for an identity now; families as keyed collections of workflow machines; the route manifest; the stream format leaves preview |

Each release needs a spec of its own before work starts. This file holds the order, the gates and the reasons. It continues [`implementation-plan-3-1-through-3-3`](./implementation-plan-3-1-through-3-3.md), whose constraints still apply.

Evidence: a service in production use that projects an external document store into live views for an operations team and for agents. It built by hand what 3.4 proposes: SSE connections, dependency tracking, ETags and heartbeats, with a snapshot on connect and path-based patches after. Its data is records: the external store is the source of truth and the service only shares it out. It also hit the readiness gap: its `boot` awaits the external store, and until that resolves it has to refuse requests by hand. Services that join it later own workflows over the same entities, which is where 3.6 gets its evidence.

This plan was revised twice. The first revision followed an independent review, which found that the first draft put delivery into Stator and refused the only kind of input the driving service has. The second replaced "re-run the handler and compare the output" with views whose paths and dependencies are known, and separated records from workflows. *Alternatives Considered* records both.

## Success Criteria

- Every PR is non-breaking and every release ships from `main`.
- No release resets sessions more than once. 3.3 and 3.4 reset none. 3.5 resets once, and the families engine work is batched into that reset if it is ready.
- The work done for a change is proportional to what depends on the changed key, never to the size of a view or a list.
- Pages and live data routes use one list core. Existing page list tests pass unchanged after pages move onto it.
- The page connection is not refactored. Live views share its bounded queue and nothing else of its transport.
- A live data route can depend on data that is not in a machine, because a data route already can.
- The stream format is a documented wire contract, marked preview until an action has passed through a stream end to end.
- Each new primitive is used by an example before its release, and by the evidence service before the next release starts.
- Stator ships no envelope, media type for representations, aggregation layer, data store, identity provider integration or MCP server. See *Out of scope*.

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
- **Fan-out is per process.**
- **Engine edits reset every session**, and a few files are shared by almost everything. Both rules are in the earlier plan. The shared files this plan touches, in order:

| File | Order of edits |
| --- | --- |
| `server/routing.ts` | output and body schemas (3.3) → `live` (3.4) → `allow` (3.5) → actions (3.6) |
| `server/query-route.ts` | output schema (3.3) → the stream branch (3.4) → identity (3.5) |
| `server/create-app.ts`, `server/dev-native.ts`, `server/boot.ts` | boot gating (3.3) → collections in the boot context (3.4) |
| `server/render-context.ts`, `server/recompute.ts`, `template/each.ts`, `template/read.ts` | the dependency index and list core extracted (3.4), with no change to page behaviour or the page wire format |
| `server/sse.ts` | the queue extracted for reuse (3.4), with no change to page behaviour |
| `server/app-dispatch.ts` | one call that announces a machine's key (3.4) |
| `engine/types.ts`, `engine/actor.ts` | identity in guard helpers (3.5), batched with the families engine work |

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

### The dependency core

- **A keyed collection** has a membership key and one key per entry. It announces which keys changed, and reports ready and stale. Stator defines the interface; it does not hold the data.
- **Three things implement it:** a source of records that the app registers; a family, whose entries are machine instances (3.6); and a single machine, which is a collection of one key.
- **`each(collection, fn)`** depends on membership only.
- **`read(entry, selector)`** depends on that entry only. Inside an `each` row it is the row's read. A selector may return an object.
- **The index** maps a key to the bindings that depend on it. An announcement looks its key up; nothing walks.
- Announcements in the same tick are batched.

What this fixes for pages, once they are on the same core: a list over a keyed collection re-evaluates only the rows whose keys were announced. What it does not fix: a list over an array inside one machine's context still walks every row, because the machine has one key. See *Parked*.

### Before 3.4: one proof, two decisions, one investigation

- **The proof.** The evidence service takes one resource end to end with its hand-built stream: a snapshot, a stream, a link to another service, one command that answers with an operation resource, and one view for its second audience. An operator UI and an agent both use it.
- **Decision: commands and shared state.** Whether a command route that carries an identity may dispatch to an app machine or a family instance, and whether it may read state to answer with the resulting resource. Both reverse documented rules, and both shape 3.6. Decided on paper, as its own spec, before 3.5.
- **Decision: how actions reach a stream.** In the body of a view keyed by audience, or computed per caller apart from shared data. Decided on paper before the stream format is written down.
- **The unkeyed list.** An unkeyed `each` with no item bindings re-renders whole when its items are not reference-equal (`server/recompute.ts:288`), and every action clones the context. Write the failing test first. If it holds, the fix is a 3.2.x patch.

### 3.3: schemas and readiness

Three small, independent changes. None waits for the proof.

- `defineDataRoute({ output })` takes a Standard Schema. Validation follows `events.schemas`: reported in dev, off under test, never blocking in production.
- `defineApiRoute({ body })` takes a Standard Schema. A body that fails it is answered 422 with the refusal shape the event door uses.
- **Boot gating, opt-in.** With the option on, the server does not accept connections until `boot` resolves. A closed port is the signal a proxy or an orchestrator fails over on. It is opt-in because a `boot` that never resolves would never listen; it becomes a candidate for the default in the next major. Tests that call `app.fetch` still never run `boot`.

Example: `examples/weather` declares an output schema on its data route and gates on its first fetch.

### 3.4: keyed collections and live data routes (preview)

Two lanes, in order. The second does not start until the first passes its gate.

**Lane 1: the core, under pages.**

- The keyed collection interface, and registration of a record source in config or `boot`.
- The dependency index and the list core are extracted from the page binding engine. They are shared; the address of a binding and how a row is refreshed stay with each renderer.
- Pages move onto the core with no change in behaviour and no change to the page wire format.
- A page may `each` over a keyed collection and `read` a row of it.

**Lane 2: live views.**

A live route is written as a view, in plain TypeScript, with no compiler step:

```ts
export const GET = defineDataRoute({
  output: DeviceList,
  live: ({ params }) => ({
    type: 'device-list',
    site: read(sites.entry(params.site), (s) => s.name),
    devices: each(devicesAt(params.site), (device) => ({
      ...read(device, (d) => ({ id: d.id, status: d.status })),
      alerts: each(alertsFor(device), (alert) => read(alert, (a) => ({ code: a.code, since: a.since }))),
    })),
  }),
})
```

- The view runs once per view instance. The markers it returns sit at properties, so one walk of the result gives every binding its path.
- **One `read` per dependency, not per field.** A source says which entry changed, never which field, so every field bound to an entry is re-evaluated together whatever the syntax. A page binds per field to keep DOM state; a JSON view has none to keep. Splitting an entry into two reads is worth it only when the parts depend on different keys.
- `each` over a keyed collection gives an object keyed by entry. A member added or removed becomes an `add` or `remove` with no comparison. A plain array in a view is replaced whole.
- The view instance holds the current value and patches it in place. A snapshot for a new connection and a one-shot `GET` read that value; nothing re-runs.
- A data route with a plain `handler` stays one-shot. A route is live only in the view form, so there is no slower path to fall into.

**The stream.**

- The same URL answers a JSON `Accept` with the snapshot and `Accept: text/event-stream` with the snapshot followed by patches. Responses carry `Vary: Accept`.
- Frames: `snapshot` with the whole value, `patch` with the changes, `ping` as a data message, and `status` when a collection becomes stale or recovers.
- Inside Stator a patch is an operation, a path as a list of segments, and a value. The JSON stream encodes it as a subset of JSON Patch: `add`, `replace` and `remove`, several operations to a frame. Other encodings can be added later as media types without touching routes or the core.
- **Coalescing.** If a path changes more than once before its frame is written, only the latest value is sent. A route may set a minimum interval between frames.
- Each `snapshot` and `patch` carries an `id` that is the snapshot's ETag. It is derived from a hash per entry, combined so that one change updates it without hashing the view. A live route does not take a `revision`.
- A reconnect whose `Last-Event-ID` equals the current id gets no snapshot.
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

**Limits of the first version.** A live view does not read session machines or claims; doing so is a discovery error. Per-identity views arrive with 3.5. A value computed across a whole collection, such as a count, re-computes on any change to that collection. One process: each process runs its own collections, and the content-derived id makes a reconnect to another process safe.

**The client.** A reference client of about fifty lines ships with the framework: it applies frames, and reconnects when pings stop. The liveness rule is part of the wire contract.

**Preview.** The feature is marked preview in 3.4 and 3.5. The frame format may change in a minor until 3.6, and the changeset says so each time.

Example: `examples/live-poll` gains a live data route for the tallies, with the machine as its collection, read by its page and by a script using the reference client. A second example registers a record source and reads it from both a page and a live route.

### 3.5: identity and access

- `identity(request)` in config resolves who is calling, per request, and is never persisted. It may return an expiry.
- Identity is readable in data routes, command routes, page routes and guard helpers. Reading it withdraws derived public caching, as a claims read does.
- `allow` on `defineRoute`, `defineDataRoute` and `defineApiRoute`. A refusal is answered 403 before the handler runs. The spec must say how it relates to middleware admission, and how a check that depends on state (an entity that moved out of the caller's reach) ends an open stream.
- A typed link helper builds the URL of a route from its params and returns nothing when that route's `allow` refuses.
- A live route that reads identity declares `vary: (identity) => key`. Views are shared per route, params and that key. The key is declared, never inferred from what the view read.
- A stream closes when its identity expires. What the client does when the reconnect is refused is part of the wire contract and of the reference client.
- One engine edit (identity in `GuardHelpers`), so one session reset, stated in the changeset.

Example: `examples/with-auth` moves a role check from its handlers to `allow` and reads identity in a guard.

### 3.6: actions and families

Starts only after the evidence service's own library has written actions into its representations by hand on two services, and after both decisions above are made.

**Families.** [`per-record-child-machines-…`](./per-record-child-machines-composing-a-collection-of-workflows.md) is the workflow half of this plan: one machine definition, instances by key. An instance is an entry in a keyed collection, so `each` and `read` take a family as they take a record source, on pages and in live views. Its scope here is per-record workflows. It is not a way to hold records.

**Actions.**

- An action is a command route: its URL and method, its input schema and whether it is available.
- Actions come from the workflow half of an entity. A record has no guards, so it advertises nothing.
- A read that returns, for a set of command routes and an identity, each action's availability and the refusal reason when it is unavailable.
- The check that advertises an action is the check that enforces it, and enforcement happens inside the transition. Validation at the door is not enough: two callers can both pass it before either commits.
- The default for a small closed set of choices is one action per choice, present or absent. An input schema computed from state and identity is a candidate, not a commitment.
- The route manifest: every route with its pattern, kind, schemas and whether it is live, as a runtime read and as `stator routes --json`.
- The stream format leaves preview once an action has appeared and disappeared in a stream in the evidence service.

Example: `examples/stockroom` moves its per-row save workflow into a family, lists per-row actions from the read, and its page disables a button with the reason from the same check.

### Gates

| Gate | Before | Passes when |
| --- | --- | --- |
| The proof | the 3.4 spec is final | one resource is used end to end by a UI and an agent, with one action and one second-audience view |
| The core under pages | lane 2 of 3.4 starts | pages run on the shared core, every existing list and binding test passes unchanged, and the page wire format is byte-identical |
| Two decisions | the stream format is written down; 3.5 starts | commands and shared state, and how actions reach a stream, are each decided in a spec |
| Adoption of 3.4 | 3.5 starts | the evidence service runs on live data routes with no loss of the dependency precision it has today |
| Hand-written actions | 3.6 starts | actions exist in the service's representations on two services |

### Release mechanics

- One spec, one changeset and one worktree per lane, as for 3.1. PRs stay small and non-breaking.
- 3.4 is tried before release through snapshot releases under the `next` tag (`changeset version --snapshot next`, then `changeset publish --tag next`). Pre mode is not used, so patches keep shipping from `main`.
- Example changes that use a new API land after that release is on npm, because `create-stator` fetches examples from `main` and pins the published version.
- The docs get a section for resources, apart from the page guides, so the path for a site with only pages reads as it does today. The stream format has a reference page of its own. The record and workflow test gets a page in the guides, next to `where-data-lives`.

## Out of scope

Each stays in a library:

- An envelope or media type for representations.
- Aggregating several services, or a gateway.
- A data store or sync engine. Stator defines the keyed collection interface and is told that a key changed. The app's source holds the records.
- Integrations with identity providers. Stator offers the hook.
- An MCP server in core. A separate package can present the 3.6 read as tools.
- A public plug-in API for output formats. The patch is neutral inside Stator so that an encoding can be added; adding one is Stator's to do.

## Parked

| What | Trigger |
| --- | --- |
| Targeted updates for an array inside one machine's context, by recording which paths an action wrote | a page list in one machine that is measured as the cost and cannot become a collection |
| A compiled syntax for views | real views from the evidence service that read badly with one `read` per dependency |
| A second encoding of the stream, binary or addressed by binding id | a measurement on real data where compressed JSON loses clearly in bytes or client decode time |
| Incremental aggregates over a collection | a count or sum over a large collection that changes often |
| Keyed operations on plain arrays in the stream | a consumer that needs to keep array order under edits |
| One stream carrying several views | the browser's HTTP/1.1 connection limit observed in local dev |
| HTTP/2 served by Stator | an app exposed without a proxy |
| Fan-out across processes for live views | an app that cannot give each process its own source |
| A page's data as a JSON alternate, serialized from what the page reads | after 3.6, if agents browsing an app ask for it |

## Alternatives Considered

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

- **Filtered collections.** Whether a collection such as "devices at a site" is always supplied by the source, or Stator offers a filter over a collection that re-tests only the entry that changed.
- **Conditions in a view.** A ternary inside an entry's `read` needs nothing. Whether a view needs a `when` whose two sides have different dependencies.
- **Item reads inside an arm.** If a row's item is found by collection and key, the rule against an item read in a `when` arm may no longer be needed. Not checked against `template/conditional.ts`.
- **Field-level reads.** Whether splitting one entry across two reads ships in the first version or waits for a measured need.
- **Compression.** Whether a compressed event stream is flushed per event by Stator and by the usual proxies. Needs a test before the docs recommend it.
- **Content negotiation alone, or an explicit stream link as well.** Some HTTP tools cannot set `Accept` or hold a stream, and data routes take their content type from the URL extension today.
- **The time limit for readiness**, and whether it is per route or global.
- **Session machines in a live view.** Refused in 3.4. Whether 3.5 allows them per connection, or never.
- **Two identity systems.** How `identity` and session claims relate, and whether one is expressed through the other.
- **Per-entity revisions for action preconditions.** Whether Stator has any role, or the entity carries its own in its body.
- **Do agents hold streams?** If they only read snapshots and act, the stream serves UIs, and a refused action's response must carry the current actions.

## Implementation Notes

Not started. Written 2026-12-16 from the direction discussion and revised the same day after an independent review. Revised again 2026-12-17: views with known paths in place of comparing output, one dependency core under pages and data routes, and records separated from workflows. The code references were read at 3.2.1.
