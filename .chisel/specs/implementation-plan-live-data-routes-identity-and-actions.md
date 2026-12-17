---
title: 'Implementation plan: live data routes, identity and actions'
status: draft
created: 2026-12-16
updated: 2026-12-16
area: planning
---

## What and Why

The plan for the three minors after 3.2. Stator today tells an HTML page what it can see and do, and keeps it current with patches. This plan gives the same to clients that do not render HTML: a JSON consumer or an agent reads a data route, can keep it open as a stream of patches, and is told which commands are valid for it now.

The direction in one sentence: **one state graph, every client.** Pages, JSON consumers and agents are each told what they can see and do, from the same guards and schemas, live. A feature that does not serve that sentence belongs in a library.

| Release | Theme | What ships |
| --- | --- | --- |
| 3.2.x | patches | `stator test` without the events report (#336, merged); the unkeyed-list re-render, if the investigation confirms it |
| 3.3 | live data routes | a data route streams a snapshot and JSON Patch over SSE; shared views; an output schema on data routes and a body schema on command routes |
| 3.4 | identity and access | a per-request identity; an access check on every route kind; a typed link helper; streams that close when identity expires |
| 3.5 | actions | the commands valid for an identity now, with input schemas that can depend on state and identity; the route manifest |
| own track | families | [`per-record-child-machines-…`](./per-record-child-machines-composing-a-collection-of-workflows.md), revised to add per-instance dependencies for live views |

Each release needs a spec of its own before work starts. This file holds the order, the gates and the reasons. It continues [`implementation-plan-3-1-through-3-3`](./implementation-plan-3-1-through-3-3.md), whose constraints still apply, and it adds nothing to that plan's 4.0 ledger.

Evidence: a service in production use that projects an external document store into live views for an operations team and for agents. It built by hand what 3.3 proposes: SSE connections, dependency tracking, ETags and heartbeats, with a snapshot on connect and path-based patches after. It is the fleet application already recorded as Evidence 6 in the families spec, seen from its read side.

## Success Criteria

- Every PR is non-breaking and every release ships from `main`.
- No release resets sessions more than once. 3.3 resets none. 3.4 resets once.
- The page path is unchanged by the 3.3 refactor: the existing suite passes untouched before any live data route code lands on top of it.
- The stream format is a documented wire contract before 3.3.0, because consumers outside the app depend on it.
- Each new primitive is used by an example before its release, and by the evidence service before the next release starts.
- Stator ships no envelope, media type, aggregation layer, keyed collection, identity provider integration or MCP server. See *Out of scope*.

## Constraints

From the tree, checked at 3.2.1:

- **A connection is tied to a page.** `Connection` holds `route: RouteDefinition` and `renderState: RenderState` (`server/sse.ts:27`). Fan-out asks a connection only two things: whether it binds a machine, and for its patches (`server/sse.ts:362-376`).
- **The binding engine is HTML-specific.** All five binding kinds hold HTML renderers or markup positions, and `recompute` emits only DOM patches. `read`, `each` and `when` cannot run outside a page render (`server/render-context.ts:203`, `template/html.ts:150-178`).
- **An action copies the whole context.** `engine/actor.ts:341` runs an action on `structuredClone(context)`. No reference survives a transition, so a view cannot skip work by comparing identity.
- **Identity is session claims.** `claims()` and `setClaims()` persist per session (`server/context.ts:40-44`).
- **A command route has no body schema.** `DefineApiRouteConfig` is `maxBodyBytes`, `machines`, `handler` (`server/routing.ts:248`).
- **Guards take the event.** `(ctx, ev, helpers) => boolean`, and may call `helpers.refuse(code, detail)` (`engine/types.ts:107`).
- **Engine edits reset every session**, and a few files are shared by almost everything. Both rules are in the earlier plan. The shared files this plan touches, in order:

| File | Order of edits |
| --- | --- |
| `server/sse.ts`, `server/http.ts` | the view seam (3.3) → live data routes (3.3) → identity expiry (3.4) → families stage 1 |
| `server/routing.ts` | output and body schemas (3.3) → `live` (3.3) → `allow` (3.4) → `input` (3.5) |
| `server/query-route.ts` | output schema (3.3) → the shared value and revision (3.3) → identity (3.4) |
| `engine/types.ts`, `engine/actor.ts` | identity in guard helpers (3.4), batched with any families engine work that is ready |

## Approach

### Before 3.3: two gates and one investigation

- **The proof.** The evidence service takes one resource end to end on 3.2 with its hand-built stream: a snapshot, a stream, a link to another service, and one command that answers with an operation resource. The operator UI and an agent both use it. It fixes the stream format and shows which of the later releases it actually asks for. Lanes A and B below do not wait for it; the public surface of lane C does.
- **The measurement.** The same service models each entity type as one app machine holding a map, and measures the cost per update at production size. The number decides where families sit (see *Families*).
- **The unkeyed list.** An unkeyed `each` with no item bindings re-renders whole when its items are not reference-equal (`arrayShallowEqual`, `server/recompute.ts:288`), and every action clones the context. Write the failing test first. If it holds, the fix is a 3.2.x patch.

### 3.3: live data routes

Three lanes. A and B share no files and run in parallel. C stacks on A.

**Lane A, the view seam (internal, no behaviour change).**
- `Connection` stops holding `renderState` and `route` and holds a view with three operations: whether it depends on a machine, its initial frames, and its frames for a change to a machine.
- The page view wraps `RenderState` and `recompute` unchanged. `RenderState` is not generalized.
- Exit: the suite passes untouched, and no export changes.

**Lane B, schemas at both ends of a route.**
- `defineDataRoute({ output })` takes a Standard Schema. It is the document a consumer's schema link can point at, and it types the stream.
- `defineApiRoute({ body })` takes a Standard Schema. A body that fails it is answered 422 with the refusal shape the event door already uses.
- Validation of `output` follows `events.schemas`: reported in dev, off under test, never blocking in production.

**Lane C, the stream.**
- `defineDataRoute({ live: true })`. The same URL answers a JSON `Accept` with the snapshot and `Accept: text/event-stream` with the snapshot followed by patches. Responses carry `Vary: Accept`.
- Frames: `event: snapshot` with the whole value, `event: patch` with a JSON Patch array (RFC 6902; `add`, `remove` and `replace` only). Each carries `id:` equal to the route's revision, which is also the snapshot's ETag.
- A reconnect whose `Last-Event-ID` equals the current revision gets no snapshot.
- An object is patched by key. An array is replaced whole.
- One view instance per route and params, shared by every connection on it: one handler run, one comparison and one serialized frame per change. It is created by the first subscriber and dropped with the last. The one-shot `GET` reads the same value.
- A consumer whose queue overflows has its backlog dropped and receives one fresh snapshot.
- First version: a live route reads app machines only and does not read claims. A live route that declares a session machine is a discovery error. Per-identity views arrive with 3.4.
- The handler is re-run when any declared machine changes, and its output is compared by value. Finer dependencies wait for families.
- No engine edit, so no session reset.

Example: `examples/live-poll` gains a live data route for the poll's tallies, read by a small script and by its page. Docs: a guide, the reference entry, and the stream format as its own reference page.

### 3.4: identity and access

- `identity(request)` in config resolves who is calling, per request, and is never persisted. It may return an expiry.
- Identity is readable in data routes, command routes, page routes and guard helpers. Reading it withdraws derived public caching, as a claims read does.
- `allow(identity, params)` on `defineRoute`, `defineDataRoute` and `defineApiRoute`. A refusal is answered 403 before the handler runs.
- A typed link helper builds the URL of a route from its params and returns nothing when that route's `allow` refuses, so a handler lists only what the caller can follow.
- A live view is shared per route, params and the identity fields its handler read. Sessions with the same role share one instance.
- A stream closes when its identity expires. The client reconnects, is authenticated again by whatever sits in front of the app, and the revision makes the reconnect cheap.
- One engine edit (identity in `GuardHelpers`), so one session reset, stated in the changeset.

Example: `examples/with-auth` moves a role check from its handlers to `allow` and reads identity in a guard.

### 3.5: actions

Starts only after the evidence service's own library has written actions into its envelope by hand on two services (see *Gates*).

- An action is a command route: its URL and method, its input schema and whether it is available.
- `defineApiRoute({ input: (state, identity) => schema })` lets the input schema depend on state and identity. The same schema is advertised and validates the request, so a guard no longer needs to read the payload to decide availability.
- A read that returns, for a set of command routes and an identity, each action's availability, its input schema and the refusal reason when it is unavailable.
- A guard that still reads the payload is evaluated with a probe event. If it touched the payload the action is reported as depending on input.
- In a live view, actions are computed per identity and apart from the shared data, so they do not change how views are shared. The shape of that overlay is the main design question for the 3.5 spec.
- The route manifest: every route with its pattern, kind, schemas and whether it is live, as a runtime read and as `stator routes --json`.

Example: `examples/stockroom` lists per-row actions from the read, and its page disables a button with the reason from the same check.

### Families

The spec stands as written, with one addition: a data route handler gets the family proxy, Stator records which instance addresses a run read, and fan-out for a changed instance reaches only the views that read it.

- Stage 0 (settlement) and stage 1 (instance addresses in the registries) run as their own track. Stage 1 widens fan-out, so it lands after lane A.
- Where it ships depends on the measurement. If one machine per entity type is affordable at production size, families follow 3.5 on their own evidence. If it is not, families stage 1 and the view dependency move ahead of 3.4.
- Settlement's engine edits share the 3.4 reset if they are ready, and otherwise take a reset of their own.

### Gates

| Gate | Before | Passes when |
| --- | --- | --- |
| The proof | lane C's public surface | one resource is used end to end by a UI and an agent, and the stream format survived it |
| Adoption of 3.3 | 3.4 starts | the evidence service has deleted its hand-built stream |
| The measurement | placing families | cost per update is known at production size |
| Hand-written actions | 3.5 starts | actions exist in the service's envelope on two services, and the read's return shape is copied from what they needed |

### Release mechanics

- One spec, one changeset and one worktree per lane, as for 3.1. PRs stay small and non-breaking.
- 3.3 is tried before it is stable through snapshot releases under the `next` tag, cut from lane C's branch (`changeset version --snapshot next`, then `changeset publish --tag next`). Pre mode is not used, so 3.2.x patches keep shipping from `main`.
- The stream format is frozen at 3.3.0. Until then it may change between snapshots.
- Example changes that use a new API land after that release is on npm, because `create-stator` fetches examples from `main` and pins the published version.
- The docs get a section for resources, apart from the page guides, so the path for a site with only pages reads as it does today.

## Out of scope

Decided with the direction, and each stays in a library:

- An envelope or media type for representations.
- Aggregating several services, or a gateway.
- A keyed collection or sync engine. A service whose data is not a machine wraps it in one, or waits for families.
- Integrations with identity providers. Stator offers the hook.
- An MCP server in core. A separate package can present the 3.5 read as tools.
- A public plug-in API for output formats. The view seam has two implementations and stays internal.

## Parked

| What | Trigger |
| --- | --- |
| `read`, `each` and `when` as holes in a JSON view, with a binding engine of their own | a measured aggregate view where re-running the handler is the cost |
| Keyed operations on arrays in the stream | a consumer that needs to keep array order under edits |
| One stream carrying several views | the browser's HTTP/1.1 connection limit observed in local dev |
| HTTP/2 served by Stator | an app exposed without a proxy |
| A client helper for the stream | a second consumer that rewrote the same thirty lines |
| A page's data as a JSON alternate, serialized from what the page reads | after 3.5, if agents browsing an app ask for it |

## Alternatives Considered

- **Generalize `RenderState` to cover JSON.** Rejected: most of it is HTML-only, every binding kind would become a union, and `recompute` would branch on output throughout its most tested path.
- **A select stage compared by identity**, to skip handlers cheaply. Rejected: actions clone the context.
- **A public keyed-source contract for data routes** in place of families. Not taken now: it is new public surface for one use case, and families satisfy the same need with evidence of their own. Reconsidered only if the measurement fails and families cannot move up.
- **Pre mode for 3.3.** Rejected: it blocks patch releases while it is on.
- **Actions derived from a machine's event table.** Replaced by anchoring on command routes, which also covers commands that no machine backs.

## Open Questions

- **Is `live` stable at 3.3.0, or marked as a preview for one minor?** Leaning stable, with the snapshot releases doing the proving.
- **The default revision** when a live route declares none: a hash of the serialized value, or required.
- **Session machines in a live view.** Refused in 3.3. Whether 3.4 allows them per connection, or never.
- **The actions overlay.** How per-identity actions reach a shared view's consumers: a second frame type, a reserved path, or a separate route.
- **`allow` and params.** Whether the manifest can be filtered per identity when a route's check needs params.
- **Do existing guards tolerate a probe event**, and how many read the payload.

## Implementation Notes

Not started. Written 2026-12-16 from the direction discussion; the code references were read at 3.2.1.
