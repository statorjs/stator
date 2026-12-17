---
title: 'Implementation plan: live data routes, identity and actions'
status: draft
created: 2026-12-16
updated: 2026-12-16
area: planning
---

## What and Why

The plan for the minors after 3.2. Stator today tells an HTML page what it can see and do, and keeps it current with patches. This plan gives the same to clients that do not render HTML: a JSON consumer or an agent reads a data route, can keep it open as a stream of patches, and is told which commands are valid for it now.

The direction in one sentence: **one state graph, every client.** Pages, JSON consumers and agents are each told what they can see and do, from the same guards and schemas, live. A feature that does not serve that sentence belongs in a library.

| Release | Theme | What ships |
| --- | --- | --- |
| 3.2.x | patches | `stator test` without the events report (#336, merged); the unkeyed-list re-render, if the investigation confirms it |
| 3.3 | schemas and readiness | an output schema on data routes, a body schema on command routes, and an opt-in that holds traffic until `boot` resolves |
| 3.4 | live data routes (preview) | a data route streams a snapshot and patches over SSE; change sources that need not be machines; shared views; source readiness and staleness; a reference client |
| 3.5 | identity and access | a per-request identity; an access check on every route kind; a typed link helper; streams that close when identity expires |
| 3.6 | actions | the commands valid for an identity now; the route manifest; the stream format leaves preview |
| own track | families | [`per-record-child-machines-…`](./per-record-child-machines-composing-a-collection-of-workflows.md), on its own evidence |

Each release needs a spec of its own before work starts. This file holds the order, the gates and the reasons. It continues [`implementation-plan-3-1-through-3-3`](./implementation-plan-3-1-through-3-3.md), whose constraints still apply.

Evidence: a service in production use that projects an external document store into live views for an operations team and for agents. It built by hand what 3.4 proposes: SSE connections, dependency tracking, ETags and heartbeats, with a snapshot on connect and path-based patches after. Its data is not machine state. It also hit the readiness gap: its `boot` awaits the external store, and until that resolves it has to refuse requests by hand.

This plan was revised on the day it was written, after an independent review. The review's main finding was that the first draft put delivery into Stator and refused the only kind of input the driving service has. *Alternatives Considered* records what changed.

## Success Criteria

- Every PR is non-breaking and every release ships from `main`.
- No release resets sessions more than once. 3.3 and 3.4 reset none. 3.5 resets once.
- The page path is not refactored for live data routes. It shares the bounded queue and nothing else.
- A live data route can depend on data that is not in a machine, because a data route already can.
- The stream format is a documented wire contract, marked preview until an action has passed through a stream end to end.
- Each new primitive is used by an example before its release, and by the evidence service before the next release starts.
- Stator ships no envelope, media type, aggregation layer, keyed collection, identity provider integration or MCP server. See *Out of scope*.

## Constraints

From the tree, checked at 3.2.1:

- **`boot` runs after the port is open.** `runBoot` is awaited inside the listen callback (`server/create-app.ts:316`). While an async `boot` is pending, every route is served from empty app machines. There is no notion of ready.
- **A data route may return a `Response`** and already serves data that is not in a machine: `QueryRouteResult` is `Response | string | object` (`server/routing.ts:335`), and `revision` is documented with a storage fingerprint.
- **`revision` takes no arguments** and runs before machines load (`server/routing.ts:348`).
- **Reference data does not belong in a machine.** The docs say so (`recipes/where-data-lives.md`), and an action runs on `structuredClone(context)` (`engine/actor.ts:341`), so a machine holding a dataset copies it on every update.
- **The page connection is page-shaped.** `Connection` holds a route and render state (`server/sse.ts:27`), and fan-out also uses its session, client id, backlog and runtime (`server/sse.ts:342-403`). The binding engine emits only DOM patches.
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
| `server/create-app.ts`, `server/dev-native.ts`, `server/boot.ts` | boot gating (3.3) → sources in the boot context (3.4) |
| `server/sse.ts` | the queue extracted for reuse (3.4), with no change to page behaviour |
| `server/app-dispatch.ts` | one call that tells live views a machine changed (3.4) |
| `engine/types.ts`, `engine/actor.ts` | identity in guard helpers (3.5), batched with any families engine work that is ready |

## Approach

### Before 3.4: one proof, two decisions, one investigation

- **The proof.** The evidence service takes one resource end to end with its hand-built stream: a snapshot, a stream, a link to another service, one command that answers with an operation resource, and one view for its second audience. An operator UI and an agent both use it.
- **Decision: commands and shared state.** Whether a command route that carries an identity may dispatch to an app machine, and whether it may read state to answer with the resulting resource. Both reverse documented rules, and both shape 3.6. Decided on paper, as its own spec, before 3.5.
- **Decision: how actions reach a stream.** In the body of a view keyed by audience, or computed per caller apart from shared data. Decided on paper before the stream format is written down.
- **The unkeyed list.** An unkeyed `each` with no item bindings re-renders whole when its items are not reference-equal (`server/recompute.ts:288`), and every action clones the context. Write the failing test first. If it holds, the fix is a 3.2.x patch.

### 3.3: schemas and readiness

Three small, independent changes. None waits for the proof.

- `defineDataRoute({ output })` takes a Standard Schema. Validation follows `events.schemas`: reported in dev, off under test, never blocking in production.
- `defineApiRoute({ body })` takes a Standard Schema. A body that fails it is answered 422 with the refusal shape the event door uses.
- **Boot gating, opt-in.** With the option on, the server does not accept connections until `boot` resolves. A closed port is the signal a proxy or an orchestrator fails over on. It is opt-in because a `boot` that never resolves would never listen; it becomes a candidate for the default in the next major. Tests that call `app.fetch` still never run `boot`.

Example: `examples/weather` declares an output schema on its data route and gates on its first fetch.

### 3.4: live data routes (preview)

**Sources.** A live route depends on named change sources, not only on machines.

- A source is declared once and has a name. It can say that keys changed, that it is ready, and that it is stale.
- A live route declares which keys it depends on, as a function of its params. Nothing is tracked automatically.
- A machine listed in `machines` is a source with one key. `server/app-dispatch.ts` tells live views when it changes.
- A view re-runs only when a key it declared is announced. Announcements in the same tick are batched into one run.

**The stream.**

- `defineDataRoute({ live })`. The same URL answers a JSON `Accept` with the snapshot and `Accept: text/event-stream` with the snapshot followed by patches. Responses carry `Vary: Accept`.
- Frames: `snapshot` with the whole value, `patch` with the changes, `ping` as a data message, and `status` when a source becomes stale or recovers.
- Each `snapshot` and `patch` carries an `id`: a hash of the serialized value, derived by Stator. It is the snapshot's ETag. A live route does not take a `revision`.
- A reconnect whose `Last-Event-ID` equals the current id gets no snapshot.
- An object is patched by key. An array is replaced whole.
- A consumer whose queue overflows has its backlog dropped and receives one fresh snapshot, ordered through the same queue.
- A view that throws, loses its entity or loses access ends the stream with a final frame that says why.

**Readiness.**

- A view does not send a snapshot until every source it declared is ready, up to a time limit. A stream is held, not refused, because `EventSource` does not retry after a response that is not 200.
- A one-shot `GET` waits the same way and answers 503 with `Retry-After` at the limit.
- A stale source sends `status` to every view on it. The data stays; the consumer knows not to trust it as current.

**Sharing.** One view instance per route and params, shared by every connection on it: one run, one comparison and one serialized frame per change. It is created by the first subscriber and dropped with the last, and the one-shot `GET` reads the same value.

**Internals.**

- Live views have a connection registry of their own. It needs none of the page connection's session, client id or originator logic.
- The bounded queue and drain loop are extracted from `server/sse.ts` and shared. Page behaviour does not change.
- The shutdown drain and presence count both kinds of connection.

**Limits of the first version.** A live route does not read session machines or claims; declaring a session machine is a discovery error. Per-identity views arrive with 3.5. One process: each process runs its own sources, and the content-derived id makes a reconnect to another process safe.

**The client.** A reference client of about fifty lines ships with the framework: it applies frames, and reconnects when pings stop. The liveness rule is part of the wire contract.

**Preview.** The feature is marked preview in 3.4 and 3.5. The frame format may change in a minor until 3.6, and the changeset says so each time.

Example: `examples/live-poll` gains a live data route for the tallies, with the machine as its source, read by its page and by a script using the reference client. A second example uses a source that is not a machine.

### 3.5: identity and access

- `identity(request)` in config resolves who is calling, per request, and is never persisted. It may return an expiry.
- Identity is readable in data routes, command routes, page routes and guard helpers. Reading it withdraws derived public caching, as a claims read does.
- `allow` on `defineRoute`, `defineDataRoute` and `defineApiRoute`. A refusal is answered 403 before the handler runs. The spec must say how it relates to middleware admission, and how a check that depends on state (an entity that moved out of the caller's reach) ends an open stream.
- A typed link helper builds the URL of a route from its params and returns nothing when that route's `allow` refuses.
- A live route that reads identity declares `vary: (identity) => key`. Views are shared per route, params and that key. The key is declared, never inferred from what the handler read.
- A stream closes when its identity expires. What the client does when the reconnect is refused is part of the wire contract and of the reference client.
- One engine edit (identity in `GuardHelpers`), so one session reset, stated in the changeset.

Example: `examples/with-auth` moves a role check from its handlers to `allow` and reads identity in a guard.

### 3.6: actions

Starts only after the evidence service's own library has written actions into its representations by hand on two services, and after both decisions above are made.

- An action is a command route: its URL and method, its input schema and whether it is available.
- A read that returns, for a set of command routes and an identity, each action's availability and the refusal reason when it is unavailable.
- The check that advertises an action is the check that enforces it, and enforcement happens inside the transition. Validation at the door is not enough: two callers can both pass it before either commits.
- The default for a small closed set of choices is one action per choice, present or absent. An input schema computed from state and identity is a candidate, not a commitment.
- The route manifest: every route with its pattern, kind, schemas and whether it is live, as a runtime read and as `stator routes --json`.
- The stream format leaves preview once an action has appeared and disappeared in a stream in the evidence service.

Example: `examples/stockroom` lists per-row actions from the read, and its page disables a button with the reason from the same check.

### Families

The spec stands as written and is judged on its own evidence: per-record workflows with states, timers and effects. It is not needed for live views, which get per-entity dependencies from source keys. If families ship, an instance is a source key like any other.

### Gates

| Gate | Before | Passes when |
| --- | --- | --- |
| The proof | the 3.4 spec is final | one resource is used end to end by a UI and an agent, with one action and one second-audience view |
| Two decisions | the stream format is written down; 3.5 starts | commands and shared state, and how actions reach a stream, are each decided in a spec |
| Adoption of 3.4 | 3.5 starts | the evidence service runs on live data routes with no loss of the dependency precision it has today |
| Hand-written actions | 3.6 starts | actions exist in the service's representations on two services |

### Release mechanics

- One spec, one changeset and one worktree per lane, as for 3.1. PRs stay small and non-breaking.
- 3.4 is tried before release through snapshot releases under the `next` tag (`changeset version --snapshot next`, then `changeset publish --tag next`). Pre mode is not used, so patches keep shipping from `main`.
- Example changes that use a new API land after that release is on npm, because `create-stator` fetches examples from `main` and pins the published version.
- The docs get a section for resources, apart from the page guides, so the path for a site with only pages reads as it does today. The stream format has a reference page of its own.

## Out of scope

Each stays in a library:

- An envelope or media type for representations.
- Aggregating several services, or a gateway.
- A keyed collection or sync engine. Stator is told that a key changed; it does not hold the data.
- Integrations with identity providers. Stator offers the hook.
- An MCP server in core. A separate package can present the 3.6 read as tools.
- A public plug-in API for output formats.

## Parked

| What | Trigger |
| --- | --- |
| `read`, `each` and `when` as holes in a JSON view, with a binding engine of their own | a measured aggregate view where re-running the handler is the cost |
| A page that reads a source that is not a machine | a page in the evidence service that needs it |
| Keyed operations on arrays in the stream | a consumer that needs to keep array order under edits |
| One stream carrying several views | the browser's HTTP/1.1 connection limit observed in local dev |
| HTTP/2 served by Stator | an app exposed without a proxy |
| Fan-out across processes for live views | an app that cannot give each process its own source |
| A page's data as a JSON alternate, serialized from what the page reads | after 3.6, if agents browsing an app ask for it |

## Alternatives Considered

- **Live routes that read app machines only** (the first draft). Rejected after review: it contradicts the docs on where data lives, makes live routes narrower than data routes, and asks the evidence service to copy its dataset into a machine.
- **A standalone package** for snapshot, patch and shared views, with Stator adopting it later. It would work today for data that is not in a machine, since a data route may return a `Response`. Not taken: to be more than a second SSE stack it needs Stator's queue, its machine-change notification, its shutdown drain, presence and readiness exposed as public primitives. That is more public surface than the feature, and of a worse kind. The risk it was meant to reduce, a frozen format with one consumer, is handled by the preview label.
- **Refactor the page connection behind a view seam.** Replaced by a separate registry that shares only the queue. The seam is wider than it looked, and the page path is the most delicate code in the server.
- **Sharing keyed by the identity fields a handler read.** Replaced by a declared `vary`. Reads can be conditional, and inferring them is the automatic tracking Stator does not do.
- **A user-supplied `revision` as the stream id.** Replaced by a content hash. A revision that misses one of the handler's inputs leaves consumers stale with no signal, and a counter does not survive a restart or a second process.
- **SSE comments as the heartbeat.** Rejected: the page path sends data messages so a client can see liveness.
- **Generalize `RenderState` to cover JSON.** Rejected: most of it is HTML-only.
- **Actions derived from a machine's event table.** Replaced by anchoring on command routes.
- **Pre mode for the preview.** Rejected: it blocks patch releases while it is on.

## Open Questions

- **JSON Patch or JSON Merge Patch.** With objects patched by key and arrays replaced whole, Merge Patch is enough and simpler to apply, but it cannot carry a null value. Depends on whether real models have nullable fields.
- **Content negotiation alone, or an explicit stream link as well.** Some HTTP tools cannot set `Accept` or hold a stream, and data routes take their content type from the URL extension today.
- **The time limit for readiness**, and whether it is per route or global.
- **Session machines in a live view.** Refused in 3.4. Whether 3.5 allows them per connection, or never.
- **Two identity systems.** How `identity` and session claims relate, and whether one is expressed through the other.
- **Per-entity revisions for action preconditions.** Whether Stator has any role, or the entity carries its own in its body.
- **Do agents hold streams?** If they only read snapshots and act, the stream serves UIs, and a refused action's response must carry the current actions.

## Implementation Notes

Not started. Written 2026-12-16 from the direction discussion and revised the same day after an independent review; the code references were read at 3.2.1.
