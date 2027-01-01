// biome-ignore-all lint/suspicious/noExplicitAny: type-level plumbing — existential machine slots and loose internal defaults require `any`; see the AnyMachineDef comment for the variance argument
/**
 * Stator's own state-machine engine — core types.
 *
 * Designed fresh for Stator's needs, NOT for XState compatibility. The shape is
 * a declarative `states` map (so the transition graph stays statically
 * analyzable — the framework's core value), with inline functions on
 * transitions (per-transition event narrowing, co-located logic).
 *
 * Lean feature set: flat states, typed events, guards,
 * mutation-style actions, declared emits, selectors, snapshot ser/de. State
 * value is a PATH ARRAY (`['active']`) — depth-1 today, the extension point for
 * hierarchy later without a rewrite.
 *
 * Peers are type-safe by inference: a machine that declares `peers` gets a
 * typed `helpers.peers` map keyed by each peer machine's `name`, with that
 * machine's selectors (and their return types) preserved. See `PeersMap` /
 * `InstanceOf`.
 */

import type { CHECKED, SameAsOutput } from './events.ts'
import type { SessionRef } from './flow.ts'
import type { InstanceKey, KeySchema, MachineAt } from './instance.ts'
import type { Claims } from './register.ts'
import type { StandardSchemaV1 } from './standard-schema.ts'

/** Every event is a discriminated union member keyed on `type`. */
export type EventObject = { type: string }

/** Selectors derive views: of their own context, and — when the machine
 *  declares `peers:` — of the peer machines' selectors via the same helpers
 *  `peers` actions/guards receive. One-param selectors remain valid. */
export type SelectorMap<C, R = Record<string, any>> = Record<
  string,
  // Method syntax → bivariant helpers param, so a machine with narrowly
  // typed reads still satisfies contexts expecting the loose default.
  { selector(ctx: C, helpers: PeerHelpers<R>): unknown }['selector']
>

/** What a selector is handed, and the part of an action's helpers that does
 *  not depend on the event: `peers`, the typed map of machines declared in
 *  `peers:` (see `PeersMap`). Defaults loose for internal/runtime use where
 *  the concrete map isn't threaded. */
export interface PeerHelpers<R = Record<string, any>> {
  /** The machines declared in `peers:`, keyed by name, each exposing its
   *  selectors. */
  peers: R
}

/** Helpers handed to actions/guards. */
export interface ActionHelpers<R = Record<string, any>> extends PeerHelpers<R> {
  /** Who sent this event: the system, or a person with their claims. The
   *  system is the app's own code acting with no person asking. A
   *  browser's event and a route's `dispatch` are a person's. A timer, an
   *  effect's completion, `boot`, `app.dispatch` and a route that passes
   *  `{ as: system }` are the system's. What a machine emits reaches the
   *  flows that hear it with the sender of the event that caused it. */
  sender<T = Claims>(): Sender<T>
}

/** An action mutates a draft of the context in place. The engine owns the
 *  clone + commit, so user code writes plain mutation. */
export type Action<C, E extends EventObject, R = Record<string, any>> = (
  ctx: C,
  ev: E,
  helpers: ActionHelpers<R>,
) => void

/** One problem with a refused event's payload. The shape a Standard Schema
 *  issue flattens to, so a schema failure maps in with no second shape. */
export interface RefusalIssue {
  /** Where in the event payload: `['email']`, `['guests', 2, 'name']`. Empty
   *  means the whole event. */
  path: ReadonlyArray<string | number>
  message: string
}

/** Why an event or a request was refused: transient data on one result,
 *  never machine state. A guard records one with `helpers.refuse(...)`. */
export interface Refusal<Code extends string = string> {
  /** The machine's own vocabulary (`'duplicate'`, `'full'`). Stable; what code
   *  branches on. `'invalid'` is the conventional code for "the payload is
   *  wrong, see `issues`". */
  code: Code
  /** What refused. `'guard'`: a guard of the machine called `refuse`.
   *  `'schema'`: the payload failed the event's schema before the machine was
   *  asked, and `code` is `'invalid'`. A guard may also say `'invalid'`, so
   *  this is what tells "the payload is malformed" from "the machine said no".
   *  `'route'`: a command route's handler refused on its own account, with a
   *  refusal it wrote and not one a machine gave it. */
  source: 'schema' | 'guard' | 'route'
  /** A sentence for a person. Optional: a client may own the wording and key
   *  it by `code`. */
  message?: string
  /** Per-field problems. */
  issues?: RefusalIssue[]
}

