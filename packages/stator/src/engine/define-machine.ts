import { type DeclaredOnly, isUnlisted, noEvents, readEvents, type SaysWhoSends } from './events.ts'
import { isMachineAt, type KeySchema, type MachineAt } from './instance.ts'
import type { AccessClaims } from './register.ts'
import type { StandardSchemaV1 } from './standard-schema.ts'
import type {
  AnyMachineDef,
  Capabilities,
  CollectionSource,
  EffectSession,
  EmitDeclaration,
  EmitsConfig,
  EventObject,
  KeyOf,
  Lifecycle,
  LoadContext,
  Loaded,
  MachineDef,
  NamedPeers,
  OnMap,
  Peer,
  PeersMap,
  PeerWho,
  Seed,
  SelectorMap,
  StateNode,
} from './types.ts'

/** The event union where it is used and must not be inferred: the handlers,
 *  timers and effects of a chart are typed by what `events` declared and add
 *  nothing to it. (`NoInfer` cannot do this here: a union inside it does not
 *  distribute, so a handler's event would narrow to `never`.) */
type Declared<E> = E & {}

/** Every peer a machine names: those of its list and those of its function. */
type AllPeers<A extends readonly Peer[], F extends readonly Peer[]> = readonly [...A, ...F]

export interface DefineMachineConfig<
  C extends object,
  E extends EventObject,
  S extends string,
  Name extends string,
  TReads extends readonly Peer[],
  Sel extends SelectorMap<C, PeersMap<AllPeers<TReads, TFn>>>,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
  Acc extends ((claims: AccessClaims, key: KeyOf<NoInfer<K>>) => boolean) | undefined = undefined,
  K extends KeySchema | undefined = undefined,
  EmN extends string = never,
  EmP = Record<never, never>,
  TFn extends readonly Peer[] = readonly [],
