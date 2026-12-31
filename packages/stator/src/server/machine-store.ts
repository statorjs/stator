import type { Collection } from '../collection/collection.ts'
import { Sessions } from '../engine/flow.ts'
import {
  checkKey,
  createActor,
  type EffectInvocation,
  type InstanceKey,
  instanceId,
  isMachineAt,
  type Loaded,
  machineNameOf,
  type Snapshot,
  settlePeers,
} from '../engine/index.ts'
import { announceExisting, setMachineHandler } from './collection-delivery.ts'
import type { AnyMachineDef } from './define-machine.ts'
import { recordNavigate, stampOrigin } from './dispatch-context.ts'
import { abortEntryEffects, hasEffectInFlight, isEffectInFlight } from './effects.ts'
import { announceCollectionChange, hearFlows, type NamedFlow } from './flows.ts'
import { createInstanceProxy, type InstanceHandle, idForProxy } from './instance-proxy.ts'
import { scopedLogger } from './logger.ts'
import { serverReadsResolver } from './reads-helpers.ts'
import { RESERVED_KEY_PREFIX } from './session.ts'
import { ExpiringStore } from './session-expiry.ts'
import { expireSession } from './sessions.ts'
import { InMemorySharedStore, type SharedStore } from './shared-store.ts'
import { reconcileSnapshot, stampSnapshot } from './snapshot-policy.ts'
import { closeSessionConnections, forgetPresenceOf, isInstanceWatched } from './sse.ts'
import type { Store } from './store.ts'
import { APP_SCOPE, armAfterTimers, cancelAfterTimers, cancelTimersOf } from './timers.ts'

const storeLog = scopedLogger('machine-store')

/** The most instances one machine with a key holds. A request that would
 *  start one more is refused, so a client that walks keys it is allowed to
 *  reach cannot fill the process. */
export const MAX_INSTANCES_PER_MACHINE = 10_000

/** How long an instance with a key is kept once nobody needs it, when its
 *  machine does not say. Long enough to cover a reload and a move from one
 *  page to the next. */
export const DEFAULT_IDLE_MS = 60_000

/** How long a `load` may take when its machine does not say. */
export const DEFAULT_LOAD_TIMEOUT_MS = 10_000

/** A `load` did not answer in the time its machine allows. */
export class LoadTimedOut extends Error {
  constructor(
    readonly instance: string,
    readonly ms: number,
  ) {
    super(
      `stator: the load for ${instance} did not answer within ${ms}ms. The request that ` +
        'waited for it is failed and the next one asks again. Set loadTimeout on the machine ' +
        'if its load needs longer.',
    )
    this.name = 'LoadTimedOut'
  }
}

/** How many instances deep a reader's peers may themselves read peers. A
 *  chain is a few long: a document, its folder, the folder's owner. */
export const MAX_PEER_DEPTH = 16

/**
 * Instances that read one another in a circle, so that making one ready
 * waits on making itself ready. It is thrown where the circle closes, and
 * every instance in it fails to load: the request that asked is failed, and
 * nothing waits.
 */
export class PeerCycle extends Error {
  constructor(
    /** The instances in the order each one's peer led to the next. */
    readonly chain: readonly string[],
    tooDeep = false,
  ) {
    super(
      tooDeep
        ? `stator: peers read peers ${MAX_PEER_DEPTH} instances deep, which is taken for a chain ` +
            `that never ends: ${chain.slice(0, 4).join(' → ')} → … → ${chain.at(-1)}. Each ` +
            'instance is loaded before the one that reads it, so a chain this long is every ' +
            'request waiting on all of it.'
        : `stator: these instances read one another in a circle: ${chain.join(' → ')}. Each ` +
            'is made ready before the one that reads it, so none of them can start. One of ' +
            'them must not name the other in peers: what both need belongs in one machine, ' +
            'or in a third that both read.',
    )
    this.name = 'PeerCycle'
  }
}

/**
 * Machine registry + long-lived shared-machine actors + persistence adapter.
 *
 * Session-lifecycle machine actors are *not* held here anymore — they are
 * created transiently inside a SessionRuntime per request, hydrated from
 * the Store, and dropped when the request completes. This keeps server
 * memory bounded by (open SSE connections + active in-flight requests)
 * rather than (every session ever seen).
 */