/** Helpers handed to guards: everything actions get, plus `refuse`. */
export interface GuardHelpers<
  R = Record<string, any>,
  Code extends string = string,
  Lc extends Lifecycle = Lifecycle,
> extends ActionHelpers<R> {
  /** Record why this guard is refusing, and refuse. Always returns `false`, so
   *  `return refuse(...)` and `a(...) && b(...)` compose as plain booleans do.
   *  The first refusal recorded during one `send` is the one reported; it is
   *  dropped if a later candidate's guard passes. */
  refuse(code: Code, detail?: { message?: string; issues?: RefusalIssue[] }): false
  /** The claims of the session this machine belongs to, as they stand when
   *  the event is sent: the same claims `stator(c).claims<T>()` reads, or
   *  `undefined` for a session with none. A machine in an island belongs to
   *  no session and always gets `undefined`. A shared machine belongs to none
   *  either, and for one this is not a function: it reads `sender()`. */
  claims: [Lc] extends ['shared'] ? SharedMachineHasNoClaims : <T = Claims>() => T | undefined
}

/**
 * What `claims` is in a shared machine's guard, where calling it is a type
 * error. A shared machine belongs to no session, so there are no claims of
 * its own to read. Who sent the event is `sender()`, and a person's claims
 * are on it.
 */
export interface SharedMachineHasNoClaims {
  readonly 'a shared machine has no session of its own: read sender() for who sent the event': never
}

/**
 * Who sent one event. `claims` is `undefined` for a visitor with none.
 * `session` names the session the event came from, for an event a person's
 * browser or request sent: a reference that is not the session's id and that
 * stays the same when the id changes. It is absent when no session is behind
 * the event, as for one server code sent with claims of its choosing.
 */
export type Sender<T = unknown> =
  | { system: true }
  | { system: false; claims: T | undefined; session?: SessionRef }

/** A guard decides whether a transition may fire. Pure of (ctx, ev). A guard
 *  that says why it refuses calls `helpers.refuse(code, …)`, which returns
 *  `false`. A guard annotated with `ActionHelpers` still assigns. */
export type Guard<
  C,
  E extends EventObject,
  R = Record<string, any>,
  Code extends string = string,
  Lc extends Lifecycle = Lifecycle,
> = (ctx: C, ev: E, helpers: GuardHelpers<R, Code, Lc>) => boolean

/** Passed to an effect alongside the snapshots. `effectId` is unique per
 *  LOGICAL invocation — a re-invoked entry effect keeps its id, so threading it
 *  to external calls as an idempotency key holds across retries. `signal`
 *  aborts when the owning state is exited (entry effects only — command-role
 *  transition effects are never aborted); wire it into fetch/etc. to stop
 *  wasted work at the source. */
interface EffectMetaBase {
  effectId: string
  signal?: AbortSignal
  /** The session this effect runs for — set by the server host for SESSION
   *  machines only (shared machines and client islands have none). Lets an entry
   *  effect reload a durable fact by identity after a fresh start or a
   *  snapshot reset, with no client round trip: `loadCart(meta.session.claims<Me>().userId)`. */
  session?: EffectSession
}

/**
 * What an effect is handed beside the context. For a machine with a key it
 * carries `key`, the key of the instance the effect runs for, typed as the
 * key's schema gives it: `loadRows(meta.key)` in an entry effect is how an
 * instance fills itself. A machine with one instance has no `key`.
 *
 * Written with no argument, as in `(ctx, meta: EffectMeta) => …`, it fits an
 * effect of either kind of machine, and `key` is there or not.
 */
export type EffectMeta<Key = unknown> = EffectMetaBase &
  (unknown extends Key
    ? { key?: InstanceKey }
    : [Key] extends [undefined]
      ? // biome-ignore lint/complexity/noBannedTypes: nothing more for a machine with no key
        {}
      : { key: Key })

/**
 * What a shared machine's `load` answers: where the instance starts, as a
 * `seed` says it for a session machine, or `undefined` (or `null`) for a key
 * that names nothing. Then no instance is held, a page that names it is not
 * found, and an event sent to it is refused.
 */