> {
  name: Name
  lifecycle: L
  /** SHARED machines only: a schema for a key, which gives the machine an
   *  instance per key in place of its one. `Machine.at(key)` names one, an
   *  instance starts when something first reaches it, and its effects are
   *  handed the key as `meta.key`. A key is a string or a number. */
  key?: K
  /** SHARED machines only: who may reach this machine from a browser, to show
   *  it on a page, hold a live connection to it or send it an event:
   *  `access: (claims) => claims?.role === 'admin'`, or `() => true` for a
   *  machine anyone may reach. With none, no browser reaches it, and it is
   *  the app's own: `boot`, effects, timers and peers still read it and send
   *  to it. What a browser may send is then each event's own matter: mark the
   *  ones only server code sends with `serverOnly()`. */
  access?: Acc
  /** Machines and keyed collections this one consults. Inferred as a tuple so
   *  `helpers.peers` is typed per peer (keyed by name: a machine's selectors,
   *  or a collection's read-only view). */
  /** A list, or a function of who the machine is, where a peer is one
   *  instance of a machine with a key: `peers: (who) => [OrgPlan.at(who.key)]`,
   *  or for a session machine `OrgPlan.at(who.claims<Staff>()?.org)`. The
   *  list names the same machines whoever asks: only the keys differ. */
  peers?:
    | (readonly [...TReads] & NamedPeers<TReads>)
    | ((who: PeerWho<NoInfer<L>, NoInfer<K>>) => TFn)
  /** The machine's events: `events({ ... })`, a map of payload schemas keyed
   *  by event type. It is the only way a machine is given events. Guards,
   *  actions and effects are typed from the map, a handler for an event the
   *  map does not declare is an error, and a host validates with it where an
   *  event comes in from outside. A machine with no `events` handles none. */
  events?: E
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
  /**
   * SHARED machines only: fill an instance before anything reads it. It is
   * given the key, may await, and answers where the instance starts:
   *
   *     load: async (key) => ({ state: 'ready', context: { rows: await rowsOf(key) } })
   *
   * The framework awaits it when an instance is first reached, before the
   * page that named it renders, so no page is drawn from an instance that is
   * still empty. Answering `undefined` says the key names nothing: no
   * instance is held, a page that names it is not found, and an event sent
   * to it is refused. A machine with one instance is loaded when the app
   * starts, and is given no key.
   *
   * A load that throws fails the request that waited for it, and the next
   * request asks again. So does one that takes longer than `loadTimeout`.
   * The second argument carries a `signal` that is aborted then:
   *
   *     load: async (key, { signal }) => ({ context: { rows: await rowsOf(key, signal) } })
   */
  load?: (
    key: KeyOf<NoInfer<K>>,
    context: LoadContext,
  ) => Loaded<NoInfer<C>, NoInfer<S>> | Promise<Loaded<NoInfer<C>, NoInfer<S>>>
  /** How long `load` may take, in milliseconds. Ten seconds when not given.
   *  Past it the request that waited is failed, as if `load` had thrown, and
   *  the next request asks again. When the app starts, it stops the start. */
  loadTimeout?: number
  /** What the machine announces: names alone, or each name with what it
   *  carries. The definition keeps both, for whatever hears it. */
  emits?:
    | readonly EmN[]
    // biome-ignore lint/suspicious/noExplicitAny: an emit may fire from several transitions, each with its own event
    | { [N in keyof EmP]: { payload?: (ctx: NoInfer<C>, ev: any) => EmP[N] } | null }
  context: C
  initial: NoInfer<S>
  /** Transitions see `helpers.peers` typed as `PeersMap<TReads>`.
   *
   *  The state union S is inferred from this map's KEYS and nowhere else —
   *  every interior S position (`to:`, the machine-level `on:`) is NoInfer.
   *  Without that, `to:` string literals become competing inference
   *  candidates, and whenever they don't happen to cover every state the
   *  union silently collapses to the covered subset. */
  states: Record<
    S,
    StateNode<
      C,
      Declared<E>,
      NoInfer<S>,
      PeersMap<AllPeers<TReads, TFn>>,
      NoInfer<Rc>,
      NoInfer<KeyOf<K>>,
      NoInfer<L>
    >
  >
  /** Machine-level transitions: handlers that apply in ANY state, consulted only
   *  when the current state does not declare the event (a state-scoped handler
   *  always wins). The home for a completion event whose handling must not depend
   *  on an unrelated machine-wide state — e.g. a per-record save completing while
   *  the machine is busy reloading the collection. Without this, such a
   *  completion is dropped wherever the current state has no handler for it. */
  on?: OnMap<
    C,
    Declared<E>,
    NoInfer<S>,
    PeersMap<AllPeers<TReads, TFn>>,
    NoInfer<Rc>,
    NoInfer<KeyOf<K>>,
    NoInfer<L>
  >
  selectors?: Sel
  /** SHARED machines only: persist this machine's snapshot through the SharedStore
   *  so its state survives restarts. Opt-in — caches and other
   *  reset-on-restart machines should leave it off. Session machines always
   *  persist through the session Store; setting this on one is an error.
   *  For a machine with a key, each instance is saved under its own id and
   *  read back when the instance is next reached. */
  persist?: boolean
  /**
   * How long an instance of a machine with a key is kept once nobody needs
   * it, in milliseconds. A minute when not given.
   *
   * An instance is needed while a live page that named it is open and while
   * one of its effects is running. After that, and this long after it was
   * last reached, it is let go: its timers are cancelled and it leaves
   * memory. The next reach brings it back, from its snapshot when the
   * machine has `persist` and from `load` otherwise, so what `load` does not
   * answer starts again from the defaults.
   *
   * Only a machine with `persist` or `load` lets its instances go. One with
   * neither has nothing to bring them back from, and keeps them until the
   * process ends.
   */
  idle?: number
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

/**
 * The peers a config declares, copied so the def owns its array. `reads` was
 * the name before 3.1 and is gone: a config that still has it is told so,
 * since a plain JavaScript app has no type to say it.
 */
function declaredPeers(
  name: string,
  config: { peers?: readonly Peer[] | ((who: never) => readonly Peer[]) },
): Peer[] {
  if ('reads' in config) {
    throw new Error(
      `stator: machine "${name}" declares reads, which was renamed peers in 3.1 and removed ` +
        'in 4.0. Rename the key: peers: [...]. In an action, guard or selector, helpers.reads ' +
        'is helpers.peers.',
    )
  }
  if (typeof config.peers !== 'function') return [...(config.peers ?? [])]
  // Which machines are read is the same whoever asks, so it is learnt here by
  // asking as nobody: no claims and no key.
  return [...config.peers({ claims: () => undefined, key: undefined } as never)]
}

interface SortedPeers {
  reads: AnyMachineDef[]
  keyedPeers: AnyMachineDef[]
  collectionPeers: CollectionSource[]
}

/** An error this module wrote, which is passed on as it is. */
const isOurs = (err: unknown): boolean => err instanceof Error && err.message.startsWith('stator:')

/** A declared list as the three kinds a definition keeps apart. */
function sortPeers(name: string, declared: Peer[]): SortedPeers {
  const collectionPeers = declared.filter(isCollectionSource)
  const keyedPeers = declared
    .filter((peer): peer is MachineAt<AnyMachineDef> => isMachineAt(peer))
    .map((at) => at.def)
  const reads = declared.filter(
    (peer) => !isCollectionSource(peer) && !isMachineAt(peer),
  ) as AnyMachineDef[]
  for (const peer of keyedPeers) {
    if (
      reads.some((r) => r.name === peer.name) ||
      keyedPeers.filter((k) => k === peer).length > 1
    ) {
      throw new Error(
        `stator: machine "${name}" names "${peer.name}" in peers more than once. One ` +
          'name under `peers` is one machine, or one instance of it.',
      )
    }
  }
  for (const c of collectionPeers) {
    if (reads.some((r) => r.name === c.name)) {
      throw new Error(
        `stator: machine "${name}" has a machine and a collection both named ` +
          `"${c.name}" in peers. They would share one key under \`peers\`: rename one.`,
      )
    }
  }
  return { reads, keyedPeers, collectionPeers }
}

/**
 * Learn a machine's peers where defining it could not, because a machine it
 * names was not defined yet. Called once every machine of the app is. A
 * machine whose list was learnt when it was defined is left as it is.
 */
export function settlePeers(def: AnyMachineDef): void {
  if (def.peersPending === undefined || !def.peersOf) return
  let declared: Peer[]
  try {
    declared = [...def.peersOf({ claims: () => undefined })]
  } catch (err) {
    throw new Error(
      `stator: machine "${def.name}" could not say which machines it reads.\n` +
        `  Its peers function threw when asked with no claims and no key: ${String(err)}\n` +
        '  It must name the same machines whoever asks. Let a key be absent, as in ' +
        'Machine.at(who.claims<T>()?.org).',
    )
  }
  const sorted = sortPeers(def.name, declared)
  def.peers.push(...sorted.reads)
  def.keyedPeers.push(...sorted.keyedPeers)
  def.collectionPeers.push(...sorted.collectionPeers)
  def.capabilities = computeCapabilities(def.peers, def.collectionPeers)
  def.peersPending = undefined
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
 * names: each `on` key, each `after` send and each `serverOnly` name. The
 * types already say so for all but a cast; this is the same rule at
 * definition, so the mistake
 * stops the server starting and is not found by the first request that
 * sends the event.
 */
function requireDeclared(
  config: {
    name: string
    states: Record<string, { on?: object; after?: Array<{ send: { type: string } }> }>
    on?: object
  },
  declared: Record<string, unknown>,
  hasMap: boolean,
): void {
  const named = new Set<string>(Object.keys(config.on ?? {}))
  for (const state of Object.values(config.states)) {
    for (const type of Object.keys(state.on ?? {})) named.add(type)
    for (const timer of state.after ?? []) named.add(timer.send.type)
  }
  const missing = [...named].filter((type) => !Object.hasOwn(declared, type)).sort()
  if (missing.length > 0) {
    const names = missing.map((t) => `"${t}"`).join(', ')
    throw new Error(
      hasMap
        ? `stator: machine "${config.name}" names ${names} but its events() map does not ` +
            `declare ${missing.length === 1 ? 'it' : 'them'}. Add each to the map (null for an ` +
            'event with no payload).'
        : `stator: machine "${config.name}" names ${names} and declares no events. Give it ` +
            'events: events({ … }), with a schema for each event, null for one with no ' +
            'payload, or serverOnly<T>() for one only server code raises.',
    )
  }
}

/** Whether a peer is a keyed collection, told by shape. */
function isCollectionSource(value: unknown): value is CollectionSource {
  const v = value as { __isStatorMachine?: unknown; subscribe?: unknown } | null | undefined
  return v != null && v.__isStatorMachine !== true && typeof v.subscribe === 'function'
}

export function defineMachine<
  C extends object,
  E extends EventObject = never,
  S extends string = string,
  Name extends string = string,
  const TReads extends readonly Peer[] = readonly [],
  const TFn extends readonly Peer[] = readonly [],
  Sel extends SelectorMap<C, PeersMap<AllPeers<TReads, TFn>>> = SelectorMap<
    C,
    PeersMap<AllPeers<TReads, TFn>>
  >,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
  Acc extends ((claims: AccessClaims, key: KeyOf<NoInfer<K>>) => boolean) | undefined = undefined,
  K extends KeySchema | undefined = undefined,
  const EmN extends string = never,
  EmP = Record<never, never>,
>(
  config: DefineMachineConfig<C, E, S, Name, TReads, Sel, L, Rc, Acc, K, EmN, EmP, TFn> &
    DeclaredOnly<E> &
    SaysWhoSends<E>,
): Defined<
  MachineDef<C, E, S, Sel, Name, Rc> & {
    lifecycle: L
    access: Acc
    key: K
    readonly __emits?: { names: EmN; facts: EmP }
  },
  K
> {
  // A machine named in `peers` may not be defined yet, when its module and
  // this one import each other. Then the list is asked for again once every
  // machine is, by `settlePeers`, which is where two machines that read each
  // other are told so by name.
  let sorted: SortedPeers = { reads: [], keyedPeers: [], collectionPeers: [] }
  let peersPending: unknown
  try {
    sorted = sortPeers(config.name, declaredPeers(config.name, config))
  } catch (err) {
    if (typeof config.peers !== 'function' || isOurs(err)) throw err
    peersPending = err
  }
  const { reads, keyedPeers, collectionPeers } = sorted
  if ((config.lifecycle as string) === 'app') {
    throw new Error(
      `stator: machine "${config.name}" has lifecycle: 'app', which 4.0 renamed. Write ` +
        "lifecycle: 'shared'. A shared machine says who may reach it from a browser with " +
        'access: (claims) => …, and with none no browser reaches it: no page shows it and ' +
        'it takes no event from one. A machine a page shows to everyone writes ' +
        'access: () => true. A machine with a rule marks each event in its events() map: ' +
        'browserAllowed(schema) for one a page sends, serverOnly<T>() for one only the server sends.',
    )
  }
  if (config.access !== undefined && config.lifecycle === 'session') {
    throw new Error(
      `stator: machine "${config.name}" declares access but is session-lifecycle. A session ` +
        'machine is reached by the session it belongs to and by nobody else, so it has no ' +
        'rule to write. What its owner may do is a guard, which reads claims().',
    )
  }
  if (config.name.includes('[')) {
    throw new Error(
      `stator: machine "${config.name}" has a [ in its name. An instance of a machine with a ` +
        'key is named by the machine and the key in brackets, so a name cannot hold one.',
    )
  }
  if (config.key !== undefined) {
    if (config.lifecycle === 'session') {
      throw new Error(
        `stator: machine "${config.name}" declares a key but is session-lifecycle. A session ` +
          'machine has one instance per session already. A key is for a shared machine.',
      )
    }
    if (typeof (config.key as { '~standard'?: unknown })['~standard'] !== 'object') {
      throw new Error(
        `stator: machine "${config.name}" has a key that is not a schema. Write a schema for ` +
          'the key, as for an event: key: v.string().',
      )
    }
  }
  for (const [stateName, node] of Object.entries(config.states) as [string, StateNode<C, E, S>][]) {
    if (!node.final) continue
    if (!config.key) {
      throw new Error(
        `stator: machine "${config.name}" marks state "${stateName}" final but has no key. ` +
          'A final state finishes one instance of a machine with a key.',
      )
    }
    if (node.on || node.entry || node.after) {
      throw new Error(
        `stator: machine "${config.name}" marks state "${stateName}" final, and gives it ` +
          'on, entry or after. A final state is where an instance ends: it declares nothing more.',
      )
    }
  }
  if (config.idle !== undefined) {
    if (!config.key) {
      throw new Error(
        `stator: machine "${config.name}" declares idle but has no key. A machine with one ` +
          'instance is held for as long as the app runs. idle is for a machine with a key.',
      )
    }
    if (!config.persist && !config.load) {
      throw new Error(
        `stator: machine "${config.name}" declares idle with neither persist nor load, so an ` +
          'instance it let go could not come back as it was. Give it one of them.',
      )
    }
    if (!Number.isFinite(config.idle) || config.idle <= 0) {
      throw new Error(
        `stator: machine "${config.name}" has an idle that is not a number of milliseconds ` +
          'above zero.',
      )
    }
  }
  if (config.access !== undefined && typeof config.access !== 'function') {
    throw new Error(
      `stator: machine "${config.name}" has an access that is not a function. Write ` +
        'access: (claims) => …, which answers whether a session with those claims may reach it.',
    )
  }
  if (config.load !== undefined && config.lifecycle === 'session') {
    throw new Error(
      `stator: machine "${config.name}" declares load but is session-lifecycle. A session ` +
        'machine starts from its claims, with seed. load is for a shared machine.',
    )
  }
  if (config.load !== undefined && typeof config.load !== 'function') {
    throw new Error(`stator: machine "${config.name}" has a load that is not a function.`)
  }
  // A machine with a key that anyone may reach would start an instance for
  if (config.loadTimeout !== undefined) {
    if (config.load === undefined) {
      throw new Error(
        `stator: machine "${config.name}" declares loadTimeout but has no load to time.`,
      )
    }
    if (!Number.isFinite(config.loadTimeout) || config.loadTimeout <= 0) {
      throw new Error(
        `stator: machine "${config.name}" has a loadTimeout that is not a number of ` +
          'milliseconds above zero.',
      )
    }
  }
  // A browser names the key. Something has to say which keys this visitor
  // may bring an instance into being for: a `load` that answers undefined
  // for a key that names nothing, or an `access` rule that is given the key
  // to check. A rule that takes the claims alone admits a visitor to every
  // key they care to type.
  if (config.key && config.access && config.access.length < 2 && !config.load) {
    throw new Error(
      `stator: machine "${config.name}" has a key, and nothing says which keys a visitor may ` +
        `reach. Its access rule ${config.access.length === 0 ? 'takes no claims' : 'takes the claims and not the key'}, ` +
        'so anyone it lets in could bring an instance into being for any key they make up. ' +
        'Give it a load, which answers undefined for a key that names nothing, or have the ' +
        'rule take the key and check it: access: (claims, key) => claims?.org === key.',
    )
  }
  if (config.persist && config.lifecycle === 'session') {
    throw new Error(
      `stator: machine "${config.name}" sets persist: true but is session-lifecycle — ` +
        `session machines always persist through the session Store. ` +
        `\`persist\` opts a SHARED machine into SharedStore persistence.`,
    )
  }
  if (config.seed && config.lifecycle !== 'session') {
    throw new Error(
      `stator: machine "${config.name}" declares seed but is ${config.lifecycle}-lifecycle — ` +
        `seed starts a SESSION machine from its claims, which a shared machine does not have.`,
    )
  }
  const given = (config as { events?: unknown }).events
  const read = readEvents(given)
  if (given !== undefined && read === undefined) {
    throw new Error(
      `stator: machine "${config.name}" was given events that events() did not make. A ` +
        "machine's events are declared with events({ … }) from '@statorjs/stator/machine': " +
        'a type alone (`{} as Events`) gives the server nothing to check a payload against.',
    )
  }
  const events = read ?? noEvents()
  // Each event says who sends it, so that no event is open to a browser
  // without anyone having decided. A session machine's events are its own
  // session's to send, and an effect's completion is not among them.
  {
    const unsaid = Object.entries(events)
      .filter(([, def]) => def.trust === 'client' && def.said !== true)
      .map(([type]) => type)
    if (unsaid.length > 0) {
      const one = unsaid[0]
      throw new Error(
        `stator: machine "${config.name}" has ${unsaid.length === 1 ? 'an event that does' : `${unsaid.length} events that do`} ` +
          `not say who sends ${unsaid.length === 1 ? 'it' : 'them'}: ${unsaid.join(', ')}.\n` +
          `  For an event a page, a form or an island sends, write ${one}: browserAllowed(schema), ` +
          'or browserAllowed() for one with no payload.\n' +
          `  For an event only the server sends (an effect's completion, a timer, a flow), ` +
          `write ${one}: serverOnly<Payload>().\n` +
          '  browserAllowed() opens the event to every browser that can reach the machine. ' +
          'Who among them may commit it is still the guard on its transition.',
      )
    }
  }
  if ('subscribes' in config) {
    throw new Error(
      `stator: machine "${config.name}" declares \`subscribes\`, which a machine no longer ` +
        'has. What happens between machines is written in a flow: export one from a file in ' +
        'flows/, with defineFlow({ from, event, send }) from @statorjs/stator/server.',
    )
  }
  if (!isUnlisted(events)) requireDeclared(config, events, read !== undefined)
  const serverOnly = Object.entries(events).flatMap(([type, e]) =>
    e.trust === 'server' ? [type] : [],
  )
  // The list a 3.x machine named its server-only events in. A def spread back
  // in carries the one it was given, which says nothing new.
  const listed = (config as { serverOnly?: readonly string[] }).serverOnly ?? []
  const unmarked = listed.filter((type) => !serverOnly.includes(type))
  if (unmarked.length > 0) {
    throw new Error(
      `stator: machine "${config.name}" lists ${unmarked.map((t) => `"${t}"`).join(', ')} in ` +
        'serverOnly, which was removed in 4.0. Mark the event in its events() map instead: ' +
        'serverOnly<{ … }>(), or serverOnly(schema) to keep a schema.',
    )
  }
  const def = {
    __isStatorMachine: true as const,
    name: config.name,
    lifecycle: config.lifecycle,
    persist: config.persist ?? false,
    ...(config.idle !== undefined ? { idle: config.idle } : {}),
    ...(config.access ? { access: config.access } : {}),
    ...(config.key ? { key: config.key } : {}),
    ...(config.load ? { load: config.load } : {}),
    ...(config.loadTimeout !== undefined ? { loadTimeout: config.loadTimeout } : {}),
    peers: reads,
    keyedPeers,
    ...(typeof config.peers === 'function' ? { peersOf: config.peers } : {}),
    ...(peersPending !== undefined ? { peersPending } : {}),
    collectionPeers,
    serverOnly,
    events,
    ...(config.seed ? { seed: config.seed as MachineDef<C, E, S, Sel, Name, Rc>['seed'] } : {}),
    emits: normalizeEmits<C, E>(config.emits as EmitsConfig<C, E> | undefined),
    selectors: (config.selectors ?? {}) as Sel,
    capabilities: computeCapabilities(reads, collectionPeers),
    initial: config.initial,
    states: config.states as Record<string, StateNode<C, E, S>>,
    on: config.on as OnMap<C, E, S> | undefined,
    context: config.context,
    __context: undefined as unknown as C,
    __event: undefined as unknown as E,
  }
  if (config.key) {
    // The key is carried as it was given. It is checked against the schema
    // where the instance is reached, so a key from a URL that does not fit
    // is a refusal there and not a throw here.
    ;(def as { at?: unknown }).at = (key: unknown) => ({ __statorMachineAt: true, def, key })
  }
  return def as never
}

/** A definition as `defineMachine` returns it: with `at(key)` when it has a key. */
export type Defined<D, K extends KeySchema | undefined> = [K] extends [KeySchema]
  ? D & {
      /** One instance of this machine: `Orders.at(orgId)`. With no key to
       *  give, as for a visitor whose claims name none, it names nothing: a
       *  page that names it may reach nothing, and `canReach` says no. */
      at(): MachineAt<D, undefined>
      at<const Given extends StandardSchemaV1.InferInput<K> | null | undefined>(
        key: Given,
      ): MachineAt<D, Given>
    }
  : D
