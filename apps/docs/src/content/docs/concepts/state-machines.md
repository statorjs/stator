---
title: State machines
description: "How Stator machines work: context, events, transitions, selectors, and capabilities."
sidebar:
  order: 1
---

A machine is the unit of state in Stator. This page explains what is inside one and why the model has the shape it has. To build one step by step, see the [tutorial](/tutorial/02-your-first-machine/).

## Machines are the canonical state

Most frameworks treat a state machine as a library you reach into from inside a component tree. In Stator the machine is the canonical state, and everything else (templates, the DOM, the wire) derives from it. There is no second copy of a fact to keep in sync. Because the machine is the only source of truth, the server can always compute exactly what a change affects.

## Definition, actor, instance

Three words recur throughout these docs, one per level of a machine's life:

- **Definition** is what `defineMachine` returns and what you import: the inert blueprint (`MachineDef`). A definition is how you address a machine, as in `dispatch(CartMachine, …)` and `Stator.machines([CartMachine])`, and how its types travel (`EventOf`, `InstanceOf`).
- **Actor** is a running machine: the engine object that holds a live snapshot and applies transitions. On the server an actor lasts one request. It is created, run, persisted and disposed (see [Sessions and state](/concepts/sessions-and-state/)). In a client island, one actor lives as long as its element. The only place you handle an actor directly is a [unit test](/guides/testing/), through `createActor`.
- **Instance** is the typed handle your code holds: every selector as a live property, plus `send()`. `Stator.machines` hands a route its instances, and `use()` hands an island a client instance. `InstanceOf<typeof CartMachine>` is its type. An instance wraps an actor, and you never reach the actor through it.

When these docs say *instance*, they mean the thing your code holds. *Actor* appears only when the engine's runtime is the subject.

## defineMachine anatomy

`defineMachine` takes a single config object and returns a definition. You import the definition where you use it, and where you import it (a `.stator` frontmatter or a `<script>`) decides where it runs.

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

The whole shape is declarative and statically analyzable. There is no imperative setup step, which lets the compiler reason about a machine and the engine serialize it.

### context

`context` is the machine's data, and its initial value defines the shape. Each actor gets its own clone. A transition mutates a draft and the engine commits it, so you write plain mutations and no state is shared between actors.

### states + initial

`states` is the state graph and `initial` names the entry state. The state path is flat (depth-1): a machine is in exactly one named state, and transitions move between them. On a machine with a key, a state can be `final: true`, which finishes the instance that enters it: its saved snapshot is deleted and the next reach of that key starts a new instance.

:::note[Extension point]
Nested and parallel statecharts (and history/invoke) are not shipped. The state model is built so they can be added later without changing the surface.
:::

### Machine-level on:

A top-level `on:` declares handlers that apply in any state. It is consulted only when the current state does not declare the event, so a state-scoped handler always wins. Use it for a completion event whose handling must not depend on an unrelated machine-wide state. Without it, a per-record save that settles while the machine is busy reloading a collection would be silently dropped.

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

`events` and `serverOnly` are imported from `@statorjs/stator/machine`, beside `defineMachine`. The map is both the type and the check. A machine handles only the events it declares, and an event marked `serverOnly` is refused when a browser sends it. The machine's event union is inferred from it, and where an event arrives from outside (a page, an island, an API route) its payload is checked against the schema before the machine sees it. A schema can come from any [Standard Schema](https://standardschema.dev) validator, and these examples use Valibot. From there, every transition narrows per event:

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
- **Guards (`when`)** make a transition a list of ordered candidates, and the first whose `when` passes wins. A candidate with no `when` always matches, so it is the default at the end of the list. Guards are also where an app's rules about who may do what live. A guard reads who sent the event from `sender()`, and nothing outside the machine repeats the check. See [Who may send, and who sent](/concepts/events-and-dispatch/#who-may-send-and-who-sent).
- **Emits** fire after the action commits, so a payload selector sees the post-transition context. Emits are how a machine announces a fact. A flow hears it and says what to send to which machine. See [Composition](/concepts/composition/).
- **`navigate`** sends the page whose event led to the transition somewhere else: `navigate: '/thanks'`, or a function of the context and the event. No other page moves.

## Selectors

`selectors` are pure derived views over `context`. They are the read surface: templates call `read(machine, sel)` against them, on server and client machines alike. A selector that takes an argument returns a function (`contains: (ctx) => (id) => …`).

Selectors receive the same helpers that actions and guards get, so a machine that declares `peers:` can show a verdict about another machine as display state:

```ts
selectors: {
  atCeiling: (ctx, { peers }) => (sku: string) =>
    (ctx.lines.find((l) => l.sku === sku)?.qty ?? 0) >= (peers.InventoryMachine.stock[sku] ?? 0),
}
```

This is the rule the ADD guard enforces, shown on a button: `disabled={read(cart, (c) => c.atCeiling(sku))}`. The dependency is declared, so the framework knows it. Bindings on the reading machine re-diff when the machine it reads changes, and the verdict cannot go stale.

A selector is pure over the machine's declared dependency graph, which can be wider than its own context. A selector that uses only `ctx` runs identically on the server and in a client island. A selector that reads `peers` server-pins the machine (see Capabilities), as `peers` in actions and guards does.

## Capabilities

Some machines can only run on the server. A machine that reads another machine or a collection is **server-pinned**, because cross-machine reads resolve on the server. A machine with no such dependency is **portable** and can run in a client island. The classification is computed from the definition (`computeCapabilities` in `engine/define-machine.ts`) and carries its reasons, so when an island passes a server-pinned machine to `use()`, the [build error](/concepts/server-client-boundary/#the-enforcing-build-errors) can name exactly why.

:::note[Deferred]
Capability classification keys off cross-machine reads. Secret access and cross-session emit are intended inputs, and they are deferred.
:::

## Lifecycle is not placement

`lifecycle: 'shared' | 'session'` says whose an instance is and how long it lives. A shared machine has one instance per process, reached by whoever its `access` rule lets in. A session machine has one per visitor. A shared machine that declares a `key` has an instance per key, named `Machine.at(key)`. Lifecycle does not decide where the machine runs. Import location does, and a session machine is still a server machine. The two are separate on purpose: lifetime is a runtime property, and placement is decided where the machine is used. See [The server/client boundary](/concepts/server-client-boundary/).
