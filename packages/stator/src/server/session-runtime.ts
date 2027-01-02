import {
  createActor,
  type EffectInvocation,
  type EffectSession,
  isMachineAt,
  type Refusal,
} from '../engine/index.ts'
import type { Sender } from '../engine/types.ts'
import type { AnyMachineDef } from './define-machine.ts'
import {
  askedFrom,
  type DispatchContext,
  type Origin,
  recordNavigate,
  stampOrigin,
  withDispatchContext,
} from './dispatch-context.ts'
import { abortEntryEffects, isEffectInFlight } from './effects.ts'
import { type FlowJob, hearFlows, settleFlows } from './flows.ts'
import { createInstanceProxy, type InstanceHandle } from './instance-proxy.ts'
import type { MachineStore } from './machine-store.ts'
import { serverReadsResolver } from './reads-helpers.ts'
import { CLAIMS_KEY } from './session.ts'
import { reconcileSnapshot, stampSnapshot } from './snapshot-policy.ts'
import { sessionExtended } from './sse.ts'
import { armAfterTimers, cancelAfterTimers } from './timers.ts'

/**
 * Per-request scope for session-lifecycle machine actors. Created at the
 * top of an HTTP handler, populated by `loadGraph` (which pulls only the
 * machines this request needs from the Store and hydrates transient
 * actors), and disposed at the bottom of the handler.
 *
 * Same shape will host SSE connection lifetime in V1: the connection's
 * runtime simply lives longer (one runtime per open connection, not one
 * per request), and `processEvent` is invoked when an out-of-band state
 * change touches a machine the connection's route reads.
 */
export class SessionRuntime {
  private actors = new Map<string, InstanceHandle>()
  /** Effects surfaced during processEvent, queued until the entry point has
   *  persisted and released the session lock (see server/effects.ts). */
  private pendingEffects: EffectInvocation[] = []
  /** Machines that entered a state declaring `after` timers in this runtime.
   *  The timer's send re-enters through the store and is dropped when the
   *  store holds no snapshot, so a machine that started fresh into such a
   *  state has to be persisted for its timer to mean anything. */
  private timedEntries = new Set<string>()
  /** The session as a def's `seed` sees it — loaded once per runtime, and
   *  only when a seeding machine starts fresh. */
  private sessionMeta: Promise<EffectSession> | undefined
  /** The claims as stored, for a runtime given no `claimsNow`. Read before
   *  the first actor is created, since a guard cannot wait for them. */
  private storedClaims: unknown

  /**
   * @param claimsNow The session's claims as the request holds them, which
   *  includes claims the request has set and not yet saved. A runtime that
   *  serves no request (an effect's completion, a timer) leaves it out and
   *  reads the stored claims.
   */
  constructor(
    readonly sessionId: string,
    readonly store: MachineStore,
    private readonly claimsNow?: () => unknown,
  ) {}

  /** What a guard's `claims()` returns for this session. */
  private readonly guardClaims = (): unknown =>
    this.claimsNow ? this.claimsNow() : this.storedClaims

  /**
   * Ensure the given machines, and every session machine they name in
   * `peers`, are loaded into this runtime. A machine a flow sends to is
   * loaded when the flow sends. Idempotent: calling twice with overlapping
   * inputs costs only the de-duped delta.
   */
  async loadGraph(seeds: ReadonlyArray<AnyMachineDef>): Promise<void> {
    const queue = [...seeds]
    while (queue.length > 0) {
      const def = queue.shift()!
      if (def.lifecycle !== 'session') continue
      if (this.actors.has(def.name)) continue
      await this.loadOne(def)
      queue.push(...def.peers)
    }
  }

  /** `session.claims()` for a def's `seed`: the claims as persisted — the same
   *  view an effect's `meta.session` gets. */
  private session(): Promise<EffectSession> {
    this.sessionMeta ??= this.store.persistence.get(this.sessionId, CLAIMS_KEY).then(
      (claims): EffectSession => ({
        claims: <T>() => (claims ?? undefined) as T | undefined,
      }),
    )
    return this.sessionMeta
  }