export type Loaded<C, S extends string = string> = Seed<C, S> | undefined | null

/** What `load` is handed besides the key. */
export interface LoadContext {
  /** Aborted when the load has taken longer than the machine's `loadTimeout`.
   *  By then the request that waited has been failed and the answer will be
   *  thrown away, so pass it to the query or the fetch to stop the work. */
  signal: AbortSignal
}

/** The type of a machine's key as its schema gives it, `undefined` for a
 *  machine with one instance. */
export type KeyOf<K> = K extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<K> : undefined

/** The session an effect runs for. `claims` mirrors `stator(c).claims<T>()`:
 *  the app-defined claims as of the moment the effect started, or `undefined`.
 *  The session's id is not here: it is the session's credential and stays
 *  inside the framework. */
export interface EffectSession {
  claims<T = Claims>(): T | undefined
}

/** Where a session machine starts when it has no usable snapshot — a new
 *  session, or a snapshot reset. Returned by a def's `seed`, applied by the
 *  host before the first render: synchronous, no event, nothing on the wire.
 *  The sign-in case: claims say who this session is, so the machine starts
 *  in `authenticated` with the identity in context instead of flashing the
 *  sign-in form until an entry effect lands. */
export interface Seed<C, S extends string = string> {
  /** The state to start in instead of `initial`. Entered for real — its entry
   *  effect fires and its `after` timers arm, exactly as for any fresh start. */
  state?: S
  /** Merged over the default context. */
  context?: Partial<C>
}

/**
 * An effect: async I/O declared on a transition, run by the HOST after the
 * transition commits (the engine itself never performs I/O). Receives
 * commit-time `structuredClone` snapshots of context and event — never live
 * state — plus meta. Returns the completion event to dispatch (typed against
 * the machine's full event union), or null for fire-and-forget.
 *
 * Effects are infallible by construction: catch inside and return your
 * declared failure event. A throw is the runtime backstop — logged and
 * dropped, never a crash. See the engine-effects spec.
 *
 * Authoring note: annotate the effect's return type with your machine's event
 * union — `effect: async (ctx, ev, meta): Promise<Events | null> => …`.
 * TypeScript defers context-sensitive arrows during `defineMachine`'s generic
 * inference, so an unannotated return widens its event literals and fails to
 * typecheck (loudly — never silently unchecked). The annotation restores full
 * checking: an undeclared completion event type is a compile error.
 */
export type Effect<
  C,
  E extends EventObject,
  EAll extends EventObject = EventObject,
  Key = unknown,
> = (ctx: C, ev: E, meta: EffectMeta<Key> & SentBy) => Promise<EAll | null>

/** What a transition's effect is handed beside the rest of its `meta`: who
 *  sent the event the effect follows, as the guard and the action were told.
 *  A state's entry effect follows no event and has none. */
export interface SentBy {
  sender<T = Claims>(): Sender<T>
}

/**
 * A state ENTRY effect: async I/O the host schedules when a state is *entered* —
 * a fresh start at the initial state, or a transition that changes the state
 * value. Entry effects are the LOAD role: how a state gets its data. The host
 * may RE-INVOKE one on hydration when its completion never settled (a process
 * died mid-flight), and aborts its `meta.signal` when the state is exited — so
 * write them as re-runnable reads and put non-idempotent external writes in
 * transition effects (the command role) instead. Same host-scheduled, off-lock
 * pipeline as a transition `Effect`, minus the event argument (a state entry
 * has no triggering event). Returns the completion event to dispatch (annotate
 * the return with your machine's event union, exactly as for `Effect`), or null.
 */
export type EntryEffect<C, EAll extends EventObject = EventObject, Key = unknown> = (
  ctx: C,
  meta: EffectMeta<Key>,
) => Promise<EAll | null>

/**
 * A state timeout: after `delay` ms in the state, the host dispatches `send`.
 * Armed on entry, cancelled on exit — host-scheduled, in-memory, non-durable in
 * v1 (a restart drops armed timers). `delay` may depend on context. The trigger
 * is a *described* value, not a bare-ms key, so it can grow (dynamic delays now;
 * durable/cron schedules later) without a breaking change.
 */
export interface AfterEntry<C, EAll extends EventObject = EventObject> {
  delay: number | ((ctx: C) => number)
  send: EAll
}

