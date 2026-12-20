import { isUnlisted, readEvents } from './events.ts'
import type {
  AnyMachineDef,
  Capabilities,
  CollectionSource,
  CollectionSubscribeEntry,
  EffectSession,
  EmitDeclaration,
  EmitsConfig,
  EventObject,
  Lifecycle,
  MachineDef,
  NamedPeers,
  OnMap,
  Peer,
  PeersMap,
  Seed,
  SelectorMap,
  StateNode,
  SubscribeEntry,
} from './types.ts'

export interface DefineMachineConfig<
  C extends object,
  E extends EventObject,
  S extends string,
  Name extends string,
  TReads extends readonly Peer[],
  Sel extends SelectorMap<C, PeersMap<TReads>>,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
> {
  name: Name
  lifecycle: L
  /** Machines and keyed collections this one consults. Inferred as a tuple so
   *  `helpers.peers` is typed per peer (keyed by name: a machine's selectors,
   *  or a collection's read-only view). */
  peers?: TReads & NamedPeers<TReads>
  /** @deprecated Renamed `peers` (same meaning). Removed in 4.0. Declaring
   *  both is an error. */
  reads?: TReads
  /** Emits of other machines, and changes to keyed collections, delivered to
   *  this machine as events. */
  subscribes?: Array<SubscribeEntry | CollectionSubscribeEntry>
  /** The machine's events. Pass `events({ ... })`, a map of payload schemas
   *  keyed by event type: the event union is inferred from it, and a host
   *  validates with it where an event comes in from outside. `{} as MyEvents`
   *  still types the machine and declares no schemas. Actions/guards narrow
   *  per transition either way. */
  events?: E
  /** Event types no client may dispatch to `/__events`: effect completions
   *  (`CHARGE_APPROVED`), timer/`after:` events, cross-machine internals. A
   *  client POST of one is refused with 403. Typed against the event union,
   *  so a name that isn't a real event is a compile error.
   *
   *  @deprecated Mark the event in the `events()` map instead:
   *  `CHARGE_APPROVED: serverOnly<{ receiptId: string }>()`, or
   *  `serverOnly(schema)` when server code builds it from outside data. The
   *  list keeps working through 3.x, for a machine that still declares its
   *  events as a type, and is removed in a later major. */
  serverOnly?: readonly E['type'][]
  /** Typed refusal vocabulary. Pass `{} as 'invalid' | 'duplicate'` — a
   *  phantom carrier like `events`, read only for its type. `refuse`'s code in
   *  this machine's guards is then checked against it, and so is
   *  `refusal.code` on every dispatch result addressed to the machine.
   *  Omitted, codes are `string`. */
  refusals?: Rc
  /** SESSION machines only: where this session starts when it has no usable
   *  snapshot — a new session, or a snapshot reset after a deploy — given its
   *  claims (the same claims middleware reads with `stator(c).claims()`).
   *  Synchronous, applied before the first render, no event: return the state
   *  to start in and context to merge, or `undefined` to start at `initial`
   *  with the defaults. The sign-in case: claims name the user, so return
   *  `{ state: 'authenticated', context: { userId } }` and the session never
   *  shows the sign-in form it already passed. Never consulted when a snapshot
   *  hydrates — the snapshot is the state. Facts that need I/O still belong in
   *  an entry effect (`meta.session`). */
  seed?: (session: EffectSession) => Seed<C, NoInfer<S>> | undefined
  emits?: EmitsConfig<C, E>
  context: C
  initial: NoInfer<S>
  /** Transitions see `helpers.peers` typed as `PeersMap<TReads>`.
   *
   *  The state union S is inferred from this map's KEYS and nowhere else —
   *  every interior S position (`to:`, the machine-level `on:`) is NoInfer.
   *  Without that, `to:` string literals become competing inference
   *  candidates, and whenever they don't happen to cover every state the
   *  union silently collapses to the covered subset. */
  states: Record<S, StateNode<C, E, NoInfer<S>, PeersMap<TReads>, NoInfer<Rc>>>
  /** Machine-level transitions: handlers that apply in ANY state, consulted only
   *  when the current state does not declare the event (a state-scoped handler
   *  always wins). The home for a completion event whose handling must not depend
   *  on an unrelated machine-wide state — e.g. a per-record save completing while
   *  the machine is busy reloading the collection. Without this, such a
   *  completion is dropped wherever the current state has no handler for it. */
  on?: OnMap<C, E, NoInfer<S>, PeersMap<TReads>, NoInfer<Rc>>
  selectors?: Sel
  /** APP machines only: persist this machine's snapshot through the AppStore
   *  so its state survives restarts. Opt-in — caches and other
   *  reset-on-restart machines should leave it off. Session machines always
   *  persist through the session Store; setting this on one is an error. */
  persist?: boolean
}