export class MachineStore {
  /** Every shared instance, by its id: a machine's name, with the key after
   *  it for a machine that has one. */
  private sharedInstances = new Map<string, InstanceHandle>()
  /** How many instances each machine with a key holds. */
  private instanceCounts = new Map<string, number>()
  private defs = new Map<string, AnyMachineDef>()

  /** Default per-session TTL in seconds. Applied on every persistTouched
   *  so a session stays alive as long as the user keeps interacting; idle
   *  sessions expire as a whole. Adapters honor this on `set()`. */
  readonly sessionTtlSeconds: number

  /** Persistence for `persist: true` SHARED machines (no TTL, one blob per
   *  machine). Defaults to in-memory (restart-wipe) — pass RedisSharedStore for
   *  durable app state. */
  readonly sharedStore: SharedStore

  /** Host-injected scheduler for shared-machine effects (see server/effects.ts
   *  wireAppEffects). Set after construction to avoid an import cycle;
   *  unwired effects are dropped loudly. */
  private appEffectScheduler: ((invocation: EffectInvocation) => void) | null = null

  /** The session store, with a timer set for when the next session is due. */
  readonly persistence: ExpiringStore

  constructor(
    defs: AnyMachineDef[],
    persistence: Store,
    opts?: { sessionTtlSeconds?: number; sharedStore?: SharedStore; flows?: NamedFlow[] },
  ) {
    // A store that was built over another one's, as dev builds one on an
    // edit, starts from the store the app configured.
    const configured = persistence instanceof ExpiringStore ? persistence.inner : persistence
    for (const method of ['renameSession', 'expiresAt', 'sessionIds', 'sessionsDue'] as const) {
      if (typeof configured[method] !== 'function') {
        throw new Error(
          `stator: the session store has no ${method}() method, which a session store must ` +
            'have. See the Store interface: renameSession moves a session to a new id, ' +
            'expiresAt says when one is due, sessionIds lists the sessions held, and ' +
            'sessionsDue says which are due, soonest first.',
        )
      }
    }
    this.persistence = new ExpiringStore(configured)
    this.persistence.onDue = async (sessionId) => {
      await expireSession(this, sessionId)
    }
    this.sessionTtlSeconds = opts?.sessionTtlSeconds ?? 86400
    this.flows = opts?.flows ?? []
    this.sharedStore = opts?.sharedStore ?? new InMemorySharedStore()
    for (const method of ['load', 'save', 'delete'] as const) {
      if (typeof this.sharedStore[method] !== 'function') {
        throw new Error(
          `stator: the shared store has no ${method}() method, which a shared store must ` +
            'have. See the SharedStore interface: load, save and delete each take the name ' +
            'a snapshot is kept under. They were loadAppMachine, saveAppMachine and ' +
            'deleteAppMachine.',
        )
      }
    }
    for (const def of defs) {
      if (def.name.startsWith(RESERVED_KEY_PREFIX)) {
        throw new Error(
          `stator: machine name "${def.name}" is reserved — the "${RESERVED_KEY_PREFIX}" ` +
            `prefix is framework-only (it namespaces per-session storage keys like claims)`,
        )
      }
      if (this.defs.has(def.name)) {
        throw new Error(`stator: duplicate machine name "${def.name}"`)
      }
      this.defs.set(def.name, def)
    }
    for (const def of this.defs.values()) settlePeers(def)
    this.refusePeerCircles()
    this.indexFlows()
    this.validatePeers()
    this.buildReaderIndex()
  }

  /** Reverse index over `reads:`: for each machine, which machines' SELECTORS
   *  may derive from it. Drives touched-set expansion so display state that
   *  reads across machines re-diffs when its dependencies change. */
  private readersBySource = new Map<string, string[]>()

  private buildReaderIndex(): void {
    for (const def of this.defs.values()) {
      for (const r of [...def.peers, ...def.keyedPeers]) {
        let list = this.readersBySource.get(r.name)
        if (!list) {
          list = []
          this.readersBySource.set(r.name, list)
        }
        list.push(def.name)
      }
    }
  }