  /** A fresh start (no usable snapshot) begins where the def's `seed` says,
   *  given this session's claims; without a `seed`, at `initial`. */
  private async seedFor(
    def: AnyMachineDef,
    snapshot: ReturnType<typeof reconcileSnapshot>,
  ): Promise<ReturnType<NonNullable<AnyMachineDef['seed']>> | undefined> {
    if (snapshot !== undefined || !def.seed) return undefined
    return def.seed(await this.session()) ?? undefined
  }

  private async loadOne(def: AnyMachineDef): Promise<void> {
    const persisted = await this.store.persistence.get(this.sessionId, def.name)
    // Hydration policy: a snapshot written by different code (or in a newer
    // format, or naming a vanished state) is discarded — fresh start, logged.
    const snapshot = reconcileSnapshot(def, persisted, this.sessionId)
    const seed = await this.seedFor(def, snapshot)
    if (!this.claimsNow) this.storedClaims = (await this.session()).claims()
    const keyed = await this.bindKeyedPeers(def)
    const actor = createActor(def, {
      snapshot,
      resolveHelpers: serverReadsResolver(def, (name) => keyed.get(name)),
      claims: this.guardClaims,
      // Server plane: never run effects inline — queue them for the entry
      // point to schedule after persist + lock release.
      onEffect: (invocation) => {
        stampOrigin(invocation)
        this.pendingEffects.push(invocation)
      },
      onNavigate: recordNavigate,
      // `after` state timeouts: arm on entry, cancel on exit. Timers live in the
      // process-wide registry (server/timers.ts), not this transient runtime.
      onStateEnter: (stateKey, ctx) => {
        if (def.states[stateKey]?.after?.length) this.timedEntries.add(def.name)
        armAfterTimers(this.store, this.sessionId, def, stateKey, ctx)
      },
      // Exiting a state also aborts its in-flight entry effect (load role) —
      // the completion would be guard-dropped anyway; this stops the work.
      onStateExit: (stateKey) => {
        cancelAfterTimers(this.sessionId, def.name, stateKey)
        abortEntryEffects(this.sessionId, def.name, stateKey)
      },
      // Restored (hydrated) state: re-arm timers with elapsed credit — the
      // deadline is enteredAt + delay, so per-request re-arms are idempotent
      // and a deadline that passed while no process was alive fires promptly.
      // A pendingEntry marker with no live invocation in this process is a
      // crashed load: re-invoke it (same effectId; load role is re-runnable).
      onStateRestore: (stateKey, ctx, info) => {
        armAfterTimers(this.store, this.sessionId, def, stateKey, ctx, {
          restore: true,
          enteredAt: info.enteredAt,
        })
        if (info.pendingEntry && !isEffectInFlight(info.pendingEntry.effectId)) {
          info.refireEntry()
        }
      },
    })
    if (seed) actor.seed(seed.context ?? {}, seed.state)
    actor.start()
    hearFlows(this.store, def, actor, def.name)
    this.actors.set(
      def.name,
      createInstanceProxy(def, actor, (name) =>
        keyed.has(name) ? keyed.get(name) : this.proxyFor(name),
      ),
    )
  }

  /** The instance behind each of a machine's peers that is named by a key,
   *  as this session names it. Kept so a fresh actor for the machine reads
   *  the same ones. */
  private readonly keyedPeers = new Map<string, Map<string, unknown>>()

  /**
   * Work out which instance each keyed peer is for this session, from its
   * claims, and make each ready. A key that is absent, or that names
   * nothing, leaves the peer absent.
   */
  private async bindKeyedPeers(def: AnyMachineDef): Promise<Map<string, unknown>> {
    const bound = new Map<string, unknown>()
    this.keyedPeers.set(def.name, bound)
    if (!def.peersOf) return bound
    const claims = this.guardClaims()
    for (const peer of def.peersOf({ claims: <T>() => claims as T | undefined })) {
      if (!isMachineAt(peer)) continue
      const peerDef = peer.def as AnyMachineDef
      const reached = peer.key == null ? undefined : await this.store.reachLoaded(peerDef, peer.key)
      bound.set(peerDef.name, reached && 'proxy' in reached ? reached.proxy : undefined)
    }
    return bound
  }