/** A scheduled effect surfaced to the host: everything needed to run it and
 *  dispatch its completion. `run` closes over the commit-time snapshots; the
 *  host may pass an AbortSignal, forwarded to the effect's meta. `kind`
 *  carries the role split — entry = re-runnable load (abortable on state
 *  exit), transition = at-most-once command (never aborted, never re-run). */
export interface EffectInvocation {
  machineName: string
  effectId: string
  kind: 'entry' | 'transition'
  /** The owning state — set for entry effects, for exit-abort targeting. */
  stateKey?: string
  /** Run the effect. The host passes the abort signal and, for session
   *  machines, the session — merged into the effect's `meta`. */
  run: (signal?: AbortSignal, session?: EffectSession) => Promise<EventObject | null>
}

/** Object form of a transition. A bare `Action` is sugar for `{ do: fn }`.
 *  `E` is the event narrowed to this `on` key; `EAll` is the machine's full
 *  event union (what an effect's completion event is typed against). */
export interface TransitionConfig<
  C,
  E extends EventObject,
  S extends string,
  R = Record<string, any>,
  EAll extends EventObject = EventObject,
  Rc extends string = string,
  Key = unknown,
  Lc extends Lifecycle = Lifecycle,
> {
  /** Target state. Omit for a self-transition (action only, no state change). */
  to?: S
  /** Guard — transition is skipped if it returns false. `refuse`'s code is
   *  the machine's `refusals:` vocabulary (`string` when undeclared). */
  when?: Guard<C, E, R, Rc, Lc>
  /** Action — mutates the draft context. */
  do?: Action<C, E, R>
  /** Declared emit(s) to fire after the action commits. */
  emit?: string | string[]
  /** Async I/O, host-scheduled after commit. See `Effect`. */
  effect?: Effect<C, E, EAll, Key>
  /**
   * Where the page that asked goes once this transition has committed: a
   * path, or a function of the context as the action left it and the event.
   * `undefined` from the function sends it nowhere.
   *
   * The page that asked is the one whose event led here. That is the event
   * this transition handles, or the event whose effect completed with it,
   * however long the effect took. No other page reading the machine moves,
   * and an event with no page behind it (a timer, `boot`, `app.dispatch`)
   * moves nothing.
   */
  navigate?: string | ((ctx: C, ev: E) => string | undefined | null)
}

export type Transition<
  C,
  E extends EventObject,
  S extends string,
  R = Record<string, any>,
  EAll extends EventObject = EventObject,
  Rc extends string = string,
  Key = unknown,
  Lc extends Lifecycle = Lifecycle,
> = Action<C, E, R> | TransitionConfig<C, E, S, R, EAll, Rc, Key, Lc>

/** The `on` map: each event type maps to a transition (or an ordered array of
 *  guarded candidates — first whose `when` passes wins) whose action/guard see
 *  the event NARROWED to exactly that type.
 *
 *  The map itself is a plain mapped type, and the rule for a machine with no
 *  events is a second type beside it. Written as one conditional, the whole
 *  map would be worked out at once, peers and all, before a machine's
 *  `peers` function had been read to say what they are. */
export type OnMap<
  C,
  E extends EventObject,
  S extends string,
  R = Record<string, any>,
  Rc extends string = string,
  Key = unknown,
  Lc extends Lifecycle = Lifecycle,
> = {
  [K in E['type']]?:
    | Transition<C, Extract<E, { type: K }>, S, R, E, Rc, Key, Lc>
    | Array<Transition<C, Extract<E, { type: K }>, S, R, E, Rc, Key, Lc>>
} & NoEventsNoHandlers<E>

/** A machine that declares no events handles none: any key in its `on` is an
 *  event that is not in an `events()` map. */
type NoEventsNoHandlers<E> = [E] extends [never] ? { [type: string]: never } : unknown

export interface StateNode<
  C,
  E extends EventObject,
  S extends string,
  R = Record<string, any>,
  Rc extends string = string,
  Key = unknown,
  Lc extends Lifecycle = Lifecycle,