  /**
   * Expand a touched set through the reverse-reads graph (transitively):
   * if A's selectors read B and B changed, A's bindings must re-diff even
   * though A's own state didn't move. Returns the expansion (machines whose
   * DERIVED views changed) separately from the direct touches — callers
   * scope them differently (derived session machines re-diff for every
   * connection, no rehydration; direct session touches belong to one
   * session).
   */
  expandTouchedForRecompute(touched: ReadonlySet<string>): {
    all: Set<string>
    derived: Set<string>
  } {
    const all = new Set(touched)
    const derived = new Set<string>()
    const queue = [...touched]
    while (queue.length > 0) {
      const name = queue.shift()!
      // A reader of one instance is indexed under the machine's name.
      for (const reader of this.readersBySource.get(name) ??
        this.readersBySource.get(machineNameOf(name)) ??
        []) {
        if (!all.has(reader)) {
          all.add(reader)
          derived.add(reader)
          queue.push(reader)
        }
      }
    }
    return { all, derived }
  }

  /** A machine with a key is read one instance at a time, so a peer has to
   *  say which. */
  private validatePeers(): void {
    for (const def of this.defs.values()) {
      for (const peer of def.peers) {
        if (peer?.key) {
          throw new Error(
            `stator: machine "${def.name}" names "${peer.name}" in peers, and "${peer.name}" ` +
              `has a key. Say which instance it reads: peers: (who) => [${peer.name}.at(…)].`,
          )
        }
      }
    }
  }

  async bootSharedMachines(): Promise<void> {
    for (const def of this.defs.values()) {
      // A machine with a key starts an instance when something first reaches it.
      if (def.lifecycle !== 'shared' || def.key || this.sharedInstances.has(def.name)) continue
      const snapshot = def.persist ? await this.loadAppSnapshot(def.name) : undefined
      // A machine with one instance is loaded here, when the app starts. A
      // saved snapshot is the state, and `load` is not asked.
      const loaded =
        snapshot === undefined && def.load
          ? await this.runLoad(def, def.name, undefined)
          : undefined
      await this.bindPeers(def, def.name, undefined)
      this.startShared(def, def.name, undefined, snapshot, loaded ?? undefined)
    }
    await this.wireCollections()
  }

  /** Start one instance of a shared machine and hold it under its id. */
  private startShared(
    def: AnyMachineDef,
    id: string,
    key: InstanceKey | undefined,
    snapshot?: Snapshot<object>,
    /** Where a fresh instance starts, as its `load` answered. */
    loaded?: { state?: string; context?: object },
  ): InstanceHandle {
    const actor = createActor(def, {
      snapshot,
      ...(key === undefined ? {} : { instance: { id, key } }),
      resolveHelpers: serverReadsResolver(def, (name) => this.boundPeer(id, name)),
      // App effects run through the host scheduler wired by
      // wireAppEffects (server/effects.ts) — injected post-construction
      // to avoid an import cycle. Unwired: dropped loudly rather than
      // half-run without fan-out or persistence.
      onNavigate: recordNavigate,
      onEffect: (invocation) => {
        stampOrigin(invocation)
        if (this.appEffectScheduler) this.appEffectScheduler(invocation)
        else
          storeLog.warn(
            { machine: invocation.machineName, effectId: invocation.effectId },
            'shared-machine effect dropped — no scheduler wired (call wireAppEffects(store))',
          )
      },
      // `after` state timeouts, at app scope: arm on entry, cancel on exit.
      // Timers live in the process-wide registry (server/timers.ts) and fire
      // through dispatch — no session, wall-clock only (revalidation,
      // circuit breakers). See armAfterTimers.
      onStateEnter: (stateKey, ctx) =>
        armAfterTimers(this, APP_SCOPE, def, stateKey, ctx, undefined, id),
      onStateExit: (stateKey) => {
        cancelAfterTimers(APP_SCOPE, id, stateKey)
        abortEntryEffects(APP_SCOPE, id, stateKey)
      },
      // A persisted shared machine restoring at boot gets the same work-
      // lifetime semantics as a hydrating session machine: timers re-arm
      // with elapsed credit, and an unsettled entry effect re-invokes
      // (fresh process ⇒ nothing can be in flight, but the check keeps the
      // contract uniform).
      onStateRestore: (stateKey, ctx, info) => {
        armAfterTimers(
          this,
          APP_SCOPE,
          def,
          stateKey,
          ctx,
          { restore: true, enteredAt: info.enteredAt },
          id,
        )
        if (info.pendingEntry && !isEffectInFlight(info.pendingEntry.effectId)) {
          info.refireEntry()
        }
      },
    })
    if (loaded && snapshot === undefined) actor.seed(loaded.context ?? {}, loaded.state)
    actor.start()
    hearFlows(this, def, actor, id)
    const handle = createInstanceProxy(
      def,
      actor,
      // Shared machines resolve selector reads among shared instances only:
      // "which session?" has no answer here.
      (name) =>
        this.peerBindings.get(id)?.has(name)
          ? this.boundPeer(id, name)
          : this.sharedInstance(name)?.proxy,
      id,
    )
    this.sharedInstances.set(id, handle)
    return handle
  }

