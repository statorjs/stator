---
title: State machines
description: "How Stator machines work: context, events, transitions, selectors, and capabilities."
sidebar:
  order: 1
---

A machine is the unit of state in Stator. This page explains what's inside one and why the model is shaped the way it is. For building one step by step, see the [tutorial](/tutorial/02-your-first-machine/).

## Machines are the canonical state

Most frameworks treat "state machines" as a library you reach into from inside a component tree. Stator inverts that: the machine *is* the canonical state, and everything else — templates, the DOM, the wire — derives from it. There is no second copy of a fact to keep in sync. This inversion is what makes the rest of the framework's guarantees possible: if the machine is the only source of truth, the server can always compute exactly what a change affects.

## Definition, actor, instance

Three words recur throughout these docs, one per level of a machine's life:

- **Definition** — what `defineMachine` returns and what you import: the inert blueprint (`MachineDef`). Definitions are how machines are *addressed* — `dispatch(CartMachine, …)`, `Stator.machines([CartMachine])` — and how their types travel (`EventOf`, `InstanceOf`).
- **Actor** — a *running* machine: the engine object that holds a live snapshot and applies transitions. On the server, actors are per-request and transient — created, run, persisted, disposed (see [Sessions and state](/concepts/sessions-and-state/)). In a client island, one actor lives as long as its element. The only place you handle an actor directly is a [unit test](/guides/testing/), via `createActor`.
- **Instance** — the typed handle your code actually holds: every selector as a live property, plus `send()`. `Stator.machines` hands a route instances; `use()` hands an island a client instance; `InstanceOf<typeof CartMachine>` is its type. An instance wraps an actor; you never reach the actor through it.

When these docs say *instance*, they mean the thing your code holds. *Actor* appears only when the engine's runtime is the subject.

## defineMachine anatomy

`defineMachine` takes a single config object and returns a definition. The definition is a value you import where you use it — its presence in a `.stator` frontmatter or `<script>` is what decides where it runs.

```ts
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: CartEvents,
  context: { items: [] },
  initial: 'idle',
  states: { idle: { on: { /* … */ } } },
  selectors: { /* … */ },
})
```

The whole shape is declarative and statically analyzable — there's no imperative setup step, which is what lets the compiler reason about a machine and the engine serialize it.

### context

`context` is the machine's data — its initial value defines the shape. Each actor gets its own clone; transitions mutate a draft, and the engine clones-and-commits so you write plain mutations without sharing state between actors.

### states + initial

`states` is the state graph and `initial` names the entry state. The state path is **flat** (depth-1): a machine is in exactly one named state, and transitions move between them. On a machine with a key, a state can be `final: true`, which finishes the instance that enters it: its saved snapshot is deleted and the next reach of that key starts a new instance.

:::note[Extension point]
Nested and parallel statecharts (and history/invoke) are not shipped. The state model is deliberately built so they can layer in later without changing the surface — flat today, extensible tomorrow.
:::

### Machine-level on:

A top-level `on:` declares handlers that apply in ANY state, consulted only when the current state doesn't declare the event — a state-scoped handler always wins. It's the home for a completion event whose handling must not depend on an unrelated machine-wide state: a per-record save settling while the machine is busy reloading a collection would otherwise be silently dropped.

```ts
defineMachine({
  // …
  states: { loading: { /* … */ }, ready: { /* … */ } },
  on: {
    SAVE_SETTLED: (ctx, ev) => {
      ctx.saves[ev.id] = ev.result
    },
  },
})
```

## Typed events and transitions

You declare a machine's events as a map, keyed by event type, with [`events()`](/reference/machine/#declaring-events):

```ts
const CartEvents = events({
  ADD_ITEM: v.object({ productId: v.string() }),   // a payload, with its schema
  CLEAR: null,                                     // no payload
  PRICED: serverOnly<{ total: number }>(),         // raised by server code, never by a browser
})

// in the config:
events: CartEvents,
```

