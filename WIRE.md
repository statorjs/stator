# Wire Protocol

The contract between the stator server and any client (the bundled runtime, future SSE consumers, third-party tools). Authoritative — server emitters and client appliers must agree exactly on the shapes documented here.

## Session

Sessions are identified by an HTTP-only cookie.

| | |
|---|---|
| **Name** | `stator_sid` |
| **Value** | UUIDv4 |
| **Flags** | `httpOnly`, `sameSite=Lax`, `path=/` |
| **Lifetime** | Browser-session (no `maxAge` / `expires`) |
| **Set by** | Server, on the first GET that arrives without one |

The cookie is the only state the client carries. All session-scoped machine state is held server-side in the `Store`, keyed by the cookie's sid.

## Initial render (GET)

```
GET /<route-path>
Cookie: stator_sid=<sid>          ; optional, server sets if absent
```

Response: HTML document containing:
- Slot markers — `<span data-slot="<slot-id>">…</span>` for text positions and for `each`/`when`/`match` body containers.
- Element identifiers — `data-stator-id="<element-id>"` on any element that owns an attribute binding or an event handler.
- The client runtime bundled at `/static/client.js`. It is served `Cache-Control: no-cache` with a strong `ETag` of its content, so each page load revalidates it and gets a bodyless `304` until a deploy changes the script.
- `<meta name="stator-layout" content="<8 hex chars>">` when the page has root-scope bindings: a fingerprint of them (see "Layout handshake").
- `<meta name="stator-pattern" content="<route pattern>">` when the page was rendered by a route other than the first one matching its path (see "Route pattern").

The server discards the slot map after the response. State for patching on subsequent POSTs is reconstructed by re-rendering against current machine state inside the POST handler.

## Event POST

```
POST /__events
Content-Type: application/json
Cookie: stator_sid=<sid>          ; required
X-Stator-Route: GET <url-path>    ; required — identifies the client's current route so the server knows which machines to hydrate and which template to render for patches
X-Stator-Layout: <fingerprint>    ; optional — the page's `stator-layout` meta, see "Layout handshake"
X-Stator-Pattern: <route pattern> ; optional — the page's `stator-pattern` meta, see "Route pattern"
```

Body:

```json
{
  "machine": "CartMachine",
  "event": { "type": "ADD_ITEM", "productId": "p1" },
  "eventId": "9f1b…"
}
```

Validation: `machine` must be a string referring to a discovered machine; `event.type` must be a string. Extra fields on `event` are passed through, unless the machine declares its events with a schema map (`events({...})`): then the payload is checked against the event's schema and the machine receives the schema's output, so a field the schema does not declare does not reach it. `eventId` is an optional client-generated idempotency key (string, 1–128 chars) — additive per the "ignore unknown" rule; omitting it restores pre-key behavior.

Success response: `200 OK` with the envelope `{ "patches": [...], "directives": [...], "committed": <boolean> }`, patches per the shape below. `committed` says whether the event transitioned the target machine. A `committed: false` with no reason (the current state does not handle the event, or a guard returned `false`) is still a `200`.

**Refusal.** When the target machine's guard refused with a reason (`helpers.refuse(code, { message?, issues? })`) and no candidate passed, the response is `422 Unprocessable Content` with the same envelope plus `refusal`:

```json
{
  "patches": [],
  "directives": [],
  "committed": false,
  "refusal": {
    "code": "duplicate",
    "source": "guard",
    "issues": [{ "path": ["email"], "message": "That email is already on the roster." }]
  }
}
```

`code` is a string from the machine's own vocabulary; `source` says what refused, `"guard"` here; `message` (a sentence) and `issues` (each `{ path: (string | number)[], message }`, an empty path meaning the whole event) are optional. `patches` is always empty on a 422, since nothing committed; the field stays so one parser reads both statuses. A 422 always has a `refusal` and a 200 never does. Only the origin machine's reason is reported: a subscriber that refuses an emit delivered to it is not the caller's business. A refusal is never sent on SSE frames, and a request gets one only after every admission check below has passed, so it is not a way to learn which machines or events exist. A client tells a refusal from any other 422 (an app middleware's own, a proxy's error page) by the body: a `refusal` object with a string `code`.