  /** For each instance that reads a peer by key: which instance that is. */
  private readonly peerBindings = new Map<string, Map<string, string | undefined>>()
  /** For each instance read as a peer: the instances reading it, which keep
   *  it in memory for as long as they are. */
  private readonly heldAsPeer = new Map<string, Set<string>>()

  /**
   * Work out which instance each of a machine's keyed peers is for one
   * reader, from the reader's own key, and make each ready before the reader
   * starts. A key that is absent, or that names nothing, leaves the peer
   * absent.
   */
  private async bindPeers(
    def: AnyMachineDef,
    id: string,
    key: InstanceKey | undefined,
    /** This reader and the readers whose peers led to it, outermost first. */
    readers: readonly string[] = [id],
  ): Promise<void> {
    if (!def.peersOf || def.keyedPeers.length === 0) return
    const bound = new Map<string, string | undefined>()
    for (const peer of def.peersOf({ key })) {
      if (!isMachineAt(peer)) continue
      const peerDef = peer.def as AnyMachineDef
      const reached =
        peer.key == null ? undefined : await this.reachLoaded(peerDef, peer.key, readers)
      const peerId = reached && 'proxy' in reached ? idForProxy(reached.proxy) : undefined
      bound.set(peerDef.name, peerId)
      if (peerId) {
        const readers = this.heldAsPeer.get(peerId) ?? new Set<string>()
        readers.add(id)
        this.heldAsPeer.set(peerId, readers)
      }
    }
    this.peerBindings.set(id, bound)
  }

  private boundPeer(readerId: string, name: string): unknown {
    const peerId = this.peerBindings.get(readerId)?.get(name)
    return peerId === undefined ? undefined : this.sharedInstances.get(peerId)?.proxy
  }

  /** A reader that leaves memory no longer keeps the instances it read. */
  private unbindPeers(readerId: string): void {
    for (const peerId of this.peerBindings.get(readerId)?.values() ?? []) {
      if (peerId !== undefined) this.heldAsPeer.get(peerId)?.delete(readerId)
    }
    this.peerBindings.delete(readerId)
  }