  /** Facts this runtime's dispatches raised that a flow hears. */
  readonly flowJobs: FlowJob[] = []

  /**
   * Run the flows this runtime's dispatches set off, as this session, whose
   * lock the caller holds. What they change is added to `touched`, to be
   * saved and told to pages with the rest. Call it before persisting. It
   * answers where a transition a flow led to said to send the page.
   */
  settleFlows(touched: Set<string>, origin?: Origin): Promise<string | undefined> {
    return settleFlows(this.store, {
      jobs: this.flowJobs,
      touched,
      runtime: this,
      session: { id: this.sessionId, held: true },
      origin: origin ?? { sessionId: this.sessionId, clientId: '' },
    })
  }

  /**
   * Replace a session actor with a fresh hydration from the Store. Used by
   * fan-out before recomputing a long-lived SSE connection's diffs: the
   * mutation happened in ANOTHER runtime (a POST or an effect completion)
   * and only exists in persistence — this runtime's in-memory actor is
   * frozen at whatever the connection last saw. Connection runtimes are
   * read-only diff targets and never dispatch.
   */
  async rehydrate(name: string): Promise<void> {
    const def = this.store.getDef(name)
    if (def?.lifecycle !== 'session' || !this.actors.has(name)) return
    const persisted = await this.store.persistence.get(this.sessionId, def.name)
    const snapshot = reconcileSnapshot(def, persisted, this.sessionId)
    const seed = await this.seedFor(def, snapshot)
    const keyed = this.keyedPeers.get(name) ?? new Map<string, unknown>()
    const actor = createActor(def, {
      snapshot,
      resolveHelpers: serverReadsResolver(def, (peer) => keyed.get(peer)),
      claims: this.guardClaims,
      onEffect: (invocation) => {
        stampOrigin(invocation)
        this.pendingEffects.push(invocation)
      },
      onNavigate: recordNavigate,
    })
    if (seed) actor.seed(seed.context ?? {}, seed.state)
    actor.start()
    this.actors.get(name)?.actor.stop()
    this.actors.set(
      name,
      createInstanceProxy(def, actor, (n) => (keyed.has(n) ? keyed.get(n) : this.proxyFor(n))),
    )
  }

  /** Lifecycle of a machine by name, for fan-out applicability decisions. */
  lifecycleOf(name: string): 'session' | 'shared' | undefined {
    return this.store.getDef(name)?.lifecycle
  }

  /** Machines a fresh `start()` left with work anchored to their state: an
   *  entry effect that fired (queued in `pendingEffects`) or an `after` timer
   *  that was armed. Distinct from `touched` (entering the initial state
   *  commits no transition). Entry points persist this set so a
   *  freshly-entered state isn't re-created and re-fired next request, and so
   *  its timer finds the machine when it fires. Read before draining. */
  entryFiredMachines(): Set<string> {
    return new Set([...this.pendingEffects.map((e) => e.machineName), ...this.timedEntries])
  }

  /** Hand queued effect invocations to the scheduler, clearing the queue. */
  drainPendingEffects(): EffectInvocation[] {
    const drained = this.pendingEffects
    this.pendingEffects = []
    return drained
  }

  /** Resolve a proxy for a machine — session-scoped from this runtime,
   *  app-scoped from the long-lived app instance map. */
  proxyFor(name: string): unknown {
    const local = this.actors.get(name)
    if (local) return local.proxy
    const app = this.store.sharedInstance(name)
    return app?.proxy
  }

  /** One instance of a shared machine with a key, loaded and started if
   *  nothing holds it. */
  reachShared(
    def: AnyMachineDef,
    key: unknown,
  ): Promise<InstanceHandle | { refused: string } | { missing: true }> {
    return this.store.reachLoaded(def, key)
  }

  handleFor(name: string): InstanceHandle | undefined {
    return this.actors.get(name) ?? this.store.sharedInstance(name)
  }