> {
  on?: OnMap<C, E, S, R, Rc, Key, Lc>
  /** Async I/O run on *entering* this state (a fresh start at the initial state,
   *  or a value-changing transition — never on hydration), host-scheduled like a
   *  transition effect. `EAll` is the machine's full event union. See
   *  `EntryEffect`. */
  entry?: EntryEffect<C, E, Key>
  /** State timeouts: each fires `send` after its `delay` ms in this state
   *  (armed on entry, cancelled on exit). See `AfterEntry`. */
  after?: AfterEntry<C, E>[]
  /**
   * A machine with a key only: an instance that enters this state is
   * finished. Its saved snapshot is deleted, and it leaves memory as soon as
   * no live page that named it is open, without waiting out its idle time.
   * The next reach of that key starts a new instance: from `load` when the
   * machine has one, and from the defaults when not. A final state is an end,
   * so it declares no `on`, `entry` or `after`.
   */
  final?: boolean
}

/** Payload selector runs synchronously AFTER the transition's action, so it
 *  sees post-mutation context. Pure of (ctx, ev). The event is typed `any`
 *  because an emit may fire from several transitions carrying different events;
 *  the originating event isn't statically pinned to one union member. (Tighter
 *  emit typing is tracked as an open question on the engine spec.) */
export interface EmitDeclaration<C, _E extends EventObject = EventObject> {
  payload?: (ctx: C, ev: any) => Record<string, unknown>
}

/** The names a definition announces under. Every string when it kept none. */
export type EmitNameOf<D> = D extends { readonly __emits?: { names: infer N; facts: infer P } }
  ? [N | keyof P] extends [never]
    ? string
    : (N | keyof P) & string
  : string

/** What one announcement carries. */
export type FactOf<D, Name extends string> = D extends {
  readonly __emits?: { names: unknown; facts: infer P }
}
  ? Name extends keyof P
    ? unknown extends P[Name]
      ? Record<never, never>
      : P[Name]
    : Record<never, never>
  : Record<string, unknown>

export type EmitsConfig<C, E extends EventObject> =
  | readonly string[]
  | Record<string, EmitDeclaration<C, E> | null>

/** A machine's capability classification. `serverPinned` means it may not be
 *  placed on the client; `reasons` explains why (surfaced in compile errors). */
export interface Capabilities {
  serverPinned: boolean
  reasons: string[]
}

/** Compact, engine-owned snapshot. Serializes for the Store (server sessions)
 *  and seeds a client actor on custom-element upgrade (hydration). */
export interface Snapshot<C> {
  /** State path. Depth-1 today (`['idle']`); extensible to hierarchy. */
  value: string[]
  context: C
  /** Epoch ms when the current state was entered. Lets a hydrating host re-arm
   *  `after` timers with elapsed credit (deadline = enteredAt + delay). Absent
   *  in pre-existing snapshots — hosts treat unknown as "restart full delay". */
  enteredAt?: number
  /** Present while the current state's entry effect has fired but its
   *  completion has not settled. A hydrating host uses it to re-invoke the
   *  effect (the load role is re-runnable by contract) instead of leaving the
   *  machine wedged waiting for a completion that died with another process. */
  pendingEntry?: { effectId: string }
  /** Snapshot format version, stamped by the host on persist. Absent ⇒ the
   *  original (current) format. Lets the shape itself evolve (hierarchy in
   *  `value`) with a known-old snapshot recognisable as such. */
  format?: number
  /** Code hash of the machine that wrote this snapshot, stamped by the host on
   *  persist. Hydration rejects a snapshot whose hash differs from the running
   *  machine's — sessions never outlive the code that made them. Absent
   *  (pre-existing snapshots) ⇒ mismatch. */
  code?: string
}

export type Lifecycle = 'shared' | 'session'

/** What a keyed collection announces: the keys written and the keys removed
 *  since it last announced, and whether its `ready` or `stale` changed. */
export interface CollectionKeys {
  readonly changed: readonly string[]
  readonly removed: readonly string[]
  readonly status: boolean
}

/** A keyed collection as a flow's source or a machine's peer. The engine
 *  knows it by shape and imports nothing: a `collection()` is one. */
export interface CollectionSource<V = any, Name extends string = string> {
  readonly name: Name
  readonly ready: boolean
  readonly stale: boolean
  get(key: string): V | undefined
  keys(): string[]
  subscribe(listener: (change: CollectionKeys) => void): () => void
}

/** A collection as a guard, an action or a selector sees it under `peers`:
 *  its records and its status, and no way to write. */
