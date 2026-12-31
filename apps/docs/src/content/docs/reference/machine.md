---
title: "machine"
description: "The isomorphic state-machine engine: defineMachine, createActor, and the effect types."
sidebar:
  order: 3
---

`@statorjs/stator/machine` is the engine itself. It is browser-safe (no server imports) and runs identically on the server and in a client island. It is the only entry that exports `defineMachine`: every machine imports it from here, and nothing in the import says where the machine runs.

## defineMachine

```ts
function defineMachine(config: DefineMachineConfig): MachineDef

// config fields
{
  name: string
  lifecycle: 'shared' | 'session'
  context: C                    // initial context
  initial: S                    // initial state name
  states: Record<S, { on?: OnMap; entry?: EntryEffect; after?: AfterEntry[]; final?: boolean }>
                                // final: a machine with a key only. An instance that enters
                                // the state is finished (see the shared machines guide)
  on?: OnMap                    // machine-level transitions: apply in ANY state, consulted only
                                // when the current state doesn't declare the event (a state-
                                // scoped handler always wins, even if its guard drops)
  events?: E                    // the machine's events: pass `events({ … })` (see below)
  refusals?: Rc                 // typed refusal codes: pass `{} as 'invalid' | 'full'`
  selectors?: Record<string, (ctx: C, helpers?) => unknown>  // helpers.peers for cross-machine views
  peers?: Peer[] | ((who) => Peer[])
                                // machines and collections this one reads, as a typed
                                // helpers.peers. Read-only. A function names one instance
                                // of a machine with a key (see below)
  emits?: string[] | Record<string, { payload?: (ctx, ev) => object } | null>
                                // the facts this machine announces, for flows to hear
  access?: (claims, key) => boolean  // shared machines only: who may reach it from a browser
                                // (see below). With none, no browser does
  key?: Schema                  // shared machines only: an instance per key, named with
                                // Machine.at(key). The schema gives a string or a number
  load?: (key, { signal }) => { state?: S; context?: Partial<C> } | undefined   // may be async
                                // shared machines only: fill an instance before anything
                                // reads it (see below)
  loadTimeout?: number          // how long load may take, in milliseconds. 10_000 when not given
  persist?: boolean             // shared machines only: survive restarts (while the machine's
                                // code is unchanged) via the SharedStore. With a key, each
                                // instance is saved under its own id
  idle?: number                 // a machine with a key and persist or load: how long an
                                // instance is kept once nobody needs it, in milliseconds.
                                // 60_000 when not given
  seed?: (session) => { state?: S; context?: Partial<C> } | undefined
                                // session machines only: where a fresh start begins, given
                                // the session's claims (see below)
}
```