function normalizeEmits<C, E extends EventObject>(
  emits: EmitsConfig<C, E> | undefined,
): Record<string, EmitDeclaration<C, E>> {
  if (!emits) return {}
  const out: Record<string, EmitDeclaration<C, E>> = {}
  if (Array.isArray(emits)) {
    for (const name of emits) out[name] = {}
    return out
  }
  for (const [name, decl] of Object.entries(
    emits as Record<string, EmitDeclaration<C, E> | null>,
  )) {
    out[name] = decl ?? {}
  }
  return out
}

// The peers array each def owns. A def's deprecated `reads` alias is not
// enumerable, so a def spread back into `defineMachine` brings its array under
// `peers` only.
const carriedPeers = new WeakSet<object>()

/**
 * The peers a config declares, under `peers` or its deprecated old name
 * `reads`, copied so the def owns its array.
 *
 * Both names set to different arrays is an error when the author wrote both.
 * It is not one when `peers` holds a def's own array: that came from a spread
 * (`{ ...Base, reads: [Other] }`, the 3.0 way to override), so `reads` is
 * what the author wrote. `{ ...Base, peers: anything }` sets one name and
 * never gets here, whatever array it passes.
 */
function declaredPeers(
  name: string,
  peers: readonly Peer[] | undefined,
  reads: readonly Peer[] | undefined,
): Peer[] {
  let declared = peers ?? reads ?? []
  if (peers !== undefined && reads !== undefined && peers !== reads) {
    if (carriedPeers.has(peers)) declared = reads
    else if (!carriedPeers.has(reads)) {
      throw new Error(
        `stator: machine "${name}" got both peers and reads — keep peers (reads is its old name).`,
      )
    }
  }
  const own = [...declared]
  carriedPeers.add(own)
  return own
}

/** Make a def's deprecated alias non-enumerable: still readable as
 *  `def.reads`, but `{ ...def }` copies the new name alone. */
function hideAlias<T extends object>(def: T, key: keyof T & string): T {
  return Object.defineProperty(def, key, { enumerable: false })
}

/**
 * Derive the machine's capability classification.
 *
 * Initial heuristic (refined in the full capability pass): a machine is
 * server-pinned if it declares a peer — cross-machine reads can't be
 * resolved in the browser. A pure context/states/selectors machine with no
 * peers is portable (the client-model spike's reads-free counter ran
 * client-side for exactly this reason). Secrets and cross-session emit are
 * future inputs to this function; they're noted as TODO, not silently ignored.
 */
function computeCapabilities(
  reads: readonly AnyMachineDef[],
  collections: readonly CollectionSource[],
): Capabilities {
  const reasons: string[] = []
  for (const r of reads) {
    reasons.push(`reads machine "${r.name}" (cross-machine reads resolve server-side only)`)
  }
  for (const c of collections) {
    reasons.push(`reads collection "${c.name}" (a collection is held on the server)`)
  }
  // TODO(capability-pass): also flag secret access and cross-session emit.
  return { serverPinned: reasons.length > 0, reasons }
}

/**
 * A machine that declares its events with a map declares every event it
 * names: each `on` key, each `after` send, each `subscribes` delivery and
 * each `serverOnly` name. The types already say so for all but a cast and a
 * `subscribes` string; this is the same rule at definition, so the mistake
 * stops the server starting and is not found by the first request that
 * sends the event.
 */
function requireDeclared(
  config: {
    name: string
    states: Record<string, { on?: object; after?: Array<{ send: { type: string } }> }>
    on?: object
    subscribes?: Array<SubscribeEntry | CollectionSubscribeEntry>
    serverOnly?: readonly string[]
  },
  declared: Record<string, unknown>,
): void {
  const named = new Set<string>(Object.keys(config.on ?? {}))
  for (const state of Object.values(config.states)) {
    for (const type of Object.keys(state.on ?? {})) named.add(type)
    for (const timer of state.after ?? []) named.add(timer.send.type)
  }
  for (const s of config.subscribes ?? []) {
    // A function names its event when it runs, which is too late to check here.
    if (typeof s.dispatch === 'function') continue
    named.add(typeof s.dispatch === 'string' ? s.dispatch : s.dispatch.type)
  }
  for (const type of config.serverOnly ?? []) named.add(type)
  const missing = [...named].filter((type) => !Object.hasOwn(declared, type)).sort()
  if (missing.length > 0) {
    throw new Error(
      `stator: machine "${config.name}" names ${missing.map((t) => `"${t}"`).join(', ')} ` +
        `but its events() map does not declare ${missing.length === 1 ? 'it' : 'them'}. ` +
        'Add each to the map (null for an event with no payload).',
    )
  }
}

