import type { Collection, CollectionChange } from '../collection/collection.ts'
import {
  checkKey,
  createActor,
  type EffectInvocation,
  type InstanceKey,
  instanceId,
  type Loaded,
  machineNameOf,
  type Snapshot,
} from '../engine/index.ts'
import { announceExisting, type MachineDelivery, setMachineHandler } from './collection-delivery.ts'
import type { AnyMachineDef, CollectionSubscribeEntry, SubscribeEvent } from './define-machine.ts'
import {
  recordNavigate,
  recordTouch,
  stampOrigin,
  withDispatchContext,
} from './dispatch-context.ts'
import { abortEntryEffects, hasEffectInFlight, isEffectInFlight } from './effects.ts'
import { createInstanceProxy, type InstanceHandle } from './instance-proxy.ts'
import { scopedLogger } from './logger.ts'
import { serverReadsResolver } from './reads-helpers.ts'
import { RESERVED_KEY_PREFIX } from './session.ts'
import { InMemorySharedStore, type SharedStore } from './shared-store.ts'
import { reconcileSnapshot, stampSnapshot } from './snapshot-policy.ts'
import { closeSessionConnections, isInstanceWatched } from './sse.ts'
import type { Store } from './store.ts'
import { APP_SCOPE, armAfterTimers, cancelAfterTimers } from './timers.ts'

const storeLog = scopedLogger('machine-store')

/** Hard backstop for synchronous emit→subscribe cascades. Deep enough for
 *  any legitimate finite ping-pong; shallow enough to abort a cycle long
 *  before the call stack does, with a diagnosable trail. */
export const MAX_CASCADE_DEPTH = 32

/** The most instances one machine with a key holds. A request that would
 *  start one more is refused, so a client that walks keys it is allowed to
 *  reach cannot fill the process. */
export const MAX_INSTANCES_PER_MACHINE = 10_000

/**
 * Compose the event a subscriber actually receives. Order of precedence:
 *   1. Payload from the source's emit selector (fields like `productId`, `items`).
 *   2. Subscriber's `dispatch` declaration (`type` and any static fields it adds).
 *   3. `sourceSessionId` when injected — set by the caller for cross-lifecycle
 *      subscriptions only.
 * Subscriber-side fields override source payload fields on collision; the
 * subscriber owns the shape of its own inbox.
 */