export interface CollectionPeer<V> {
  get(key: string): V | undefined
  keys(): string[]
  readonly ready: boolean
  readonly stale: boolean
}

/** What `peers:` takes: a machine, or a keyed collection. */
export type Peer = AnyMachineDef | CollectionSource | MachineAt<AnyMachineDef>

/**
 * What a machine's `peers` is worked out from, when it is written as a
 * function: who the machine is. A session machine is its session, and has
 * the session's claims. A machine with a key is one instance, and has its key.
 */
export type PeerWho<L extends Lifecycle = Lifecycle, K = undefined> = [L] extends ['session']
  ? { claims<T = Claims>(): T | undefined }
  : { readonly key: KeyOf<K> }

export interface MachineDef<
  C = any,
  E extends EventObject = any,
  S extends string = string,
  Sel extends SelectorMap<C> = SelectorMap<C>,
  Name extends string = string,
  Rc extends string = string,
> {
  readonly __isStatorMachine: true
  name: Name
  lifecycle: Lifecycle
  /** A shared machine's rule for who may reach it from a browser. Absent on a
   *  machine no browser reaches, and on a session machine, which its owner
   *  reaches. */
  access?: AccessRule
  /** A shared machine with an instance per key: the schema a key must fit.
   *  Absent on a machine with one instance. */
  key?: KeySchema
  /** Shared machines only: snapshot persists through the SharedStore across
   *  restarts (opt-in; see DefineMachineConfig.persist). */
  persist: boolean
  /** How long an instance with a key is kept once nobody needs it, in
   *  milliseconds, when the machine says. */
  idle?: number
  /** The machines this one consults (`peers:`). Normalized to `[]`. */
  peers: AnyMachineDef[]
  /** The machines it reads one instance of, each named by a key that is
   *  worked out from who the reader is. Normalized to `[]`. */
  keyedPeers: AnyMachineDef[]
  /** `peers:` as a function, when it was written as one. */
  peersOf?: (who: {
    claims?: <T = Claims>() => T | undefined
    key?: InstanceKey
  }) => readonly Peer[]
  /** Why `peers:` could not be asked when the machine was defined, until it
   *  is asked again. */
  peersPending?: unknown
  /** The keyed collections declared in `peers:`, kept apart so `peers` stays
   *  machines only. Normalized to `[]`. */
  collectionPeers: CollectionSource[]
  /** Event types no client may dispatch to `/__events` (server-generated only:
   *  effect completions, timers, cross-machine internals). Normalized to `[]`.
   *  Enforced with a 403 in production; the chart handles them normally. */
  serverOnly: readonly string[]
  /** Event type → what the machine declared for it with `events()`. Empty
   *  for a machine that declares none, and for a client `machine()`, whose
   *  events never cross the wire. The engine never reads it: a host validates
   *  with it where an event comes in from outside. */
  events: Readonly<Record<string, EventDef>>
  /** SESSION machines only: where to start from the session's claims when
   *  there is no usable snapshot (see `Seed`). Never consulted when a snapshot
   *  hydrates. */
  seed?: (session: EffectSession) => Seed<C, S> | undefined
  /** A shared machine's own way to fill an instance before anything reads it. */
  load?: (key: any, context: LoadContext) => Loaded<C, S> | Promise<Loaded<C, S>>
  /** How long a `load` may take, in milliseconds, when the machine says. */
  loadTimeout?: number
  /** Normalized: every declared emit, possibly with a payload selector. */
  emits: Record<string, EmitDeclaration<C, E>>
  selectors: Sel
  capabilities: Capabilities
  initial: string
  /** Engine internals — the transition graph (R erased post-construction; the
   *  reads typing that matters is enforced at the authoring callsite) and the
   *  initial context. */
  states: Record<string, StateNode<C, E, S>>
  /** Machine-level transitions — handlers consulted when the current state does
   *  not declare the event (state-scoped handlers take precedence). */
  on?: OnMap<C, E, S>
  context: C
  /** Type-level carriers — never read at runtime. */
  readonly __context: C
  readonly __event: E
  /** The refusal vocabulary (`refusals:`). Type-level only: `defineMachine`
   *  does not set it, so it is absent at runtime. Read it with `RefusalOf`. */
  readonly __refusal?: Rc
}