**Schema refusal.** When the machine declares a schema for the event and the payload fails it, the response is the same `422` envelope with `refusal: { "code": "invalid", "source": "schema", "issues": [...] }`: one issue per problem the validator reported, at most 32. The machine is not sent the event. `source` is what tells this from a guard that chose the code `invalid` itself. The check runs after every admission check below and before the session is locked, so nothing is recorded for it under an `eventId`: a retry is checked again and gets the same answer.

**Idempotent replay.** When an `eventId` is present, the server caches the serialized response body per `(session, eventId)` (last 32 per session, in-process — single-replica is a 1.0 constraint) and answers a duplicate POST with the cached body and its status verbatim (a refusal replays as a `422`, without asking the guard again): no re-apply, no fan-out, no effects. That's what makes a client retry safe after a *lost response* — the commit happened once, and the retry just recovers its patches. Positional keyed-list ops (`insert`/`remove`/`move`) are why replay-not-reprocess is load-bearing. Clients retry only network failures and timeouts, with backoff, reusing the same `eventId`; a non-2xx response is never retried — the server saw the event and answered.

Two body shapes exist and the status says which: an envelope (the machine was asked) or `{ "error": "<sentence>" }` (the request was turned away before any machine saw it). The client reads the error sentence and hands it to app code as `DispatchError.message`; a `400` for a body that fails to parse also carries `detail`, which is for the console and is not passed on.

| Case | Status | Body |
|---|---|---|
| Committed | `200` | envelope, `committed: true` |
| Not handled in the current state, or a guard returned `false` without `refuse()` | `200` | envelope, `committed: false`, no `refusal` |
| The page's middleware would redirect this caller | `200` | envelope, `committed: false`, a `navigate` directive |
| A guard called `refuse()` and no candidate passed | `422` | envelope, `committed: false`, `refusal` with `source: "guard"` |
| The payload fails the schema the machine declares for the event | `422` | envelope, `committed: false`, `refusal` with `code: "invalid"`, `source: "schema"` |
| Missing `X-Stator-Route` header, malformed route key, body is not JSON or is not a well-formed envelope (with `detail`, a sentence naming the field), an `@`-reserved event type, or an event type no part of the machine's chart handles | `400` | `{ error }` |
| Unknown route key, a route key naming a data route, or unknown machine name | `404` | `{ error }` |
| An app machine posted to directly, a `serverOnly` event, or an event the route does not offer (`events.gate: 'enforce'`) | `403` | `{ error }` |
| The route's middleware refuses this caller | the middleware's status when it is 4xx or 5xx, else `403` | `{ error: 'not admitted to this route' }` |
| Event body larger than `events.maxBytes` | `413` | `{ error }` |
| Cross-site write (checked before routing) | `403` | `{ error: 'cross-site request blocked' }` |
| A guard, action or render threw | `500` | not JSON |

The client treats every `{ error }` row, the `500`, a `422` with no `refusal`, and a `2xx` whose body is not a JSON object as a failed request. A middleware that would redirect the caller is not an error.

## Patches

A patch is a discriminated record with two orthogonal dimensions:

- **`target`** — what part of the DOM is being updated. Two kinds:
  - `{ kind: "slot", id: "<slot-id>" }` addresses a `<… data-slot="<slot-id>">` element.
  - `{ kind: "element", id: "<element-id>" }` addresses a `<… data-stator-id="<element-id>">` element.
- **`op`** — what to do at that target. Currently `text`, `html`, `attr`. The set is closed-extensible: future ops are reserved (see below) but undefined ops should be ignored by the client with a `console.error`, never crash.

### Implemented ops

```ts
type Patch =
  | { target: { kind: "slot"; id: string };    op: "text"; value: string }
  | { target: { kind: "slot"; id: string };    op: "html"; value: string }
  | { target: { kind: "element"; id: string }; op: "attr"; name: string; value: string | null }
  | { target: { kind: "slot"; id: string };    op: "insert"; index: number; before: string | null; value: string }
  | { target: { kind: "slot"; id: string };    op: "remove"; index: number; key: string }
  | { target: { kind: "slot"; id: string };    op: "move"; from: number; to: number; key: string }
```