export function buildDispatchEvent(
  emitted: { type?: string; [k: string]: unknown } | undefined,
  dispatch: SubscribeEvent,
  sourceSessionId?: string,
): { type: string; [k: string]: unknown } {
  const { type: _emitType, ...payload } = emitted ?? {}
  const dispatchBase = typeof dispatch === 'string' ? { type: dispatch } : dispatch
  return {
    ...payload,
    ...dispatchBase,
    ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
  }
}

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
  /** Reverse index over `subscribes`: for each emit source, the list of
   *  subscribing machines + which event they care about + what to dispatch.
   *  Computed once at construction so SessionRuntime.wireSubscriptions is
   *  a single Map lookup per session-machine. */
  private subscribersBySource = new Map<
    string,
    Array<{
      targetName: string
      event: string
      dispatch: { type: string; [k: string]: unknown }
    }>
  >()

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

  constructor(
    defs: AnyMachineDef[],
    readonly persistence: Store,
    opts?: { sessionTtlSeconds?: number; sharedStore?: SharedStore },
  ) {
    this.sessionTtlSeconds = opts?.sessionTtlSeconds ?? 86400
    this.sharedStore = opts?.sharedStore ?? new InMemorySharedStore()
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
    this.validateSubscriptions()
    this.buildSubscriberIndex()
    this.buildReaderIndex()
    this.warnOnSubscriptionCycles()
  }

  /** Reverse index over `reads:`: for each machine, which machines' SELECTORS
   *  may derive from it. Drives touched-set expansion so display state that
   *  reads across machines re-diffs when its dependencies change. */
  private readersBySource = new Map<string, string[]>()

  private buildReaderIndex(): void {
    for (const def of this.defs.values()) {
      for (const r of def.peers) {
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
      for (const reader of this.readersBySource.get(name) ?? []) {
        if (!all.has(reader)) {
          all.add(reader)
          derived.add(reader)
          queue.push(reader)
        }
      }
    }
    return { all, derived }
  }

  /**
   * Machine-level cycles in the `subscribes:` graph, one representative path
   * per cycle (`['A', 'B', 'A']`). A machine-level cycle is a *potential*
   * runtime loop, not a certain one — guards or state targeting may break it
   * — so construction warns rather than rejects; the runtime cascade depth
   * cap (SessionRuntime.wireSubscriptions, and wireAppSubscriptions here) is
   * the hard backstop.
   */
  findSubscriptionCycles(): string[][] {
    const cycles: string[][] = []
    const visiting = new Set<string>()
    const done = new Set<string>()
    const path: string[] = []

    const visit = (name: string): void => {
      if (done.has(name)) return
      if (visiting.has(name)) {
        cycles.push([...path.slice(path.indexOf(name)), name])
        return
      }
      visiting.add(name)
      path.push(name)
      for (const sub of this.subscribersOf(name)) visit(sub.targetName)
      path.pop()
      visiting.delete(name)
      done.add(name)
    }

    for (const name of this.defs.keys()) visit(name)
    return cycles
  }

  private warnOnSubscriptionCycles(): void {
    for (const cycle of this.findSubscriptionCycles()) {
      storeLog.warn(
        { cycle: cycle.join(' → ') },
        'stator: subscription cycle — emits between these machines can cascade in a loop. ' +
          'Ensure a guard breaks the chain; the runtime aborts cascades deeper than ' +
          `${MAX_CASCADE_DEPTH} hops.`,
      )
    }
  }

  private validateSubscriptions(): void {
    for (const def of this.defs.values()) {
      for (const sub of def.collectionSubscribes) {
        if (def.lifecycle !== 'shared') {
          throw new Error(
            `stator: session machine "${def.name}" subscribes to collection "${sub.from.name}". ` +
              'A collection is the same for every visitor, so its changes are delivered to app ' +
              'machines. Read the collection on the page, or subscribe from a shared machine.',
          )
        }
      }
      if (def.key && (def.subscribes.length > 0 || def.collectionSubscribes.length > 0)) {
        throw new Error(
          `stator: machine "${def.name}" has a key and subscribes. A subscription has no way ` +
            'yet to say which instance it is for. Send to the instance from where the ' +
            'event is raised: dispatch(Machine.at(key), event).',
        )
      }
      for (const peer of def.peers) {
        if (peer?.key) {
          throw new Error(
            `stator: machine "${def.name}" names "${peer.name}" in peers, and "${peer.name}" ` +
              'has a key. A peer has no way yet to say which instance it reads.',
          )
        }
      }
      for (const sub of def.subscribes) {
        if (sub.from == null) {
          // The classic cause: a circular import between machine modules.
          // Bundler/loader interop resolves the mid-cycle
          // binding to `undefined` SILENTLY — no TDZ error — so this check
          // is where the mistake first becomes visible. Name it properly.
          throw new Error(
            `stator: machine "${def.name}" declares a subscription whose \`from\` is undefined. ` +
              `This is almost always a circular import between machine modules — the module ` +
              `defining "${def.name}" and the module defining its subscription source import ` +
              `each other, and the loader resolved the mid-cycle binding to undefined. ` +
              `Break the module cycle: move the DISPLAY selectors into a third machine ` +
              `that declares both sides in \`peers:\` (the read/write split — see the weather example's ` +
              `PanelsMachine), or move one machine or the subscription. Note that defining ` +
              `both machines in one module does NOT work with directory discovery, which ` +
              `registers default exports only.`,
          )
        }
        if (sub.from.key) {
          throw new Error(
            `stator: machine "${def.name}" subscribes to "${sub.from.name}", which has a key. ` +
              'A subscription has no way yet to say which instance it listens to.',
          )
        }
        if (!this.defs.has(sub.from.name)) {
          throw new Error(
            `stator: machine "${def.name}" subscribes to unknown machine "${sub.from.name}"`,
          )
        }
        if (sub.from.lifecycle === 'shared' && def.lifecycle === 'session') {
          throw new Error(
            `stator: shared-lifecycle source "${sub.from.name}" cannot deliver to ` +
              `session-lifecycle target "${def.name}" yet — app→session needs the ` +
              `inbox model (see .chisel/specs/active/app-to-session-subscriptions-via-inbox.md). ` +
              `Use session→app or same-lifecycle subscriptions for now.`,
          )
        }
        const emitNames = Object.keys(sub.from.emits)
        if (emitNames.length > 0 && !(sub.event in sub.from.emits)) {
          throw new Error(
            `stator: machine "${def.name}" subscribes to "${sub.from.name}.${sub.event}", ` +
              `but "${sub.from.name}" does not declare "${sub.event}" in its emits.`,
          )
        }
      }
    }
  }

  private buildSubscriberIndex(): void {
    for (const def of this.defs.values()) {
      for (const sub of def.subscribes) {
        const dispatch = typeof sub.dispatch === 'string' ? { type: sub.dispatch } : sub.dispatch
        let list = this.subscribersBySource.get(sub.from.name)
        if (!list) {
          list = []
          this.subscribersBySource.set(sub.from.name, list)
        }
        list.push({ targetName: def.name, event: sub.event, dispatch })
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
      this.startShared(def, def.name, undefined, snapshot, loaded ?? undefined)
    }
    this.wireAppSubscriptions()
    await this.wireCollectionSubscriptions()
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
      resolveHelpers: serverReadsResolver(def),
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
    const handle = createInstanceProxy(
      def,
      actor,
      // Shared machines resolve selector reads among shared instances only:
      // "which session?" has no answer here.
      (name) => this.sharedInstance(name)?.proxy,
      id,
    )
    this.sharedInstances.set(id, handle)
    return handle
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
    if (!def.persist && !def.load) return start()
    const started = (async () => {
      // A saved snapshot is the state, and `load` is not asked.
      await this.releasing.get(id)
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
    return isInstanceWatched(id) || hasEffectInFlight(APP_SCOPE, id) || this.loading.has(id)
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
        .saveAppMachine(id, stampSnapshot(def, snapshot))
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

  /** Stop asking after instances: for a store that is being replaced or shut
   *  down. Nothing is let go, and nothing more will be. */
  stopReleasing(): void {
    for (const timer of this.idleTimers.values()) clearTimeout(timer)
    this.idleTimers.clear()
  }

  /**
   * Hand each subscribed collection the machines that listen to it, then tell
   * those machines what the collection already holds. A machine built after
   * the records arrived, as every machine is when dev rebuilds the store,
   * would otherwise wait for the next change to learn of any of them.
   */
  private async wireCollectionSubscriptions(): Promise<void> {
    const bySource = new Map<
      Collection<unknown>,
      Array<{ targetName: string; sub: CollectionSubscribeEntry }>
    >()
    for (const handle of this.sharedInstances.values()) {
      for (const sub of handle.def.collectionSubscribes) {
        const source = sub.from as Collection<unknown>
        let list = bySource.get(source)
        if (!list) {
          list = []
          bySource.set(source, list)
        }
        list.push({ targetName: handle.def.name, sub })
      }
    }
    // A machine that names the collection in `peers` is not sent anything.
    // Its selectors derive from the collection, so its bindings are re-run.
    const readers = new Map<Collection<unknown>, string[]>()
    for (const def of this.defs.values()) {
      for (const peer of def.collectionPeers) {
        const source = peer as Collection<unknown>
        readers.set(source, [...(readers.get(source) ?? []), def.name])
      }
    }
    for (const source of new Set([...bySource.keys(), ...readers.keys()])) {
      const subscribers = bySource.get(source) ?? []
      const reading = readers.get(source) ?? []
      setMachineHandler(source, (change) => ({
        ...this.deliverCollectionChange(source, subscribers, change),
        readers: reading,
      }))
      if (subscribers.length > 0 && source.ready) await announceExisting(source)
    }
  }

  /** Send one announced change to every machine subscribed to the collection.
   *  The sends are synchronous. What they touched is persisted after. */
  private deliverCollectionChange(
    source: Collection<unknown>,
    subscribers: ReadonlyArray<{ targetName: string; sub: CollectionSubscribeEntry }>,
    change: CollectionChange,
  ): Omit<MachineDelivery, 'readers'> {
    const touched = new Set<string>()
    // No session is behind a collection's change: peers resolve among app
    // machines, and a session machine named as one is not found.
    const runtime = { proxyFor: (name: string) => this.sharedInstances.get(name)?.proxy }
    withDispatchContext({ runtime, touched }, () => {
      for (const { targetName, sub } of subscribers) {
        const target = this.sharedInstances.get(targetName)
        if (!target) continue
        try {
          const delivered =
            typeof sub.dispatch === 'function'
              ? sub.dispatch(change)
              : { type: sub.dispatch, changed: [...change.changed], removed: [...change.removed] }
          if (delivered === null) continue
          if (typeof delivered !== 'object' || typeof delivered.type !== 'string') {
            throw new Error(
              `stator: machine "${targetName}" subscribes to collection "${source.name}" with a ` +
                'dispatch function that returned neither an event nor null.',
            )
          }
          this.appCascadeDepth += 1
          this.appCascadeTrail.push(`${source.name} (collection) → ${targetName}`)
          try {
            if (this.appCascadeDepth > MAX_CASCADE_DEPTH) {
              throw new Error(
                `stator: emit cascade exceeded ${MAX_CASCADE_DEPTH} hops — ` +
                  `subscription cycle? Last hops:\n  ${this.appCascadeTrail.slice(-6).join('\n  ')}`,
              )
            }
            const before = target.actor.getCommitCount()
            // A collection is written by server code, with no person behind it.
            const result = target.actor.send(delivered as never, { system: true })
            if (target.actor.getCommitCount() !== before) recordTouch(targetName)
            else if (result?.refusal) {
              storeLog.debug(
                { machine: targetName, event: delivered.type, code: result.refusal.code },
                'subscriber refused a delivered event',
              )
            }
          } finally {
            this.appCascadeDepth -= 1
            this.appCascadeTrail.pop()
          }
        } catch (err) {
          // One subscriber's failure is its own: the others are still told.
          storeLog.error(
            { machine: targetName, collection: source.name, err: String(err) },
            'delivering a collection change to a machine failed',
          )
        }
      }
    })
    const settled = (async () => {
      for (const name of touched) await this.persistSharedMachine(name)
    })()
    return { touched, settled }
  }

  /** Load + validate a persisted app snapshot. Corrupt or unloadable state
   *  logs loud and boots fresh — restart-fresh is the safe default. */
  private async loadAppSnapshot(name: string): Promise<Snapshot<object> | undefined> {
    try {
      const raw = await this.sharedStore.loadAppMachine(name)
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
      if (def.persist) await this.sharedStore.deleteAppMachine(name)
      return
    }
    if (!def.persist) return
    await this.sharedStore.saveAppMachine(
      name,
      stampSnapshot(def, handle.actor.getPersistedSnapshot()),
    )
  }

  /** Synchronous app→app emit→subscribe cascade depth + trail. App instances
   *  live for the process, so one counter serves every cascade: sends are
   *  synchronous and each listener unwinds what it pushed. */
  private appCascadeDepth = 0
  private appCascadeTrail: string[] = []

  /** Wire app→app subscription listeners. Session-involved subscriptions
   *  (session→session, session→app) are wired per-request inside
   *  SessionRuntime. Same-lifecycle so no sourceSessionId injection. */
  private wireAppSubscriptions(): void {
    for (const targetHandle of this.sharedInstances.values()) {
      const targetName = targetHandle.def.name
      for (const sub of targetHandle.def.subscribes) {
        const sourceName = sub.from.name
        const sourceHandle = this.sharedInstances.get(sourceName)
        if (!sourceHandle) continue
        sourceHandle.actor.on(sub.event as never, (emitted, sender) => {
          this.appCascadeDepth += 1
          this.appCascadeTrail.push(`${sourceName} —${sub.event}→ ${targetName}`)
          try {
            if (this.appCascadeDepth > MAX_CASCADE_DEPTH) {
              throw new Error(
                `stator: emit cascade exceeded ${MAX_CASCADE_DEPTH} hops — ` +
                  `subscription cycle? Last hops:\n  ${this.appCascadeTrail.slice(-6).join('\n  ')}`,
              )
            }
            const before = targetHandle.actor.getCommitCount()
            const delivered = buildDispatchEvent(emitted, sub.dispatch)
            const result = targetHandle.actor.send(delivered as never, sender)
            // A subscriber that refused did not change: marking it touched
            // would persist and fan out a snapshot nobody altered.
            if (targetHandle.actor.getCommitCount() !== before) recordTouch(targetName)
            // The code only: the origin committed, and the reason belongs to
            // the subscriber, not to whoever sent the origin its event.
            else if (result?.refusal) {
              storeLog.debug(
                { machine: targetName, event: delivered.type, code: result.refusal.code },
                'subscriber refused a delivered event',
              )
            }
          } finally {
            this.appCascadeDepth -= 1
            this.appCascadeTrail.pop()
          }
        })
      }
    }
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

  /** Subscribers (target machine + dispatch info) for a given source machine. */
  subscribersOf(sourceName: string): ReadonlyArray<{
    targetName: string
    event: string
    dispatch: { type: string; [k: string]: unknown }
  }> {
    return this.subscribersBySource.get(sourceName) ?? []
  }

  hasMachine(name: string): boolean {
    return this.defs.has(name)
  }

  async disposeSession(sessionId: string): Promise<void> {
    await this.persistence.deleteSession(sessionId)
    closeSessionConnections(sessionId)
  }
}