/** The "top type" for a machine def — used wherever a heterogeneous collection
 *  of machines is held (e.g. `peers`). `any` in the slots is deliberate:
 *  `MachineDef` is invariant in its context (context appears in contravariant
 *  action-parameter positions), so a specific `MachineDef<{...}>` is NOT
 *  assignable to `MachineDef<unknown>` — only `any` admits every concrete def.
 *  Callsite type-safety is recovered via `ReadsMap` inference, not here. */
export type AnyMachineDef = MachineDef<any, any, any, any, any, any>

/** The instance-facing shape of a machine: each selector exposed as a property
 *  carrying that selector's return type (callable if the selector returns a
 *  function). This is what `helpers.peers.<Name>` resolves to. */
export type InstanceOf<TDef extends AnyMachineDef> =
  TDef extends MachineDef<any, any, any, infer Sel, any>
    ? { readonly [K in keyof Sel]: ReturnType<Sel[K]> }
    : never

/** Build the typed `helpers.peers` map from a tuple of peers: keyed by each
 *  one's literal `name`, valued by a machine's instance type or a collection's
 *  read-only view. */
export type PeersMap<TPeers extends readonly Peer[]> = {
  [P in TPeers[number] as PeerName<P>]: P extends MachineAt<infer D extends AnyMachineDef>
    ? // One instance, named by a key that may name nothing.
      InstanceOf<D> | undefined
    : P extends AnyMachineDef
      ? InstanceOf<P>
      : P extends CollectionSource<infer V>
        ? CollectionPeer<V>
        : never
}

/** A collection is keyed by its name only when the name is known as a literal:
 *  `collection<Robot, 'robots'>({ name: 'robots' })`. */
type PeerName<P> =
  P extends MachineAt<infer D extends AnyMachineDef>
    ? D['name']
    : P extends AnyMachineDef
      ? P['name']
      : P extends CollectionSource
        ? string extends P['name']
          ? never
          : P['name']
        : never

/**
 * The `peers:` tuple as it must be written. A collection whose name is not a
 * literal type cannot be keyed under `peers`, and its place in the tuple
 * becomes the message that says how to fix it.
 */
export type NamedPeers<TPeers extends readonly Peer[]> = {
  [K in keyof TPeers]: TPeers[K] extends AnyMachineDef
    ? TPeers[K]
    : TPeers[K] extends CollectionSource
      ? string extends TPeers[K]['name']
        ? "A collection in peers needs its name as a type: collection<Robot, 'robots'>({ name: 'robots' })"
        : TPeers[K]
      : TPeers[K]
}

/** The event union a machine accepts — used to type machine-mediated dispatch
 *  (`dispatch(Machine, event)`) against the imported def. */
export type EventOf<D extends AnyMachineDef> =
  D extends MachineDef<any, infer E, any, any, any> ? E : never

/** What a def holds for one declared event. An object, so that what is known
 *  about an event can grow without the def changing shape. */
export interface EventDef {
  /** The payload's schema, or `null` when there is none to run: the event
   *  has no payload, or it was declared with `serverOnly<T>()`. */
  schema: StandardSchemaV1 | null
  /** Whether the event carries a payload. `false` for an event declared
   *  `null`, which a host reduces to `{ type }`. */
  payload: boolean
  /** Who may send it. `'server'`: the browser may not, and only server code
   *  raises it (marked `serverOnly` in the map, or named in the list). */
  trust: 'client' | 'server'
  /** True when the map said outright that a browser may send it, with
   *  `browserAllowed(…)`. A shared machine with an `access` rule requires it. */
  said?: boolean
}

/** The events a machine accepts as a sender outside it writes them. For a
 *  machine declared with `events()` each member is `{ type }` and its schema's
 *  input, which differs from `EventOf` wherever a schema transforms, coerces
 *  or defaults. For any other machine it is `EventOf`. */
export type EventInputOf<D extends AnyMachineDef> = InputEvent<EventOf<D>>

/** `any` stays `any`; a member made by `events()` becomes its input; a
 *  hand-written member is left alone. */
type InputEvent<E> = 0 extends 1 & E
  ? E
  : E extends unknown
    ? E extends { readonly [CHECKED]?: infer Mark }
      ? typeof CHECKED extends keyof E
        ? Mark extends readonly [infer In, unknown]
          ? [In] extends [SameAsOutput]
            ? { [K in keyof E as K extends typeof CHECKED ? never : K]: E[K] }
            : In
          : E
        : E
      : E
    : never