Semantics:

- **`text` on slot** — replace the slot element's `textContent`.
- **`html` on slot** — replace the slot element's `innerHTML`. Used for unkeyed `each` list re-renders and `when`/`match` branch swaps. The new HTML may itself contain slot markers + element ids; those become the new live targets after application.
- **`attr` on element** — `setAttribute(name, value)` on the element; **`value: null` removes the attribute** (`removeAttribute`). Null-removal is how boolean attributes (`disabled`, `checked`, `open`, `inert`, …) toggle by presence: server-side, an attr binding whose read() yields `false`/`null`/`undefined` renders the attribute absent and patches `null`; `true` renders present-and-empty (`disabled=""`) and patches `''`. Caveat: `checked`/`value`/`selected` as *attributes* set defaults only — a user-dirtied form control ignores them, which is the intended pre-fill semantics: the control owns its draft; commits are typed events (the forms pattern).
- **`insert` / `remove` / `move` on slot** — keyed-list ops, emitted by `each(items, fn, { key })`. They address the slot element's **element children by index** and apply **sequentially**: each op's indices refer to the DOM state after every preceding op in the batch (the server emits them from a replay simulation, so a batch is deterministic). `insert` parses `value` and inserts it before the child at `index` (append when `index` equals the child count); `remove` deletes the child at `index`; `move` detaches the child at `from` and re-inserts it so it lands at `to`. Because addressing is by element-child index, a keyed item must render exactly one root element — the server enforces this at render.

**Key check.** An index is only right while the page shows the rows the server diffed from. A page that is not live hears nothing between its own events, so a second tab on the same session, or another visitor's change to shared state, can leave it behind the server. Every keyed row's root element therefore carries its key token in `data-stator-key`, and every op names a row by that token: `remove` and `move` carry the `key` of the row they act on, and `insert` carries `before`, the key of the row it lands in front of (`null` when it appends). Before applying an op the client compares that token with the row at the op's index (`index` for `insert` and `remove`, `from` for `move`). On a mismatch it applies nothing further from the batch, fires `stator:patch-diverged` on `window` with `{ patch, timestamp }`, and reloads the page. The event has already committed, so the reloaded page shows its result.

Keyed lists exist to preserve identity: a retained row is *never* re-rendered by these ops (focus, selection, and CSS transitions survive reorders). Content inside retained rows updates through the rows' own nested slot bindings, whose slot ids are derived from the item's **key**, not its position (`s0:k<token>:s1`), so they stay addressable wherever the row moves.

### Reserved ops (not yet emitted)

The wire shape must allow these without rev-bumping. Server emitters that don't produce them yet, and clients that don't apply them yet, are free to ignore — but the shape is locked.

| Op | Target | Purpose |
|---|---|---|
| `attr-add` | element | Per-class / per-style toggles for finer-grained class:list updates |
| `prop` | element | IDL property writes that don't have an attribute equivalent (e.g. `input.value` once it's been user-edited) |

## Patch ordering and scope subsumption

Patches in a single response form a logical batch. The client applies them sequentially in array order. Two rules govern what the server may emit:

### 1. Scope subsumption

When a list (`each`) or branch (`when`/`match`) body is replaced via an `html` op on slot `sN`, the new HTML already contains the fresh values of every binding inside that scope. The server **must not** also emit text or attr patches whose source slot is a descendant of `sN` (i.e. whose slot id starts with `sN:`).

The same rule applies to keyed removals: when a keyed row is dropped via a `remove` op, patches sourced from slots inside that row's key scope (`sN:k<token>:…`) must not be emitted — their targets are deleted by the remove.

This is a wire-correctness rule, not an optimization. A stale descendant patch emitted after a scope replacement either no-ops (the slot id no longer exists) or, worse, targets an unrelated element due to id reuse, producing incorrect DOM state.

The server enforces this in `recompute.ts` via an explicit subsumption pass.

### 2. Ordering within a batch

The current server emits patches in slot-discovery order, which is parent-first per the slot allocation scheme (`each`'s slot is allocated before its body's nested reads). Combined with scope subsumption, this means an `html` patch on `sN` is always emitted before any sibling patch — and any descendants of `sN` are dropped before they would have been emitted.

