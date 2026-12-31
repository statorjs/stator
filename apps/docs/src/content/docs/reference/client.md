---
title: "client"
description: "Island authoring: StatorElement, use, the terse machine sugar, bind, and typed dispatch."
sidebar:
  order: 5
---

`@statorjs/stator/client` is the browser-safe surface a `.stator` `<script>` island compiles against — and the symbols you reference directly inside one.

## StatorElement

```ts
class StatorElement extends HTMLElement {
  static attrs?: Record<string, (raw: string) => unknown>  // declared attribute surface
  get attrs(): Record<string, unknown>   // typed, coerced attribute reads
  attr<T>(name: string, coerce?: (raw: string) => T): T | undefined
  get refs(): Record<string, HTMLElement> // ref:-marked elements, by data-ref
  protected setup(): void                 // compiler-generated wiring runs here
  protected track(dispose: () => void): void
}
```

The base class for a client island. Declare attributes with `static attrs = { unitPrice: Number, selected: Boolean }`; `this.attrs.unitPrice` then reads the kebab-case DOM attribute (`unit-price`) and coerces it — `Boolean` is a presence flag. `attr()` is the raw escape hatch for dynamic or undeclared attributes; `refs` resolves `ref:`-marked elements lazily.

Element lifetime owns actor lifetime: on connect, actors created via `use()` are seeded and started and `setup()` runs; on disconnect, tracked disposers run and actors stop. Full-page navigation therefore resets client state — the intended default for ephemeral UI.

## use

```ts
function use(
  def: MachineDef,
  seed?: Record<string, unknown> | (() => Record<string, unknown>),
): ClientInstance
```

Instantiates a client machine as a class field (`qty = use(Qty)`), owned by the element's lifecycle. The returned `ClientInstance<D>` exposes every selector and context key as a live **typed** property (read through the actor's current snapshot on each access) plus `send(event)` typed against the machine's event union — `qty.count` is a `number`, a typo'd property is a compile error, and on a data-only machine (no `on` map) `send` itself is a compile error. Events whose payload is just `{ type }` may be sent as a bare string (`send('TOGGLE')`); an event with required payload fields must be sent as an object. `send` returns the engine's `SendResult`, `{ committed, refusal? }`: whether a transition fired and, when none did, the refusal a guard gave with `refuse()` (a machine from `defineMachine` can call it; `machine()` guards have no `refuse`).

The optional seed sets initial context. A plain object applies eagerly; pass a **thunk** — `use(Qty, () => ({ max: this.attrs.max }))` — when the seed reads `this.attrs`, because attributes aren't available during construction (the custom-element upgrade-timing rule). The thunk is deferred to connect.

## machine

```ts
// Data-only: nothing to send — `send` is a compile error by construction.
function machine<C>(context: C): MachineDef<C, never, 'active'>

// Derived union: event NAMES come from the `on` keys (a `send` typo is a
// compile error), payloads stay structurally open.
function machine<C, O, S>(context: C, behavior: { name?; on: O; select?: S }): MachineDef<C, DerivedEvents<O>, 'active', S>

// Declared union: full payload typing — each handler sees its event narrowed.
function machine<C, E, S>(context: C, behavior: { name?; events: E; on?; select?: S }): MachineDef<C, E, 'active', S>

// behavior:
{
  name?: string                          // label only; defaults to "ClientMachine"
  events?: E                             // type-only phantom: `events: {} as MyEvents`
  on?: Record<string, Transition>        // bare fn = action; object = { when?, do?, emit? }
  select?: Record<string, (ctx: C) => unknown>  // exposed as typed instance properties
}
```

Terse sugar for component-local state — desugars to a single-state `defineMachine`. Context and behavior are separate arguments so the context infers first and types every handler and selector. The three typing tiers are the client half of typed events (see the [client components guide](/guides/client-components/)):

```ts
const Counter = machine(
  { count: 1 },
  {
    on: { INC: (s) => s.count++ },       // s.count: number
    select: { atMax: (s) => s.count >= 99 },
  },
)
```

Reach for it when a full state chart is ceremony; graduate to `defineMachine` when you need real states.

## bind

```ts
function bind(deps: ClientInstanceBase[], compute: () => unknown, apply: (value) => void): () => void
function effect(deps: ClientInstanceBase[], fn: () => void): () => void
```