`events` and `serverOnly` are imported from `@statorjs/stator/machine`, beside `defineMachine`. The map is both the type and the check. A machine handles only the events it declares, and an event marked `serverOnly` is refused when a browser sends it. The machine's event union is inferred from it, and where an event arrives from outside (a page, an island, an API route) its payload is checked against the schema before the machine sees it. The schemas are any [Standard Schema](https://standardschema.dev) validator's; these are Valibot's. From there, every transition narrows per event:

```ts
on: {
  ADD_ITEM: [
    {
      when: (ctx, ev) => !ctx.items.some((i) => i.productId === ev.productId),
      do: (ctx, ev) => { ctx.items.push(/* … */) },
      emit: 'ITEM_ADDED',
    },
    { do: (ctx, ev) => { /* bump quantity */ }, emit: 'ITEM_QUANTITY_CHANGED' },
  ],
}
```

- **Actions (`do`)** mutate a draft of `context`. The engine owns the clone and the commit.
- **Guards (`when`)** make a transition a list of ordered candidates — the **first** whose `when` passes wins (a candidate with no `when` always matches, so it's the default tail). Guards are also where an app's rules about who may do what live. A guard reads who sent the event from `sender()`, and nothing outside the machine repeats the check. See [Who may send, and who sent](/concepts/events-and-dispatch/#who-may-send-and-who-sent).
- **Emits** fire *after* the action commits, so a payload selector sees the post-transition context. Emits are how a machine announces a fact. A flow hears it and says what to send to which machine — see [Composition](/concepts/composition/).
- **`navigate`** sends the page whose event led to the transition somewhere else: `navigate: '/thanks'`, or a function of the context and the event. No other page moves.

## Selectors

`selectors` are pure derived views over `context`. They're the read surface: templates call `read(machine, sel)` against them, on server and client machines alike. A selector that takes an argument returns a function (`contains: (ctx) => (id) => …`).

Selectors receive the same helpers actions and guards get, so a machine that declares `peers:` can **project a cross-machine verdict as display state**:

```ts
selectors: {
  atCeiling: (ctx, { peers }) => (sku: string) =>
    (ctx.lines.find((l) => l.sku === sku)?.qty ?? 0) >= (peers.InventoryMachine.stock[sku] ?? 0),
}
```

That's the same rule the ADD guard enforces, projected onto a button: `disabled={read(cart, (c) => c.atCeiling(sku))}`. The framework knows the dependency (it's declared), so bindings on the *reading* machine re-diff when the *read* machine changes — the verdict can't go stale.

Purity is over the machine's **declared dependency graph**, not just its own context. A selector that uses only `ctx` runs identically on the server and in a client island; a selector that reads `peers` server-pins the machine (see Capabilities), same as `peers` in actions and guards.

## Capabilities

Some machines can only run on the server. A machine that **reads** another machine is **server-pinned**, because cross-machine reads resolve server-side; a machine with no such dependency is **portable** and can run in a client island. The classification is computed from the definition (`computeCapabilities` in `engine/define-machine.ts`) and carries the *reasons*, so when an island passes a server-pinned machine to `use()`, the [build error](/concepts/server-client-boundary/#the-enforcing-build-errors) can name exactly why.

:::note[Deferred]
Secret access and cross-session emit are intended future inputs to capability classification; today it keys off cross-machine reads. The mechanism is in place; the additional inputs are deferred.
:::

## Lifecycle is not placement

`lifecycle: 'shared' | 'session'` answers *whose an instance is and how long it lives* — one per process, reached by whoever its `access` rule lets in, or one per visitor. A shared machine that declares a `key` has an instance per key, named `Machine.at(key)`. Lifecycle does **not** decide where the machine runs; that's import location. A session machine is still a server machine. Keeping these two axes separate is deliberate: lifetime is a runtime property, placement is a use-site decision. See [The server/client boundary](/concepts/server-client-boundary/).