Clients must not assume any specific ordering between *unrelated* patches in the batch; the only guarantee is that scope-subsumption holds.

## Slot and element id scheme

Slot ids are scoped path strings. The root scope generates `s0`, `s1`, etc. Inside an unkeyed `each(items, …)` iteration, a child scope is pushed and slot ids become `<list-slot-id>:i<iteration-index>:s0`, `s1`, etc. Nested lists nest further: `s0:i0:s2:i1:s0`.

Inside a **keyed** `each(items, fn, { key })` iteration the scope is derived from the item's key instead of its position: `<list-slot-id>:k<token>:s0`, where `<token>` is the key encoded to the slot-id-safe charset `[A-Za-z0-9-]` (other characters become `_<codepoint-hex>`; the encoding is injective). Key-derived scopes are what let a patch address "the row for p1, wherever it is now" after reorders.

This scheme makes scope-descendant tests cheap (`startsWith(scope + ":")`) and gives every binding a stable identity for the duration of a render.

Element ids are flat sequential identifiers (`e0`, `e1`, …) allocated on demand by the parser when an element acquires an attribute binding, a directive, or an event handler. Element ids do not encode scope — descendancy of an element-targeted patch is determined via the *binding's* slot id, which the server tracks internally during recompute.

## The SSE push channel

Routes declared `live: true` open `GET /__sse?route=<route-key>`. The framing is standard event-stream `data:` lines; each frame's payload is the same envelope a POST response carries — `{ patches: [...] }` (and optionally `directives`; POST responses additionally carry `committed: boolean`, whether the event transitioned any machine — a guard-dropped event is HTTP 200 with `committed: false`, unless the guard gave a reason, which is a 422 with `refusal`). A POST response can also carry no patches at all: when the page's own live channel already has writes queued for it, the diff is queued behind them and arrives over the stream instead, so the two channels cannot reorder a positional list op. Patches are diffed per connection against that connection's own binding baseline, so successive pushes are deltas, not resets. On connect, the server first pushes an **initial sync** — every binding's current value (keyed lists as one wholesale `html` reset) — so a page that missed changes between render and connect converges; clients apply it like any other frame. The initial sync is also the whole reconnect story: a dropped or watchdog-stale channel reopens (browser auto-reconnect or a client rebuild) and the fresh connection's sync converges the DOM in place — frames are unsequenced and individually unreplayable, and directives missed during an outage are gone. The server also sends an observable ping frame (`{"ping":true}`) every 25s; a visible page that misses two pings closes the half-open channel and reconnects. Comment frames (`: open`, `: keep-alive`) hold the connection through proxies; clients ignore them per the SSE spec.

### Message order

A live page is patched over two sockets: its event stream, and the answers to its own dispatches. The server diffs both against the connection's one baseline, in one order, and a browser can receive them in another. An effect that finishes quickly is the usual case: the event's own patch travels in the `/__events` answer, the effect's patch follows on the stream under a few milliseconds later, and the page can be handed the second first.

So every message that belongs to a live connection says where it falls:

```json
{ "patches": [...], "stream": "3f9a1c2e", "seq": 4 }
```

- `stream` names one live connection. A reconnect is a new connection with a new name.
- `seq` counts that connection's messages from 0. Message 0 is the connection's opening message. It carries the initial sync when there is one, and is sent with no `patches` when there is not, so a page always learns which connection it is on.
- The stream's patch messages take the numbers after it.
- When a page's own dispatch is answered in the POST response and not on its stream (see above), that response takes the number the stream's message would have had and carries the same `stream` and `seq`. A replayed response (same `eventId`) carries the same pair.

Both fields are absent from everything else: heartbeats, the build and layout handshake frames, dev signals, API-route answers, and the `/__events` answer to a page with no live connection or whose patches were queued on its stream.

A client applies a stream's messages in `seq` order and holds one that arrives early. The bundled runtime follows these rules:

- A message with no `stream` is applied at once.
- A stream message that names a stream the page is not on starts that stream. Messages still held for the previous one are dropped, and so is any answer that names it later: the new connection's opening message already brought the page to the server's values.
- An answer that names a stream the page has not seen yet is held until that stream's opening message arrives.
- A message whose `seq` has already been applied is dropped.
- A message held for 5 s is not going to get its turn, because one before it was lost. What is held is dropped and the event stream is reconnected, which resyncs the page.