The one client binding mechanism — the client mirror of the server's recompute loop. `bind` subscribes to the dep actors and, on any change, re-evaluates `compute`, diffs against the last value with `Object.is`, and calls `apply` only when it changed. The compiler emits one `bind()` per client-machine `read()`; you rarely write it by hand. `effect` is the imperative escape hatch: run `fn` now and on every dep change, no diffing — `fn` owns its own DOM writes. Both return a disposer.

## dispatch

```ts
function dispatch<D extends MachineDef>(machine: D | MachineAt<D>, event: BrowserEventOf<D>): Promise<DispatchResult<RefusalOf<D>>>
// DispatchResult<Code>:
//   | { ok: true; committed: true; patchCount: number }
//   | { ok: true; committed: false; patchCount: number; refusal?: Refusal<Code> }
//   | { ok: false; committed: false; patchCount: 0; error: DispatchError }
// DispatchError: { phase: 'network' | 'timeout' | 'http'; status?: number; message?: string }
```

The one visible boundary crossing from an island: commits an event to a **server** machine by POSTing `{ machine: machine.name, event }` to `/__events`, then applies the returned patches and directives to the DOM. Addressed by the imported machine def, not a magic string — the compiler turns a server-machine import into a `{ name }` stub, and the event type-checks against that machine's event union. One instance of a machine with a key is `dispatch(Machine.at(key), event)`: the key is sent as written, the server reads it through the machine's schema, and the event is taken only for an instance the page the island is on named. A shared machine takes the event only from a session its `access` rule lets in, and one with no `access` rule takes none from a browser, which is a type error at the call. An island runs in the browser, so nothing it checks before it dispatches protects anything: the machine's `access` rule, its `serverOnly` events and its guards on the server are what decide. The result separates three facts: `ok` (the server processed the event and answered), `committed` (the event actually transitioned a machine — a guard-dropped event is `ok && !committed`), and `patchCount` (patches applied to *this* page; a committed event may patch zero slots here if the touched machines aren't bound on the current route). Buttons that announce success should look at `committed`. An answer that did not commit carries `refusal` when the machine's guard gave a reason with `refuse()` (the server answers 422): `{ code, message?, issues? }`, where each issue is `{ path, message }`. A bare `committed: false` (a guard that returned `false`, or an event the current state does not handle) has no `refusal`. `refusal` exists only with `ok: true` and `committed: false`, so the branch `if (!result.ok) … else if (result.committed) … else …` finds it in the last arm. `refusal.code` is typed by the machine's [`refusals`](/reference/machine/#refusing-with-a-reason) vocabulary, so a comparison against a code the machine does not declare is a compile error; it is `string` for a machine that declares none. `Refusal`, `RefusalIssue` and `RefusalOf` are exported as types. `dispatch()` never rejects, even when a patch or directive in the response throws while it is applied. Failures resolve rather than throw: `ok` is false and `error.phase` says what happened (the type is a union on `ok`, so `error` is defined inside `if (!result.ok)` with no further check) — `network` (the request never completed), `timeout` (it exceeded the 10-second deadline), or `http` (the server answered non-2xx, with `status`, or sent a 2xx whose body is not a JSON object). For `http`, `error.message` carries the server's `error` sentence when the response body was JSON with one, such as `event type "CHARGE_OK" is server-only` on a 403 or `event body exceeds 65536 bytes` on a 413; it is absent for a body that is not JSON (a 500's text, a proxy's error page), and it is `malformed response body` for an unreadable 2xx. That last case is the one failure where the event may have committed: the server answered 2xx and something between it and the page (a proxy, an injected script) replaced the body. Treat it as unknown, not as "nothing happened", before sending the same thing again. Every failure also fires the `stator:dispatch-error` window event described below.

## Runtime signals

The page runtime marks in-flight and connection state on the DOM so plain CSS can react, and mirrors both as `stator:*` window events for code.

**`data-stator-pending`** — set on the element whose event POST is in flight (the `data-event-*` element, or the form for `data-event-submit` and enhanced submits), removed when the response is applied or the request fails. Rapid repeat dispatches keep it until the last one settles.

```css
button[data-stator-pending] { opacity: 0.6; pointer-events: none; }
```

**`data-stator-connection`** — set on `<html>` for routes with `live: true`, one of `connected`, `disconnected`, `stale` (the half-open-channel watchdog fired), or `idle` (the page released the channel on purpose — see below). Absent on non-live routes.

```css
html[data-stator-connection="disconnected"] .offline-banner { display: block; }
```

Hang fault affordances off `disconnected` and `stale` only. `idle` is a deliberate release, not a problem, and styling it like an outage means a banner on every tab switch.

**Proactive release** — a live page hands its connection back when nobody is watching it: 30 seconds after the tab is hidden, immediately on `pagehide` (including a bfcache eviction), and immediately on `freeze`. It reconnects when the tab becomes visible again, on a bfcache restore, and on `resume`. This matters because a browser never reclaims these sockets on its own, and the HTTP/1.1 pool (6 per origin in Chrome) is shared across every tab in the profile — enough idle tabs and *every* request to the origin blocks, not just the live ones. Releasing is safe because reconnect is a full resync; see the [realtime guide](/guides/realtime-sse/).

**Window events** — `stator:dispatch-refused` fires once per answered dispatch that did not commit, from a template send or an island `dispatch()`, with `{ machine, event, refusal?, timestamp }`; `refusal` is present when the guard gave a reason and absent for a bare `committed: false`. A refusal never fires `stator:dispatch-error`, which stays for requests that failed or answers that did not arrive. Both events fire from the element that sent the event (the `data-event-*` element, or the form for `data-event-submit` and enhanced submits) and bubble, so a listener on any ancestor handles the failures inside it and `stopPropagation()` there keeps one from a page-level listener; a listener on `window` receives them by bubbling, with `event.target` set to that element. An element removed while its POST was in flight, and an island `dispatch()`, which has no element, fire them on `window`. `stator:dispatch-error` fires once per failed dispatch with `{ machine?, event?, phase, status?, message?, timestamp }` (`machine` is absent for enhanced form submits; `message` is the server's JSON `error` string, as on `DispatchResult.error`, and an enhanced submit to an API route reads it the same way), `stator:connection-state` fires on every connection transition with `{ state, timestamp }`, and `stator:live-message` fires for every envelope arriving on the live channel with `{ envelope, timestamp }` — the raw wire payload, before the runtime interprets it, for inspectors and devtools. `stator:patch-error` fires when a patch throws while it is being applied, with `{ patch, error, timestamp }`; the patch is skipped, the rest of its batch still applies, and the response's directives still run. It means the page no longer matches the server in that spot: on a live route the next reconnect's sync converges it, and on any other route a reload does. `stator:event-sent` (`{ machine, event, routeKey, timestamp }`) and `stator:patches-received` (`{ patches, source, durationMs, timestamp }`) fire for island `dispatch()` calls as well as template sends, so the dev inspector lists both. Event POSTs are aborted after a 10-second deadline, so a dead-slow connection surfaces as `timeout` instead of hanging on the browser's own limits.

**Retries** — machine-event POSTs carry a per-dispatch idempotency key and retry network and timeout failures twice (300ms then 1s backoff) before giving up. The server replays a duplicate's original response instead of re-applying it, so a retry after a lost response can't double-commit. Non-2xx responses never retry — the server answered — and their body is read rather than discarded. Enhanced form submits go to arbitrary handlers, so they get the timeout but no automatic retry.

## Lower-level exports

- `defineElement(UserClass, tag)` — registers an island class against its custom-element tag; the compiler emits this call.
- `ClientInstance` — the reactive handle `use()` returns; `ClientInstanceBase` — the untyped base `bind`/`effect` accept as deps.
- `ClientBehavior<C>` — the `machine()` behavior shape (`name` / `events` / `on` / `select`).
- `AttrsOf` — the typed `attrs` an island's `static attrs` declaration gives.
- `bindSlot(root, marker, deps, compute)` — text-slot binding a client-machine `read()` in text position lowers to; finds every `<!--sN-->` marker under `root` and binds a materialized text node per occurrence.
- `attrValue` / `setAttr` — the shared attribute-value contract the generated attribute writers use.
- `DispatchResult` / `DispatchError` — the result and error shapes `dispatch` resolves with.