  /**
   * Send an event to a loaded machine. Returns the names of the machines
   * that changed during the dispatch. What a flow then sends is added by
   * `settleFlows`.
   *
   * Throws if the origin machine isn't loaded — call `loadGraph` first. The
   * event is sent as the system.
   */
  processEvent(machineName: string, event: { type: string; [k: string]: unknown }): Set<string> {
    return this.dispatchEvent(machineName, event, { system: true }).touched
  }

  /**
   * `processEvent`, plus the origin machine's refusal when its guard gave a
   * reason. Only the origin's: a machine that refuses what a flow sent it is
   * logged at debug and not reported. `refusal` is present only when the
   * origin committed nothing. `sender` is who the event is from, and what a
   * flow sends because of it is sent as the same sender.
   */
  dispatchEvent(
    machineName: string,
    event: { type: string; [k: string]: unknown },
    sender: Sender,
    /** The page the event came from, when there is one to answer. */
    origin?: Origin,
    /** The flows whose sends led to this event, when a flow sent it. */
    flowChain?: readonly string[],
  ): { touched: Set<string>; refusal?: Refusal; navigate?: string; started?: true } {
    // A session machine is this runtime's own. A shared machine is the
    // store's one instance, and the flows that hear it were set there.
    const handle = this.actors.get(machineName) ?? this.store.sharedInstance(machineName)
    if (!handle) {
      throw new Error(
        `stator: machine "${machineName}" is not loaded into this runtime — ` +
          `call loadGraph(...) with the relevant defs first.`,
      )
    }
    const ctx: DispatchContext = {
      runtime: this,
      touched: new Set<string>([machineName]),
      flowJobs: this.flowJobs,
      ...(flowChain ? { flowChain } : {}),
    }
    const before = handle.actor.getCommitCount()
    let refusal: Refusal | undefined
    const { navigate, started } = askedFrom(origin, () =>
      withDispatchContext(ctx, () => {
        refusal = handle.actor.send(event as never, sender)?.refusal
      }),
    )
    // A guard-dropped / unhandled event committed nothing: it must not count
    // as touched (no persist, no fan-out, and `committed: false` on the wire).
    if (handle.actor.getCommitCount() === before) {
      ctx.touched.delete(machineName)
      if (refusal) return { touched: ctx.touched, refusal }
    }
    return {
      touched: ctx.touched,
      ...(navigate !== undefined ? { navigate } : {}),
      // What the event asked for is still being done, by an effect it started.
      ...(started ? { started } : {}),
    }
  }

  /** Write the current persisted snapshot for each touched machine back to
   *  its store: session machines to the session Store, shared machines (which a
   *  flow sent to) to the SharedStore when they opted in.
   *  `refreshTtl: false` (machine-driven re-entries: timers, effect
   *  completions) persists without extending the session's expiry — only real
   *  user requests count as user activity. */
  async persistTouched(
    touched: ReadonlySet<string>,
    opts?: { refreshTtl?: boolean },
  ): Promise<void> {
    const refreshTtl = opts?.refreshTtl !== false
    const ttlSeconds = this.store.sessionTtlSeconds
    for (const name of touched) {
      const handle = this.actors.get(name)
      if (!handle) {
        // Not a session machine in this runtime — a shared machine a flow
        // sent to. Safe no-op unless it opted into persistence.
        await this.store.persistSharedMachine(name)
        continue
      }
      // Stamped with the format and the writing machine's code hash, so a
      // later hydration can tell whether the code that wrote it still runs.
      const snapshot = stampSnapshot(this.store.getDef(name), handle.actor.getPersistedSnapshot())
      // A ttlSeconds-bearing set refreshes the session's whole expiry — the
      // user is active, so all of their machines stay alive together. TTL-less
      // sets (machine-driven work) leave the expiry untouched.
      await this.store.persistence.set(
        this.sessionId,
        name,
        snapshot,
        refreshTtl ? { ttlSeconds } : undefined,
      )
      if (refreshTtl) sessionExtended(this.sessionId, ttlSeconds)
    }
  }

  /** Stop every transient actor. After dispose, the runtime must not be
   *  used. Safe to call multiple times. */
  dispose(): void {
    for (const handle of this.actors.values()) {
      handle.actor.stop()
    }
    this.actors.clear()
  }
}