`dispatch()` and a template send resolve once the answer has been applied at its place, or dropped.

### Build handshake

A live page echoes the build it was rendered against (`<meta name="stator-build">`) as `&build=<id>` on the connect URL. When the server is running a different build it answers with one frame and ends the stream, with no initial sync:

```json
{ "directives": [{ "type": "reload", "reason": "build", "build": "<the server's build id>" }] }
```

`reason` (`"build"` or `"layout"`) and the matching `build` or `layout` value are optional fields of the `reload` directive. A `reload` that carries a `reason` is a remedy that can fail to take: a cache may hand the same page back. The bundled runtime reloads at once the first time; when the reloaded page is answered with the same `reason` and value again it closes the channel, reports `stale`, and waits 5 s, then 15 s, 30 s and 60 s between further reloads. A `reload` with no `reason` is always immediate. A client that does not know these fields ignores them and reloads.

### Layout handshake

Root-scope slot and element ids are positional, so patches computed from one render apply only to a page whose root-scope bindings sit at the same ids. A page with root-scope bindings carries a fingerprint of them in `<meta name="stator-layout">`: a hash over each root-scope binding's slot id, kind, machine, selector source and, for an attribute binding, element id and attribute name. Bindings inside a `when`/`match` arm, a list row or a `defer` slot are not part of it.

The client echoes the fingerprint as `&layout=<fp>` on the `/__sse` connect URL and as `X-Stator-Layout` on `POST /__events`. The server compares it with the fingerprint of the render it is about to patch from:

- `/__sse`: on a mismatch the server writes one frame and ends the stream. There is no initial sync and the connection is not registered.
- `/__events`: on a mismatch the event is processed and persisted as usual, and the response carries `patches: []` and the directive. The replay cache stores that response like any other.

```json
{ "directives": [{ "type": "reload", "reason": "layout", "layout": "<the server's fingerprint>" }] }
```

`layout` is the fingerprint the server expected, or `""` when its render has no root-scope bindings. The bundled runtime guards this reload exactly as it does a build reload, and forgets the attempt when the reloaded page carries the layout the server asked for. A request that carries no fingerprint is never compared.

### Route pattern

A page GET tries every route that can serve its path: when the first match answers 404 the request falls through to a catch-all. A page rendered by such a later route carries that route's pattern in `<meta name="stator-pattern">` (for example `/posts/*rest`). A page rendered by its first match carries none.

The client echoes the pattern as `&pattern=<pattern>` on the `/__sse` connect URL and as `X-Stator-Pattern` on `POST /__events`. The server then renders, patches and gates events from that route instead of the first match. Without a pattern it uses the first match.

A pattern that is not one of the path's GET candidates (the route was removed or renamed) is answered with a layout reload whose `layout` is `"pattern"`, a value no page fingerprint equals, so the attempt is forgotten only by a healthy live frame. On `/__sse` that is the only frame and the stream ends. On `/__events` the event is not dispatched and the response is `{ "patches": [], "directives": [<the reload>], "committed": false }`.

## What's not in the wire protocol (yet)

- **Multi-event POSTs** — currently one event per POST. Batching is 1.x if needed.
- **Versioning** — the shape is unversioned; additive changes (new ops, new target kinds) are forward-compatible per the "ignore unknown" client rule.
- **Durable / multi-replica idempotency** — the `eventId` replay cache is in-process and non-durable; a restart forgets it. Backplane-backed dedupe rides the 1.x Redis fan-out work.
- **Missed-push replay** — there are no sequence numbers on SSE frames; a reconnect converges via the initial sync, never by replaying individual missed frames.

## Implementation references

- Wire types + client appliers: `packages/stator/src/wire/`
- Server emitter: `packages/stator/src/server/recompute.ts`
- SSE fan-out: `packages/stator/src/server/sse.ts`
- Slot id allocation: `packages/stator/src/server/render-context.ts`
- Element id allocation: `packages/stator/src/template/parser.ts`