/** The events the browser may send a machine, as a sender writes them: those
 *  of a session machine, and of a shared machine that has an `access` rule.
 *  For a shared machine with none no event is assignable, so the compile
 *  error at the `send` or `dispatch` call reads as the instruction. */
export type BrowserEventOf<D extends AnyMachineDef> = D extends { lifecycle: 'shared' }
  ? D extends { access: AccessRule }
    ? EventInputOf<D>
    : SharedMachineClosed
  : EventInputOf<D>

export type SharedMachineClosed =
  'This shared machine has no access rule, so no browser reaches it: give it access: (claims) => … to say who may'

/**
 * Who may reach a shared machine from a browser: to show it on a page, to
 * hold a live connection to it, and to send it an event. It is given the
 * claims of the session asking, or `undefined` for a visitor with none, and
 * for a machine with a key, the key of the instance asked for.
 *
 * It answers from the claims alone and does nothing else, so it can be asked
 * again whenever a session changes. A fact that decides access, such as a
 * role, belongs in the claims. Server code is not asked: `boot`, an effect, a
 * timer and a peer act as the app itself.
 *
 * The claims are the app's own type, written on the rule's parameter.
 */
export type AccessRule = (claims: any, key: any) => boolean

declare const NOT_CHECKED: unique symbol
declare const NOT_REACHABLE: unique symbol

/**
 * A machine a request has named and not yet asked about. Its `access` rule
 * reads the visitor's claims, so it may refuse this one, and nothing can be
 * read from it until the request has asked: `request.canReach(machine)`
 * narrows it to the machine itself where the answer is yes.
 */
export interface AskCanReachFirst {
  readonly [NOT_CHECKED]: 'Ask request.canReach(machine) before reading this machine: its access rule may refuse this visitor'
}

/** A shared machine with no `access` rule, as a request sees it: nothing can
 *  be read from it, and there is no question to ask. */
export interface NoAccessRule {
  readonly [NOT_REACHABLE]: 'This shared machine has no access rule, so no page or route reads it: give it access: (claims) => … to say who may'
}

/**
 * What a request holds for a machine it names, given what it would hold with
 * no rule in the way (`Open`):
 *   - a session machine, or a shared machine whose rule takes no argument
 *     (`access: () => true`), is that, at once
 *   - a shared machine whose rule reads the claims is that or `AskCanReachFirst`,
 *     until the request asks
 *   - a shared machine with no rule is `NoAccessRule`
 */
export type Reached<D extends AnyMachineDef, Open> = D extends { lifecycle: 'shared' }
  ? [D['access']] extends [undefined]
    ? NoAccessRule
    : D['access'] extends () => boolean
      ? Open
      : Open | AskCanReachFirst
  : Open

/** The state-name union a machine declares (the keys of its `states`). Threads
 *  the literal names into `instance.state` so a template comparison
 *  (`read(m, s => s.state === 'ready')`) autocompletes and a typo is a compile
 *  error, instead of `state: string` swallowing it. */
export type StateNameOf<D extends AnyMachineDef> =
  D extends MachineDef<any, any, infer S, any, any> ? S : string

/** The refusal codes a machine declares with `refusals:`, or `string` when it
 *  declares none. Types `refuse`'s code in its guards and `refusal.code` on
 *  every dispatch result addressed to it. */
export type RefusalOf<D extends AnyMachineDef> =
  | CodesOrString<D extends MachineDef<any, any, any, any, any, infer Rc> ? Rc : string>
  | SchemaCode<EventOf<D>>

/** `'invalid'` for a machine that declares its events with `events()`: a
 *  payload that fails its schema is refused with that code, whatever the
 *  machine's own vocabulary. */
type SchemaCode<E> = 0 extends 1 & E
  ? never
  : E extends unknown
    ? typeof CHECKED extends keyof E
      ? 'invalid'
      : never
    : never

/** `string` for the `any` an `AnyMachineDef` carries, else the codes. */
type CodesOrString<Rc> = 0 extends 1 & Rc ? string : Rc

export function isStatorMachine(v: unknown): v is AnyMachineDef {
  return (
    typeof v === 'object' && v !== null && (v as Record<string, unknown>).__isStatorMachine === true
  )
}