Defines a machine: flat states, typed events and inline transitions. `events` takes the map [`events()`](#declaring-events) builds, and each transition's action and guard then sees the event narrowed to its `on` key. A machine that declares `peers` gets a typed `helpers.peers` map (keyed by machine name, selectors preserved) in its actions, guards and selectors. A selector that reads a peer shows another machine's verdict as display state, and bindings on the reading machine re-diff when a machine it reads changes. Declaring `peers` server-pins the machine, since cross-machine reads can't resolve in the browser.

**`access` says who reaches a shared machine.** It is given the claims of the session asking, or `undefined` for a visitor with none. It gates three things:

- A page or data route that reads the machine.
- A live connection to such a page.
- An event sent from a browser or by a route for a person.

With no `access` the machine is the app's own and no browser reaches it. `access: () => true` opens it to anyone. A rule that takes no argument reads no claims, so a page of such machines keeps its [derived caching](/reference/config/). Server code is not asked: `boot`, effects, timers, flows and `app.dispatch`. Declaring it on a session machine is an error. The whole picture is in [Shared machines](/guides/shared-machines/#who-may-reach-it-access).

**`access` is the guard on who reaches the machine, and it is not the guard on what they may do.** A session the rule lets in may send any event that is not marked [`serverOnly`](#declaring-events). Mark every event that only server code sends, and write a guard that reads [`sender()`](#reading-who-sent-the-event) on every event that only some people may send.

**`key` gives a shared machine an instance per key.** `Machine.at(key)` names one in `Stator.machines`, in a route's `dispatch` and in `app.dispatch`. The key is checked against the schema where the instance is reached. `access` is given it as its second argument, and effects read it as `meta.key`. An instance starts when something first reaches it. Naming a machine that has a key without one is a type error. `at(undefined)` and `at(null)` name nothing, so a page that names one from a claim its visitor may not have is told no by `canReach`. See [An instance per key](/guides/shared-machines/#an-instance-per-key).

**`load` fills a shared machine before anything reads it.** It answers what `seed` answers for a session machine.

- **For a machine with a key**, it is given the key and awaited when an instance is first reached, before the page that named it renders. `undefined` says the key names nothing: the page is not found and an event to it is refused.
- **For a machine with one instance**, it runs when the app starts, with no key, unless a saved snapshot was restored.

A `load` that throws, or takes longer than `loadTimeout`, fails the requests that waited for it and is asked again by the next one. The `signal` it was handed is aborted when its time is up. Declaring it on a session machine is an error. See [An instance per key](/guides/shared-machines/#an-instance-per-key).

**`load` is the guard on which keys exist.** A machine with a key whose `access` takes no claims must have a `load`, and `defineMachine` throws when it has none. Without one, anyone could start an instance for any key they make up. Answer `undefined` for every key that names nothing real.

**`persist` keeps a shared machine across restarts.** Its snapshot is saved through the [`SharedStore`](/reference/server/#shared-stores) and read back while the machine's code is unchanged. With a key, each instance is saved under its own id and read back when the instance is next reached. Declaring it on a session machine is an error, since a session machine is always saved through the session store.

**`idle` says how long an instance with a key is kept once nobody needs it.** An instance is needed while a live page that named it is open and while one of its effects is running. It leaves memory, and its timers are cancelled, that long after it was last reached: a minute when `idle` is not given. Its own timers firing and its own effects finishing are not a reach. The next reach brings it back, from its snapshot with `persist` and from `load` otherwise. A machine with neither keeps its instances until the process ends, and `idle` on one is an error, as it is on a machine with no key. At 10,000 instances a machine lets go the one reached longest ago that nobody needs, and refuses a new key only when none can be let go. See [How long an instance is kept](/guides/shared-machines/#how-long-an-instance-is-kept).

**`final: true` on a state finishes the instance that enters it.** Its saved snapshot is deleted, and it leaves memory as soon as no live page that named it is open. The next reach of that key starts a new instance, from `load` when the machine has one. A final state declares no `on`, `entry` or `after`, and only a machine with a key may have one. See [An instance that is finished](/guides/shared-machines/#an-instance-that-is-finished).

**`peers` names what a machine reads, and it only reads.** A guard, an action and a selector see each peer under `helpers.peers`, by name. A machine never sends to a peer: what happens between machines is a [flow](/guides/flows/). The list form names machines and collections, the same ones whoever asks:

```ts
peers: [InventoryMachine]
```

The function form is given who the machine is, and names one instance of a machine with a key:

```ts
peers: (who) => [Plan.at(who.key)]                          // on a machine with a key
peers: (who) => [Plan.at(who.claims<Staff>()?.org)]         // on a session machine
```

`who.key` is the machine's own key, and `who.claims<T>()` is its session's claims. Nothing is written on the parameter. A keyed peer is typed `T | undefined`, since its key may name nothing or the claims it is read from may not be there. The instance read is held in memory while its reader is. Machines that read one another in a circle are refused where they are defined, by name.

**A keyed collection as a peer.** `peers: [robots]` puts a read-only view under `helpers.peers.robots` with `get`, `keys`, `ready` and `stale`. It needs the collection's name as a type, `collection<Robot, 'robots'>({ name: 'robots' })`. `describeMachine()` lists these apart from machine peers, as `collectionPeers`. A machine that acts when a [collection](/reference/collection/) changes is sent an event by a [flow](/guides/flows/) whose `from` is the collection.

**`emits` declares the facts a machine announces.** A transition names one with `emit`, and the fact carries what its `payload` returns, computed after the action. Nothing hears a fact but a flow, written with [`defineFlow`](/reference/server/#defineflow) in `flows/`, and a flow is the only way one machine's event leads to another's.

**Snapshots are bound to the machine's code.** Every persisted snapshot is stamped with a hash of the machine's code (the file plus every module it reaches, tree-shaken). A snapshot whose hash no longer matches the running machine is discarded at hydration, and the machine starts fresh. Machine state is working state, not persistence. See [What survives a deploy](/guides/persistence/#what-survives-a-deploy) for the rule, what moves the hash, and the reload-on-entry idiom for durable facts.

Each entry in an `on` map is a transition, or an ordered array of guarded candidates where the first passing `when` wins:

```ts
{
  to?: S                        // target state; omit for a self-transition
  when?: (ctx, ev, helpers) => boolean   // helpers also has refuse(code, detail?)
  do?: (ctx, ev, helpers) => void   // mutates a draft; the engine owns clone + commit
  emit?: string | string[]      // declared emits fired after the action commits
  effect?: (ctx, ev, meta) => Promise<Events | null>
  navigate?: string | ((ctx, ev) => string | undefined | null)
                                // where the page that asked goes (see below)
}
```

A bare function is sugar for `{ do: fn }`.

### Declaring events

```ts
import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'

const CheckoutEvents = events({
  SET_FIELD: v.object({ field: v.picklist(['name', 'address']), value: v.string() }),
  SUBMIT: null,                                   // no payload
  CHARGE_OK: serverOnly<{ receipt: string }>(),   // raised by an effect: typed, no validator
  PAYMENT_WEBHOOK: serverOnly(v.object({ id: v.string() })),  // server code, from outside data
})
type CheckoutEvent = typeof CheckoutEvents

defineMachine({ name: 'CheckoutMachine', lifecycle: 'session', events: CheckoutEvents, /* … */ })
```

`events()` takes a map keyed by event type and returns a value typed as the event union, so every handler, guard and `send` is typed from it. The key is the `type`, and an entry describes the payload without it. There are four kinds of entry:

| Entry | The payload | Who may send it |
|---|---|---|
| a schema | checked against the schema wherever the event comes in from outside | a page, an island, server code |
| `null` | none, and any other key is dropped | a page, an island, server code |
| `serverOnly<T>()` | typed as `T`, checked by nothing at runtime | server code only |
| `serverOnly(schema)` | checked against the schema when server code dispatches it | server code only |

A schema is any [Standard Schema](https://standardschema.dev) validator whose output is an object: Valibot, Zod 3.24 or later, ArkType. Stator ships none and depends on none. The docs and starters use [Valibot](https://valibot.dev), installed in the app (`pnpm add valibot`). A machine whose entries are all `null` or `serverOnly<T>()` needs no validator.

**Where a payload is checked.** Once, where an event comes in from outside the machine: `POST /__events` (a template's `send`, an island's `dispatch`), `dispatch` in an API route, and `app.dispatch`. A payload that fails is refused before any guard runs: the dispatch reports `committed: false` with `refusal: { code: 'invalid', source: 'schema', issues }`, and over the wire that is a 422. An event the engine raises itself (an effect's completion, an `after` send, a flow's delivery) is not checked again.

**What a handler receives is the schema's output.** Keys the schema does not declare are gone, and a transform, a default or a coercion has been applied. So an event has two types when its schema changes the value, and they are used in different places:

- Handlers, guards, effects' completions and `EventOf<typeof Machine>` use the output.
- Everything that sends an event in from outside (`send` in a template, `dispatch` in an island or an API route, `app.dispatch`) is typed by the input, `EventInputOf<typeof Machine>`.

For most schemas the two are the same type.

**`serverOnly`** marks an event a browser may not send: `/__events` refuses it with a 403. Use `serverOnly<T>()` for an event only your own server code raises from data it already trusts, such as an effect's completion, a timer or a flow's delivery, and `serverOnly(schema)` to keep a schema for one built from outside data. See [Server-only events](/recipes/server-only-events/).

**Every event not marked `serverOnly` is open to any browser that reaches the machine.** On a shared machine that is every session its `access` rule lets in. An event a flow or an `after` timer sends to a shared machine with an `access` rule must be `serverOnly`, or a browser could send it and be taken for the server, and [`stator check`](/reference/cli/) refuses it. `serverOnly` says where an event may come from. Who may send an open event is a guard's to say.

**Naming the union.** An effect's return annotation needs the union by name, and `EventOf<typeof Machine>` cannot be used inside the machine's own definition. Declare the map as a `const` above the machine and take its type, as above. A machine with no effect can pass `events({ … })` inline.

**A chart that names an undeclared event fails at definition.** `defineMachine` throws when an `on` key or an `after` send is not in the map, and lists the missing types.

**In an island.** A schema never reaches the browser unless an island asks for one by name. An island that only dispatches to a machine gets a `{ name }` stub. A machine an island runs with `use()` is bundled with its map emptied, and the validator goes with it. `Machine.events` is not readable in an island script. To check a form before it is sent, import the schema itself. See [Client components](/guides/client-components/#checking-a-form-with-the-machines-schema).

**In a published library.** A package that emits declarations for a machine it exports needs one extra import in the machine's file: `import { type CHECKED, defineMachine, events } from '@statorjs/stator/machine'`. The event union carries a symbol key that records what a sender writes, and a declaration can only name a symbol its file imports. Without the import, `tsc` reports that `CHECKED` cannot be named. A linter that removes unused imports needs telling to keep it. An app never emits declarations, so it never needs this.

**Session resets.** A machine's schemas are part of its code, so editing one resets that machine's sessions on deploy, as editing a guard does. A patch or minor release of the validator does not. A major does.

**`events()` is the only way a machine is given events.** A union written as a type (`events: {} as MyEvents`) is a type error, and `defineMachine` throws for it, because it gives the server nothing to check a payload against. A machine with no `events` handles none. The value `events()` returns is still the event union, so `type CartEvent = typeof CartEvents` names it for an effect's return type. A client `machine()` is not affected: its events never come from outside, so `events: {} as MyEvents` there is a type and nothing more.

### Refusing with a reason

```ts
interface GuardHelpers extends ActionHelpers {
  refuse(code: string, detail?: { message?: string; issues?: RefusalIssue[] }): false
  claims<T = unknown>(): T | undefined   // the session's claims, as they stand at this send.
                                         // A type error in a shared machine's guard
}

interface ActionHelpers {
  peers: { … }                           // the machines named in peers:
  sender<T = unknown>(): Sender<T>       // who sent this event (see below)
}

type Sender<T = unknown> = { system: true } | { system: false; claims: T | undefined }

interface Refusal {
  code: string                  // the machine's own vocabulary: 'duplicate', 'full'
  source: 'schema' | 'guard' | 'route'   // who refused
  message?: string              // a sentence for a person
  issues?: RefusalIssue[]       // per-field problems
}

interface RefusalIssue {
  path: ReadonlyArray<string | number>  // ['email'], ['guests', 2, 'name']; [] = the whole event
  message: string
}
```

A guard that should tell the sender why it said no calls `refuse` from its helpers and returns what it returns, which is always `false`:

```ts
REGISTER: {
  when: (ctx, ev, { refuse }) => {
    if (ctx.attendees.some((a) => a.email === ev.email))
      return refuse('duplicate', {
        issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
      })
    if (ctx.seatsTaken + ev.seats > ctx.capacity)
      return refuse('full', { message: 'Not enough seats are left for a party that size.' })
    return true
  },
  do: (ctx, ev) => { /* … */ },
}
```

### Reading the session's claims in a guard

A guard on a session machine reads the claims of its session with `claims<T>()` from its helpers. They are the claims [`stator(c).claims<T>()`](/guides/middleware/) reads, so a check on who is signed in needs no copy of the role held in a machine:

```ts
ARCHIVE: {
  when: (_ctx, _ev, { claims, refuse }) =>
    claims<Staff>()?.role === 'admin' || refuse('forbidden'),
  do: (ctx) => { /* … */ },
}
```

The read is of the claims as they stand when the event is sent. A handler that calls `setClaims` and then sends has its guard read the new claims. An event with no request around it, such as an effect's completion or an `after` timer, reads the claims the session has stored. `claims()` returns `undefined` for a session with none, and always for a machine in an island, which belongs to no session. A shared machine belongs to none either, and calling `claims()` in its guard is a type error: [`sender()`](#reading-who-sent-the-event) is who sent the event, with that person's claims. Only guards are given `claims()`. An action that needs to know who is acting reads `sender()`, and never takes an identity from the event's payload, which is whatever a browser sent. In a test, `createActor(Machine, { claims: () => ({ role: 'admin' }) })` supplies them.

### Reading who sent the event

`claims()` says whose machine this is. `sender()` says who sent the event, which is a different question as soon as a machine is shared: a shared machine has no session, and a route, a webhook and a timer send events too. A guard and an action read one value with two cases, a person or the system. The system is the app's own code acting with no person asking:

```ts
RENAME: {
  when: (_ctx, _ev, { sender, refuse }) => {
    const who = sender<Staff>()
    return who.system || who.claims?.role === 'admin' || refuse('forbidden')
  },
}
```

An action is given the same `sender()`, so it can record who made a change, and a transition's effect has it as `meta.sender()`: who sent the event the effect follows. That is how a shared machine keeps something for the person who asked, with no id in the event for a browser to forge:

```ts
SAVE: {
  when: (_ctx, _ev, { sender }) => !sender<Staff>().system,
  do: (ctx, ev, { sender }) => {
    const who = sender<Staff>()
    if (!who.system && who.claims) ctx.saving[who.claims.staffId] = ev.id
  },
  effect: async (_ctx, ev, meta): Promise<Events> => {
    const who = meta.sender<Staff>()
    return { type: 'SAVED', by: who.system ? 0 : (who.claims?.staffId ?? 0), row: await save(ev) }
  },
},
```

The effect's completion is a new event, sent by the system. A state's entry effect follows no event, so its `meta` has no `sender`.

`who.claims` exists only once `who.system` is ruled out, so a rule written for people cannot be applied to the system by accident, and the system is let through only where the guard says so.

| The event came from | `sender()` |
| --- | --- |
| a browser, through `/__events` | the person: `{ system: false, claims }` with the session's claims |
| a route's `dispatch(Machine, event)` | the person whose request it is, with the claims as they stand at the send |
| a route's `dispatch(Machine, event, { as: system })` | the system |
| `dispatch` or `app.dispatch` with `{ as: claims }` | the person those claims describe |
| `app.dispatch(Machine, event)`, `boot` | the system |
| an `after` timer, an effect's completion | the system |
| a flow that hears a machine's fact | whoever sent the event that caused the fact |
| a flow that hears `Sessions` | the person whose session it is, with that session's claims |
| a flow that hears a collection | the system |

**A route sends for its request's person.** A route that passes on what a person asked for runs on the server, and the app did not decide it. So `dispatch` inside a request is that person's, and a guard treats a form posted to a route as it treats the same event sent from the page. A route takes the system's authority by saying so, with `system` from `@statorjs/stator/server`:

```ts
import { system } from '@statorjs/stator/server'

// the signature was checked above, and no session is behind this request
await dispatch(OrdersMachine, { type: 'PAID', id }, { as: system })
```

Use it where the authority comes from what the request carries and not from who is signed in: a verified webhook, a reset or invite token, a sign-in for a visitor with no claims yet. A route that forgets it is refused the first time it runs. `{ as: claims }` sends for someone else, and `{ as: undefined }` is a visitor with no claims, which is not the server.

**A flow keeps the sender.** When a session machine announces a fact for a browser's event and a [flow](/guides/flows/) sends it on to a shared machine, the shared machine's guard reads the person who sent the first event, across any number of flows. The permission check can sit in the machine that holds the data.

**Who someone is comes from the server, never from an event's payload.** A payload is what a browser sent, and a browser can send any id it likes. Read `sender()` for the person, `claims()` for the session, `meta.key` for the instance, and a flow's `who` for where a fact came from.

**An effect's completion is the system's.** A guard on the completion that needs the person who started the effect finds them in the context or the event, where the first transition put them.

In a test, `actor.send(event)` with no sender is a person with the claims `createActor` was given, or with none. Pass the sender to say otherwise: `actor.send(event, { system: true })`. A machine in an island runs in the browser, where a guard protects nothing: its events are a person's with no claims, and its own completions are the system's.

Because `refuse` returns `false`, guards still combine as booleans: `(a || refuse('a')) && (b || refuse('b'))` refuses with the code of the first check that failed. The reason is reported on the result of `actor.send` (see below) and is never written to the machine: nothing about it is in the snapshot, and the next event starts with no reason recorded.

**A typed vocabulary.** `refusals` declares the codes a machine refuses with. It is a phantom carrier: pass `{} as 'duplicate' | 'full'`, and the engine reads only its type (it is not on the def at runtime). `refuse`'s code in the machine's guards is then that union, so `refuse('duplicat')` is a compile error, and so is comparing `result.refusal?.code === 'duplicat'` on any dispatch result addressed to the machine: an island's `dispatch()`, an API route's `dispatch` and `app.dispatch`. `RefusalOf<typeof Machine>` reads the union back, with `'invalid'` added for a machine declared with `events()`, since a schema refuses with that code. Without `refusals`, a code is any `string`.

```ts
defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: DeskEvents,
  refusals: {} as 'duplicate' | 'full',
  // …
})
```

- The first `refuse` call during one `send` is the one reported. Later calls in the same `send` still return `false` and record nothing.
- With an array of candidates, a reason is reported only when every candidate refused. A candidate whose guard passes commits the event and drops whatever an earlier one recorded, and so does a guard that calls `refuse` and then returns `true`.
- An event the current state does not handle, and a guard that returns `false` without calling `refuse`, are refused with no reason. The framework adds no codes of its own.
- `refuse` is only on the helpers handed to guards. Actions get `ActionHelpers`. A guard written against `ActionHelpers` still type-checks.

`'invalid'` is the code for "the payload is wrong, see `issues`": a schema's refusal carries it, with `source: 'schema'`. A guard may refuse with the same code, and `source: 'guard'` tells the two apart. A reason is read by whoever sent the event, so it is as public as the page: do not put another session's data in a message.

### Sending the page somewhere

A transition can say where the page that asked goes once it has committed:

```ts
SIGNED_UP: { to: 'done', navigate: '/welcome' },
SAVE_DONE: { do: (ctx, ev) => { … }, navigate: (ctx, ev) => `/customers/${ev.row.id}` },
```

`navigate` is a path, or a function of the context as the action left it and the event. A function that returns `undefined` sends the page nowhere.

The page that asked is the one whose event led to the transition:

- **The event the page sent.** The answer to that event carries the navigation, with its patches.
- **An effect that event started, whenever it completes.** The page is sent on over its live connection, so a page that waits for an effect is a [live page](/guides/realtime-sse/). An effect that leads to another effect still answers the page that asked first.

Nothing else moves. Another page reading the same shared machine is patched and stays where it is. An event with no page behind it, such as a timer's, `boot`'s or `app.dispatch`'s, moves nobody, and neither does a completion that arrives after the page has closed or gone elsewhere. When one event commits transitions in several machines that each name somewhere, the machine the event was sent to decides.

Where an event started is an address for the answer and nothing more: the completion is still sent by the system. A route's `dispatch` reports it as `navigate` on its result, and the route decides what to answer. `createActor(...).send()` reports it the same way, which is how a test reads it.

## createActor

```ts
function createActor(def: MachineDef, opts?: CreateActorOptions): Actor

interface CreateActorOptions {
  snapshot?: Snapshot           // restore from persisted state or a client seed
  instance?: { id: string; key?: string | number }  // one instance of a machine with a key:
                                // its effects read the key as meta.key
  resolveHelpers?: () => { peers }  // host-provided peers resolver
  claims?: () => unknown        // what a guard's claims() returns; the server wires the session's
  onEffect?: (invocation: EffectInvocation) => void  // host effect scheduler
  onNavigate?: (to: string) => void  // a transition that names somewhere to navigate committed
}

interface Actor<C, E> {
  start(): Actor<C, E>
  stop(): void
  send(event: E, sender?: Sender): SendResult
  seed(partial: Partial<C>, state?: string): void  // merge into context, and optionally pick
                                // the starting state, before start(); no-op after
  getSnapshot(): Snapshot<C>
  getPersistedSnapshot(): Snapshot<C>
  getCommitCount(): number      // how many events a transition fired for
  subscribe(listener: (snapshot: Snapshot<C>) => void): { unsubscribe(): void }
  on(emitName: string, listener: (event, sender: Sender) => void): () => void
}

interface SendResult<Code extends string = string> {
  committed: boolean            // a transition matched and fired
  refusal?: Refusal<Code>       // only with committed: false, and only when a guard called refuse
  navigate?: string             // where the transition that fired sends the page that asked
}
```

Instantiates a running machine. Two injection points keep the engine isomorphic. The server wires `resolveHelpers` to the active dispatch context and `onEffect` to its post-commit queue. The client omits both, so effects run locally on a microtask and a `peers` dereference throws with a clear error. You call this directly in unit tests, and the framework calls it everywhere else. `send` returns whether a transition fired and, when none did and a guard called `refuse`, the reason. `CreateActorOptions` also carries the host's state hooks, `onStateEnter`, `onStateExit` and `onStateRestore`, which the server arms timers with and a test does not need.

## Effects

```ts
type Effect = (ctx: C, ev: E, meta: EffectMeta) => Promise<Events | null>

interface EffectMeta {
  effectId: string
  signal?: AbortSignal          // aborts on state exit — entry effects only
  key: Key                      // a machine with a key only: the key of this instance
  session?: EffectSession       // session machines only (see below)
  sender<T = unknown>(): Sender<T>  // a transition's effect only: who sent its event
}

interface EffectInvocation {
  machineName: string
  effectId: string
  kind: 'entry' | 'transition'
  stateKey?: string             // owning state — set for entry effects
  run: (signal?: AbortSignal, session?: EffectSession) => Promise<EventObject | null>
}
```

An effect is async I/O declared on a transition and run by the host after the transition commits. The engine itself never performs I/O. The effect receives `structuredClone` snapshots of context and event taken at commit time, never live state. It also receives `meta.effectId`, unique per invocation: pass it to external calls as an idempotency key and use it for log correlation. Return the completion event to dispatch, or `null` for fire-and-forget.

Two rules:

- **Annotate the return type**: `effect: async (ctx, ev, meta): Promise<Events | null> => …`. TypeScript defers context-sensitive arrows during `defineMachine`'s inference, so an unannotated effect fails to typecheck. The annotation restores full checking of the completion event against your event union.
- **Write effects that never throw.** Catch inside and return your declared failure event. A throw is the runtime backstop: it is logged and dropped, and never crashes the process.

### meta.session

```ts
interface EffectSession {
  claims<T = unknown>(): T | undefined
}
```

For session machines the server host sets `meta.session` on every effect: the session's app-defined claims as of the moment the effect started. The session's id is not there, because it is the session's credential. These are the same claims middleware reads with `stator(c).claims()`. With it, an entry effect can reload a durable fact by identity on a fresh start or after a [snapshot reset](/guides/persistence/#what-survives-a-deploy), with no client round trip. Shared machines have no session and client islands run no host, so it is `undefined` there.

### seed

```ts
seed?: (session: { claims<T>(): T | undefined }) =>
  { state?: S; context?: Partial<C> } | undefined
```

**Session machines only.** Where the machine starts when it has no usable snapshot: a new session, or a [snapshot reset](/guides/persistence/#what-survives-a-deploy). It is given the session's claims, the same claims middleware reads with `stator(c).claims()`. The host applies it synchronously before the first render. `context` is merged over the defaults. `state`, if given, replaces `initial` and is entered for real: its entry effect fires and its `after` timers arm. Return `undefined` to start at `initial` with the defaults. It is never consulted when a snapshot hydrates. It runs under a guard's rules, so keep it synchronous and quick. Declaring it on a shared machine is an error. The sign-in idiom is in the [persistence guide](/guides/persistence/#what-survives-a-deploy).

## Entry effects

```ts
type EntryEffect = (ctx: C, meta: EffectMeta) => Promise<Events | null>

states: {
  loading: {
    entry: async (ctx, meta): Promise<Events | null> => {
      const data = await fetchForecast(ctx.location, { signal: meta.signal })
      return { type: 'LOADED', data }
    },
    on: { LOADED: { to: 'ready', do: (ctx, ev) => { ctx.data = ev.data } } },
  },
}
```

A state's `entry` is async I/O the host schedules when the state is entered: on a fresh start at the initial state, or on a value-changing transition. It never runs on a bare snapshot restore. It goes through the same host-scheduled, off-lock pipeline as a transition effect, without the event argument, since a state entry has no triggering event.

Entry effects are the **load** role and transition effects are the **command** role. The host may re-invoke an entry effect whose completion never settled (a process died mid-flight), and it aborts `meta.signal` when the state is exited. Write entry effects as re-runnable reads. Keep non-idempotent external writes (charges, sends) in transition effects, which run at most once and are never aborted. See the [effects guide](/guides/effects/).

## State timeouts: after

```ts
interface AfterEntry {
  delay: number | ((ctx: C) => number)
  send: Events
}

states: {
  shown: { after: [{ delay: 5_000, send: { type: 'DISMISS' } }] },
}
```

Each `after` entry dispatches `send` after `delay` ms in the state. The timer is armed on entry and cancelled on exit. Timers are host-scheduled and held in memory, so a restart drops armed timers. A host that restores a snapshot re-arms them with elapsed credit through `enteredAt`. Durable schedules are deferred and not built.

## describeMachine

```ts
function describeMachine(def: AnyMachineDef): MachineDescription
```

Serializes a machine def to plain JSON-able data. The def is the statechart, and this walks it:

- states,
- per-event transition candidates (`to`, guard/action/effect presence, emit names),
- entry effects and `after` timers (`delay` reported as its number, or `'dynamic'` for a context-dependent one),
- machine-level fallback handlers,
- the handled-event list,
- `declared` (the event types in the machine's `events()` map, an empty list when it has none),
- `serverOnly`, emit and selector names,
- `peers` (as machine names) and `collectionPeers` (as collection names),
- the initial context.

Closures stay opaque: a guard or effect reports presence, never its body. It is pure and never invokes app code.

The dev inspector's [Machines tab](/reference/dev-and-build/#createdevapp) is built on it, and it is the walk to use when you build your own tooling over a machine's shape. `MachineDescription`, `StateDescription` and `TransitionDescription` are exported alongside it.

## Lower-level exports

Type-level plumbing, exported for tooling and advanced typing:

- `EventObject`: the base event shape (`{ type: string }`).
- `EventOf<Def>`: a machine's event union, as handlers receive it.
- `EventInputOf<Def>`: the union as a sender writes it, before the schemas run. It is what `dispatch(Machine, event)` checks against, and it is the same as `EventOf` unless a schema transforms.
- `EventDef`: what a def records per declared event: `{ schema, payload, trust }`, under `def.events`.
- `StandardSchemaV1`: the Standard Schema interface an `events()` entry implements.
- `InstanceOf<Def>`: a machine's instance shape (each selector as a typed property).
- `PeersMap<Peers>`: the typed `helpers.peers` map built from a `peers` tuple.
- `Snapshot<C>`: `{ value: string[]; context: C; enteredAt?: number; pendingEntry?: { effectId: string } }`. It serializes to the Store and seeds a client island on upgrade. `enteredAt` lets a restoring host re-arm `after` timers with elapsed credit. `pendingEntry` marks an entry effect whose completion never settled, so the host re-invokes it.
- `Action`, `Guard`, `ActionHelpers`, `GuardHelpers`: the function shapes transitions are built from. `GuardHelpers` adds `refuse`.
- `Refusal`, `RefusalIssue`, `SendResult`: what `actor.send` returns, and the reason a guard gave (see [Refusing with a reason](#refusing-with-a-reason)).
- `RefusalOf<Def>`: a machine's refusal codes from its `refusals` carrier (plus `'invalid'` when it uses `events()`), or `string` when it declares none. It is what `refusal.code` on a dispatch result is typed as.
- `EntryEffect`, `AfterEntry`: the state-entry effect and timeout-entry shapes.
- `Transition`, `TransitionConfig`, `StateNode`: the transition-graph node types.
- `EmitDeclaration`, `EmitsConfig`: normalized emit declarations. `EmitNameOf<Def>` and `FactOf<Def, Name>` are the names a machine announces under and what one announcement carries, which type a flow's `event` and its `send`.
- `Peer`, `PeerWho`, `PeerHelpers`, `NamedPeers`, `CollectionPeer`, `CollectionSource`, `CollectionKeys`: what `peers` takes, what its function form is given, and a collection as a peer sees it.
- `MachineAt`, `MachineAtKey`, `NamedMachine`, `InstanceKey`, `KeySchema`, `KeyOf`: one instance of a machine with a key, as `Machine.at(key)` returns it, and the key's types. `isMachineAt` is the guard.
- `Sender`, `SentBy`: who sent an event, and the `sender()` a transition's effect is handed.
- `SessionRef`: a name for a session that stays the same through every change of its cookie's id. A flow's `who.session` gives one, an event's payload may carry one, and [`endSession`](/reference/server/#ending-another-session) takes one. It is a label and proves nothing.
- `Effect`, `EffectMeta`, `EffectSession`, `EffectInvocation`, `LoadContext`, `Loaded`: the effect shapes, and what `load` is handed and answers.
- `BrowserEventOf<Def>`, `Reached`, `AskCanReachFirst`, `NoAccessRule`: what a browser may send a machine, and what a request holds for a machine before and after it has asked `canReach`.
- `EventMap`, `EventEntry`, `EventsOf`, `PayloadSchema`, `ServerOnly`, `CHECKED`, `SameAsOutput`: the types behind an `events()` map.
- `StateNameOf<Def>`: a machine's state-name union.
- `SelectorMap`, `ResolvedHelpers`, `CreateActorOptions`, `Actor`, `DefineMachineConfig`: the remaining config and actor types.
- `Capabilities`: `{ serverPinned, reasons }`, the reasons a machine can't run client-side.
- `Lifecycle`: `'shared' | 'session'`.
- `MachineDef`, `AnyMachineDef`, `AnyActor`: the def/actor types and their heterogeneous-collection "top types".
- `isStatorMachine`: brand guard for a machine def.
- `instanceId`, `machineNameOf`, `keyOf`, `checkKey`, `collectionPeer`, `collectionPeersOf`, `settlePeers`: what the server host names instances and resolves peers with. They are exported for the framework's own use, and an app has no need of them.