/** Whether a peer or a subscription's source is a keyed collection, told by
 *  shape. */
function isCollectionSource(value: unknown): value is CollectionSource {
  const v = value as { __isStatorMachine?: unknown; subscribe?: unknown } | null | undefined
  return v != null && v.__isStatorMachine !== true && typeof v.subscribe === 'function'
}

/** Whether a subscription's source is a keyed collection. A source that is
 *  missing altogether is left with the machine entries, where the store
 *  explains it as the circular import it usually is. */
function fromCollection(
  entry: SubscribeEntry | CollectionSubscribeEntry,
): entry is CollectionSubscribeEntry {
  return isCollectionSource(entry.from)
}

function collectionSubscribes(
  machine: string,
  entries: Array<SubscribeEntry | CollectionSubscribeEntry>,
): CollectionSubscribeEntry[] {
  const out = entries.filter(fromCollection)
  for (const entry of out) {
    if ('event' in entry && entry.event !== undefined) {
      throw new Error(
        `stator: machine "${machine}" subscribes to collection "${entry.from.name}" with an ` +
          '`event`. A collection has no emits to name: drop `event`, and the machine is ' +
          'delivered the keys that changed.',
      )
    }
    if (typeof entry.dispatch !== 'string' && typeof entry.dispatch !== 'function') {
      throw new Error(
        `stator: machine "${machine}" subscribes to collection "${entry.from.name}" — ` +
          '`dispatch` is an event type, or a function from the change to an event or null.',
      )
    }
  }
  return out
}

export function defineMachine<
  C extends object,
  E extends EventObject = EventObject,
  S extends string = string,
  Name extends string = string,
  const TReads extends readonly Peer[] = readonly [],
  Sel extends SelectorMap<C, PeersMap<TReads>> = SelectorMap<C, PeersMap<TReads>>,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
>(
  config: DefineMachineConfig<C, E, S, Name, TReads, Sel, L, Rc>,
): MachineDef<C, E, S, Sel, Name, Rc> & { lifecycle: L } {
  const declared = declaredPeers(config.name, config.peers, config.reads)
  const collectionPeers = declared.filter(isCollectionSource)
  // The def's own array, which a spread def carries back in: narrowed in
  // place so it stays the array `declaredPeers` knows.
  const reads = declared as AnyMachineDef[]
  for (let i = reads.length - 1; i >= 0; i--) {
    if (isCollectionSource(reads[i])) reads.splice(i, 1)
  }
  for (const c of collectionPeers) {
    if (reads.some((r) => r.name === c.name)) {
      throw new Error(
        `stator: machine "${config.name}" has a machine and a collection both named ` +
          `"${c.name}" in peers. They would share one key under \`peers\`: rename one.`,
      )
    }
  }
  if (config.persist && config.lifecycle === 'session') {
    throw new Error(
      `stator: machine "${config.name}" sets persist: true but is session-lifecycle — ` +
        `session machines always persist through the session Store. ` +
        `\`persist\` opts an APP machine into AppStore persistence.`,
    )
  }
  if (config.seed && config.lifecycle !== 'session') {
    throw new Error(
      `stator: machine "${config.name}" declares seed but is ${config.lifecycle}-lifecycle — ` +
        `seed starts a SESSION machine from its claims, which an app machine does not have.`,
    )
  }
  const events = readEvents(config.events, config.serverOnly ?? [])
  if (events && !isUnlisted(events)) requireDeclared(config, events)
  const marked = Object.entries(events ?? {}).flatMap(([type, e]) =>
    e.trust === 'server' ? [type] : [],
  )
  const serverOnly = [...new Set([...(config.serverOnly ?? []), ...marked])]
  const def = {
    __isStatorMachine: true as const,
    name: config.name,
    lifecycle: config.lifecycle,
    persist: config.persist ?? false,
    peers: reads,
    reads,
    collectionPeers,
    subscribes: (config.subscribes ?? []).filter((s) => !fromCollection(s)) as SubscribeEntry[],
    collectionSubscribes: collectionSubscribes(config.name, config.subscribes ?? []),
    serverOnly,
    ...(events ? { events } : {}),
    ...(config.seed ? { seed: config.seed as MachineDef<C, E, S, Sel, Name, Rc>['seed'] } : {}),
    emits: normalizeEmits<C, E>(config.emits),
    selectors: (config.selectors ?? {}) as Sel,
    capabilities: computeCapabilities(reads, collectionPeers),
    initial: config.initial,
    states: config.states as Record<string, StateNode<C, E, S>>,
    on: config.on as OnMap<C, E, S> | undefined,
    context: config.context,
    __context: undefined as unknown as C,
    __event: undefined as unknown as E,
  }
  return hideAlias(def, 'reads')
}