  /**
   * Ask a machine's `load` where an instance starts, for no longer than the
   * machine allows. A load that never answers would otherwise hold every
   * request that reaches the instance, and the start of the app for a machine
   * with one. Past the time the wait is given up with `LoadTimedOut` and the
   * signal `load` was handed is aborted. The work itself cannot be stopped
   * from here, so whatever it answers afterwards is thrown away.
   */
  private async runLoad(
    def: AnyMachineDef,
    id: string,
    key: InstanceKey | undefined,
  ): Promise<Loaded<object>> {
    const load = def.load
    if (!load) return undefined
    const ms = def.loadTimeout ?? DEFAULT_LOAD_TIMEOUT_MS
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new LoadTimedOut(id, ms)
        storeLog.error({ machine: def.name, instance: id, ms }, 'a load took too long')
        abort.abort(error)
        reject(error)
      }, ms)
    })
    // Started inside a promise so that a load that throws before it awaits is
    // a failed load like any other.
    const work = Promise.resolve().then(() => load(key, { signal: abort.signal }))
    // A load that fails after its time is up has no one left to tell.
    work.catch(() => {})
    try {
      return await Promise.race([work, expired])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Loads under way, by instance id, so that two requests that reach one
   *  instance at once wait for one load. */
  private loading = new Map<
    string,
    Promise<InstanceHandle | { refused: string } | { missing: true }>
  >()

  /**
   * The instance of a machine with a key, brought into memory if nothing
   * holds it: from its saved snapshot when the machine has `persist` and one
   * is saved, from `load` otherwise, and from the defaults when it has
   * neither. Whatever it takes is awaited before the instance is held, so
   * nothing reads one that is still empty.
   *
   * `refused` when the key does not fit the machine's schema, and when the
   * machine holds as many instances as it may and none can be let go.
   * `missing` when `load` answered that the key names nothing, and then
   * nothing is held.
   */
  async reachLoaded(
    def: AnyMachineDef,
    rawKey: unknown,
    /** The instances already being made ready for whoever asks: each is a
     *  reader whose peer led here. Only the store passes one. */
    readers: readonly string[] = [],
  ): Promise<InstanceHandle | { refused: string } | { missing: true }> {
    if (!def.key) {
      throw new Error(
        `stator: machine "${def.name}" has no key, so it has one instance and is named by ` +
          'itself: drop the .at(…).',
      )
    }
    const checked = checkKey(def.key, rawKey)
    if ('refused' in checked) return checked
    const id = instanceId(def.name, checked.key)
    const held = this.sharedInstances.get(id)
    if (held) {
      this.needed(def, id)
      return held
    }
    // A reader that is still being made ready cannot be read by its own
    // peer: each would wait for the other, and neither would ever start.
    if (readers.includes(id)) throw new PeerCycle([...readers, id])
    if (readers.length >= MAX_PEER_DEPTH) throw new PeerCycle([...readers, id], true)
    const under = this.loading.get(id)
    if (under) return under
    if ((this.instanceCounts.get(def.name) ?? 0) >= MAX_INSTANCES_PER_MACHINE) {
      if (!this.makeRoom(def)) {
        storeLog.error(
          { machine: def.name, limit: MAX_INSTANCES_PER_MACHINE },
          'a machine with a key holds as many instances as it may: a new key is refused',
        )
        return { refused: 'too many instances' }
      }
    }
    const start = (snapshot?: Snapshot<object>, loaded?: Loaded<object>) => {
      // An event sent by server code could have started the instance while
      // this one was being read.
      const now = this.sharedInstances.get(id)
      if (now) return now
      this.instanceCounts.set(def.name, (this.instanceCounts.get(def.name) ?? 0) + 1)
      const handle = this.startShared(def, id, checked.key, snapshot, loaded ?? undefined)
      this.needed(def, id)
      return handle
    }
    // Nothing to wait for: the instance starts from the defaults, at once.
    if (!def.persist && !def.load && def.keyedPeers.length === 0) return start()
    const started = (async () => {
      // A saved snapshot is the state, and `load` is not asked.
      await this.releasing.get(id)
      await this.bindPeers(def, id, checked.key, [...readers, id])
      const snapshot = def.persist ? await this.loadAppSnapshot(id) : undefined
      if (snapshot !== undefined || !def.load) return start(snapshot)
      const loaded = await this.runLoad(def, id, checked.key)
      if (loaded === undefined || loaded === null) return { missing: true as const }
      return start(undefined, loaded)
    })().finally(() => this.loading.delete(id))
    this.loading.set(id, started)
    return started
  }

  /** When each instance that can be let go was last reached, and the timer
   *  that asks whether it is still needed. */
  private lastNeeded = new Map<string, number>()
  private idleTimers = new Map<string, ReturnType<typeof setTimeout>>()

  /** An instance can be let go when something can bring it back. */
  private canRelease(def: AnyMachineDef): boolean {
    return def.key !== undefined && (def.persist || def.load !== undefined)
  }

  /** Something reached this instance, so it is kept for its idle time more. */
  private needed(def: AnyMachineDef, id: string): void {
    if (!this.canRelease(def)) return
    // A finished instance is on its way out, and a reach does not keep it.
    const held = this.sharedInstances.get(id)
    if (held && this.isFinished(held)) return
    this.lastNeeded.set(id, Date.now())
    if (this.idleTimers.has(id)) return
    const ms = def.idle ?? DEFAULT_IDLE_MS
    const ask = (wait: number): void => {
      const timer = setTimeout(() => {
        this.idleTimers.delete(id)
        if (!this.sharedInstances.has(id)) return
        const since = Date.now() - (this.lastNeeded.get(id) ?? 0)
        if (since < ms) ask(ms - since)
        else if (this.inUse(id)) ask(ms)
        else this.release(id)
      }, wait)
      // Waiting to let an instance go is no reason to keep the process up.
      ;(timer as unknown as { unref?: () => void }).unref?.()
      this.idleTimers.set(id, timer)
    }
    ask(ms)
  }

  /** Whether an instance stands in a state its machine marks final. */
  private isFinished(handle: InstanceHandle): boolean {
    return handle.actor.getSnapshot().value.some((state) => handle.def.states[state]?.final)
  }

  /** How often a finished instance that is still in use is asked after. */
  private static readonly FINISHED_ASK_MS = 250

  /** Let a finished instance go as soon as it is not in use. A live page
   *  that named it goes on showing where it ended until that page closes. */
  private finish(id: string): void {
    const waiting = this.idleTimers.get(id)
    if (waiting) clearTimeout(waiting)
    const ask = (): void => {
      const timer = setTimeout(() => {
        this.idleTimers.delete(id)
        const handle = this.sharedInstances.get(id)
        if (!handle) return
        if (this.inUse(id)) ask()
        else this.release(id)
      }, MachineStore.FINISHED_ASK_MS)
      ;(timer as unknown as { unref?: () => void }).unref?.()
      this.idleTimers.set(id, timer)
    }
    ask()
  }

  /** An event was delivered to an instance that is held, so it is kept for
   *  its idle time more. */
  keep(id: string): void {
    const handle = this.sharedInstances.get(id)
    if (handle) this.needed(handle.def, id)
  }

  /** A live page that named the instance is open, or one of its effects is
   *  running, or it is being read in. */
  private inUse(id: string): boolean {
    return (
      isInstanceWatched(id) ||
      hasEffectInFlight(APP_SCOPE, id) ||
      this.loading.has(id) ||
      (this.heldAsPeer.get(id)?.size ?? 0) > 0
    )
  }

  /**
   * Let an instance go: cancel its timers, stop it and drop it from memory.
   * A machine with `persist` saved its snapshot when it last changed, and it
   * is saved once more here. The next reach brings the instance back.
   */
  private release(id: string): void {
    const handle = this.sharedInstances.get(id)
    if (!handle) return
    const def = handle.def
    const snapshot = handle.actor.getPersistedSnapshot()
    for (const stateKey of snapshot.value) {
      cancelAfterTimers(APP_SCOPE, id, stateKey)
      abortEntryEffects(APP_SCOPE, id, stateKey)
    }
    handle.actor.stop()
    this.sharedInstances.delete(id)
    this.unbindPeers(id)
    this.lastNeeded.delete(id)
    const timer = this.idleTimers.get(id)
    if (timer) clearTimeout(timer)
    this.idleTimers.delete(id)
    this.instanceCounts.set(def.name, Math.max(0, (this.instanceCounts.get(def.name) ?? 1) - 1))
    storeLog.debug({ instance: id }, 'an instance nobody needs was let go')
    if (def.persist && !snapshot.value.some((state) => def.states[state]?.final)) {
      // While the save is under way a reach waits for it, so it cannot read
      // the snapshot from before.
      const saved = this.sharedStore
        .save(id, stampSnapshot(def, snapshot))
        .catch((err) => {
          storeLog.error({ instance: id, err: String(err) }, 'saving a released instance failed')
        })
        .finally(() => {
          if (this.releasing.get(id) === saved) this.releasing.delete(id)
        })
      this.releasing.set(id, saved)
    }
  }

  /** Saves of instances just let go, by id. */
  private releasing = new Map<string, Promise<void>>()

  /** At the limit, let go the instance of this machine that has gone longest
   *  without being reached and is not in use. `false` when there is none. */
  private makeRoom(def: AnyMachineDef): boolean {
    if (!this.canRelease(def)) return false
    let oldest: string | undefined
    let at = Number.POSITIVE_INFINITY
    for (const [id, handle] of this.sharedInstances) {
      if (handle.def !== def || this.inUse(id)) continue
      const last = this.lastNeeded.get(id) ?? 0
      if (last < at) {
        at = last
        oldest = id
      }
    }
    if (oldest === undefined) return false
    this.release(oldest)
    return true
  }

  /** Stop asking after instances, expiring sessions and running `after`
   *  timers: for a store that is being replaced or shut down. Nothing is let
   *  go, and nothing more will be. */
  stopReleasing(): void {
    for (const timer of this.idleTimers.values()) clearTimeout(timer)
    this.idleTimers.clear()
    cancelTimersOf(this)
    forgetPresenceOf(this)
    this.persistence.stop()
  }

  /**
   * Hand each collection the flows that hear it and the machines that read
   * it, then tell those flows what the collection already holds. A store
   * built after the records arrived, as every store is when dev rebuilds
   * one, would otherwise wait for the next change to learn of any of them.
   */
  private async wireCollections(): Promise<void> {
    const sources = new Map<Collection<unknown>, { hears: boolean; readers: string[] }>()
    const entry = (source: Collection<unknown>) => {
      let found = sources.get(source)
      if (!found) {
        found = { hears: false, readers: [] }
        sources.set(source, found)
      }
      return found
    }
    for (const { flow } of this.flows) {
      if (flow.collection) entry(flow.collection as Collection<unknown>).hears = true
    }
    // A machine that names the collection in `peers` is not sent anything.
    // Its selectors derive from the collection, so its bindings are re-run.
    for (const def of this.defs.values()) {
      for (const peer of def.collectionPeers)
        entry(peer as Collection<unknown>).readers.push(def.name)
    }
    for (const [source, { hears, readers }] of sources) {
      setMachineHandler(source, (change) => {
        // Filled as the flows run. It is read once `settled` has.
        const touched = new Set<string>()
        const settled = hears
          ? announceCollectionChange(this, source.name, change, touched)
          : Promise.resolve()
        return { touched, settled, readers }
      })
      if (hears && source.ready) await announceExisting(source)
    }
  }

  /** Load + validate a persisted app snapshot. Corrupt or unloadable state
   *  logs loud and boots fresh — restart-fresh is the safe default. */
  private async loadAppSnapshot(name: string): Promise<Snapshot<object> | undefined> {
    try {
      const raw = await this.sharedStore.load(name)
      if (raw === null) return undefined
      const snap = raw as Snapshot<object>
      if (!Array.isArray(snap.value) || typeof snap.context !== 'object' || snap.context === null) {
        throw new Error('snapshot shape invalid (expected { value: string[], context: object })')
      }
      // Hydration policy: written by different code / newer format / vanished
      // state ⇒ boot fresh (logged by the policy).
      const def = this.defs.get(machineNameOf(name))
      return def ? reconcileSnapshot(def, snap, APP_SCOPE) : snap
    } catch (err) {
      storeLog.error(
        { machine: name, err: String(err) },
        'persisted shared-machine snapshot unusable — booting fresh',
      )
      return undefined
    }
  }

  /** Install the app-effect scheduler (see server/effects.ts wireAppEffects). */
  setAppEffectScheduler(scheduler: (invocation: EffectInvocation) => void): void {
    this.appEffectScheduler = scheduler
  }

  /** Persist one shared machine's snapshot, if it opted in. Safe no-op for
   *  session machines, non-persist shared machines, and unknown names — callers
   *  pass raw touched-set entries. */
  async persistSharedMachine(name: string): Promise<void> {
    const def = this.defs.get(machineNameOf(name))
    if (def?.lifecycle !== 'shared') return
    const handle = this.sharedInstances.get(name)
    if (!handle) return
    // An instance in a final state is finished: nothing of it is kept, and
    // it leaves memory once nobody is looking at it.
    if (this.isFinished(handle)) {
      this.finish(name)
      if (def.persist) await this.sharedStore.delete(name)
      return
    }
    if (!def.persist) return
    await this.sharedStore.save(name, stampSnapshot(def, handle.actor.getPersistedSnapshot()))
  }

  /**
   * Machines that name one another in `peers` by key, round in a circle. An
   * instance is made ready before whatever reads it, so the instances of
   * such machines would each wait for the other and none would start. Said
   * here, when the app starts, with the machines by name.
   */
  private refusePeerCircles(): void {
    const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`)
    const walk = (def: AnyMachineDef, path: AnyMachineDef[]): AnyMachineDef[] | undefined => {
      for (const peer of def.keyedPeers) {
        const at = path.indexOf(peer)
        if (at !== -1) return path.slice(at)
        const found = walk(peer, [...path, peer])
        if (found) return found
      }
      return undefined
    }
    for (const def of this.defs.values()) {
      const circle = walk(def, [def])
      if (!circle) continue
      const names = circle.map((d) => d.name)
      const [first, second] = quoted(names)
      const why =
        '  An instance is loaded before whatever reads it, so none of them could ever start.\n'
      if (names.length === 1) {
        throw new Error(
          `stator: machine ${first} names itself in peers.\n${why}` +
            '  Fix: keep in one instance what it would read from another of its kind.',
        )
      }
      const fix =
        '  Fix: keep what they share in one of them, or move it to another machine that ' +
        'each of them reads.'
      if (names.length === 2) {
        throw new Error(
          `stator: machines ${first} and ${second} read each other.\n` +
            `  ${first} names ${second} in peers, and ${second} names ${first}.\n${why}${fix}`,
        )
      }
      throw new Error(
        `stator: machines ${quoted(names).join(', ')} read one another in a circle.\n` +
          `  ${[...names, names[0]].join(' → ')}\n${why}${fix}`,
      )
    }
  }

  /** The app's flows, and each machine's by the machine's name. */
  private readonly flows: NamedFlow[]
  private readonly flowsBySource = new Map<string, NamedFlow[]>()

  /** A flow hears a machine the app has, announcing something it declares. */
  private indexFlows(): void {
    for (const named of this.flows) {
      const from = named.flow.from
      const ours = from === Sessions || named.flow.collection !== undefined
      if (!ours && (from == null || this.defs.get(from.name) !== from)) {
        throw new Error(
          `stator: flow "${named.name}" hears ${from?.name ? `"${from.name}"` : 'a machine'} ` +
            "that is not one of the app's machines. Is it in the machines directory?",
        )
      }
      for (const event of named.flow.events) {
        if (named.flow.collection && event !== 'changed') {
          throw new Error(
            `stator: flow "${named.name}" hears "${event}" from the collection ` +
              `"${named.flow.collection.name}", which announces only "changed".`,
          )
        }
        if (!(event in from.emits)) {
          throw new Error(
            `stator: flow "${named.name}" hears "${event}" from "${from.name}", which does ` +
              `not announce it. Declare it in the machine's emits.`,
          )
        }
      }
      const list = this.flowsBySource.get(from.name) ?? []
      list.push(named)
      this.flowsBySource.set(from.name, list)
    }
  }

  /** The flows that hear a machine. */
  flowsFrom(machineName: string): readonly NamedFlow[] {
    return this.flowsBySource.get(machineName) ?? []
  }

  sharedInstance(name: string): InstanceHandle | undefined {
    return this.sharedInstances.get(name)
  }

  /** The definition behind a machine's name, or behind an instance's id. */
  getDef(name: string): AnyMachineDef | undefined {
    return this.defs.get(machineNameOf(name))
  }

  allDefs(): AnyMachineDef[] {
    return [...this.defs.values()]
  }

  hasMachine(name: string): boolean {
    return this.defs.has(name)
  }

  async disposeSession(sessionId: string): Promise<void> {
    await this.persistence.deleteSession(sessionId)
    closeSessionConnections(sessionId)
  }
}
