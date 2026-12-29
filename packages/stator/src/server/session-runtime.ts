import {
  createActor,
  type EffectInvocation,
  type EffectSession,
  type Refusal,
} from '../engine/index.ts'
import type { Sender } from '../engine/types.ts'
import type { AnyMachineDef } from './define-machine.ts'
import {
  askedFrom,
  type DispatchContext,
  type Origin,
  recordNavigate,
  recordTouch,
  stampOrigin,
  withDispatchContext,
} from './dispatch-context.ts'
import { abortEntryEffects, isEffectInFlight } from './effects.ts'
import { createInstanceProxy, type InstanceHandle } from './instance-proxy.ts'
import { scopedLogger } from './logger.ts'
import { buildDispatchEvent, MAX_CASCADE_DEPTH, type MachineStore } from './machine-store.ts'
import { serverReadsResolver } from './reads-helpers.ts'
import { CLAIMS_KEY } from './session.ts'
import { reconcileSnapshot, stampSnapshot } from './snapshot-policy.ts'
import { sessionExtended } from './sse.ts'
import { armAfterTimers, cancelAfterTimers } from './timers.ts'

const runtimeLog = scopedLogger('runtime')

/**
 * Per-request scope for session-lifecycle machine actors. Created at the
 * top of an HTTP handler, populated by `loadGraph` (which pulls only the
 * machines this request needs from the Store and hydrates transient
 * actors), and disposed at the bottom of the handler.
 *
 * Subscription wiring uses cross-actor listeners installed via
 * `actor.on(...)`. Because the actors are transient, the wiring is rebuilt
 * per request — never reused across requests.
 *
 * Same shape will host SSE connection lifetime in V1: the connection's
 * runtime simply lives longer (one runtime per open connection, not one
 * per request), and `processEvent` is invoked when an out-of-band state
 * change touches a machine the connection's route reads.
 */
export class SessionRuntime {
  private actors = new Map<string, InstanceHandle>()
  private wired = false
  /** Synchronous emit→subscribe cascade depth + trail for THIS runtime. A
   *  subscription cycle would otherwise recurse to a bare stack overflow;
   *  the cap converts it into an error that names the loop. */
  private cascadeDepth = 0
  private cascadeTrail: string[] = []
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
   * Ensure the given machines (and everything reachable via their `reads:`
   * and `subscribes:` declarations + machines that subscribe back to them)
   * are loaded into this runtime. Idempotent: calling twice with overlapping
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
      for (const sub of def.subscribes) queue.push(sub.from)
      for (const sub of this.store.subscribersOf(def.name)) {
        const targetDef = this.store.getDef(sub.targetName)
        if (targetDef) queue.push(targetDef)
      }
    }
  }

  /** `session.claims()` for a def's `seed`: the claims as persisted — the same
   *  view an effect's `meta.session` gets. */
  private session(): Promise<EffectSession> {
    this.sessionMeta ??= this.store.persistence.get(this.sessionId, CLAIMS_KEY).then(
      (claims): EffectSession => ({
        id: this.sessionId,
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
    const actor = createActor(def, {
      snapshot,
      resolveHelpers: serverReadsResolver(def),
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
    this.actors.set(
      def.name,
      createInstanceProxy(def, actor, (name) => this.proxyFor(name)),
    )
  }

  /**
   * Replace a session actor with a fresh hydration from the Store. Used by
   * fan-out before recomputing a long-lived SSE connection's diffs: the
   * mutation happened in ANOTHER runtime (a POST or an effect completion)
   * and only exists in persistence — this runtime's in-memory actor is
   * frozen at whatever the connection last saw. Subscription listeners are
   * NOT rewired onto the new actor; connection runtimes are read-only diff
   * targets and never dispatch.
   */
  async rehydrate(name: string): Promise<void> {
    const def = this.store.getDef(name)
    if (def?.lifecycle !== 'session' || !this.actors.has(name)) return
    const persisted = await this.store.persistence.get(this.sessionId, def.name)
    const snapshot = reconcileSnapshot(def, persisted, this.sessionId)
    const seed = await this.seedFor(def, snapshot)
    const actor = createActor(def, {
      snapshot,
      resolveHelpers: serverReadsResolver(def),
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
      createInstanceProxy(def, actor, (n) => this.proxyFor(n)),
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

  /**
   * Install actor.on listeners for every subscription whose source is a
   * session-machine loaded in this runtime. The target may be:
   *   - another session-machine in this runtime (session→session)
   *   - a shared-machine in the long-lived sharedInstances (session→app)
   * App→session is blocked at validation; app→app is wired at app boot.
   *
   * Cross-lifecycle (session→app) subscriptions inject `sourceSessionId`
   * into the dispatched event so the app receiver can correlate which
   * session emitted it.
   *
   * Must be called before any event is sent. Idempotent.
   */
  wireSubscriptions(): void {
    if (this.wired) return
    this.wired = true

    for (const [sourceName, sourceHandle] of this.actors) {
      for (const sub of this.store.subscribersOf(sourceName)) {
        const targetDef = this.store.getDef(sub.targetName)
        if (!targetDef) continue
        const targetHandle =
          targetDef.lifecycle === 'shared'
            ? this.store.sharedInstance(sub.targetName)
            : this.actors.get(sub.targetName)
        if (!targetHandle) continue

        const crossLifecycle = sourceHandle.def.lifecycle !== targetDef.lifecycle
        const sid = this.sessionId
        const targetName = sub.targetName

        sourceHandle.actor.on(sub.event as never, (emitted, sender) => {
          this.cascadeDepth += 1
          this.cascadeTrail.push(`${sourceName} —${sub.event}→ ${targetName}`)
          try {
            if (this.cascadeDepth > MAX_CASCADE_DEPTH) {
              throw new Error(
                `stator: emit cascade exceeded ${MAX_CASCADE_DEPTH} hops — ` +
                  `subscription cycle? Last hops:\n  ${this.cascadeTrail.slice(-6).join('\n  ')}`,
              )
            }
            const before = targetHandle.actor.getCommitCount()
            const delivered = buildDispatchEvent(
              emitted,
              sub.dispatch,
              crossLifecycle ? sid : undefined,
            )
            const result = targetHandle.actor.send(delivered as never, sender)
            if (targetHandle.actor.getCommitCount() !== before) recordTouch(targetName)
            // A subscriber's reason is not the caller's: the origin committed,
            // and the subscriber may hold other sessions' state. The code
            // only; never the message or issues.
            else if (result?.refusal) {
              runtimeLog.debug(
                { machine: targetName, event: delivered.type, code: result.refusal.code },
                'subscriber refused a delivered event',
              )
            }
          } finally {
            this.cascadeDepth -= 1
            this.cascadeTrail.pop()
          }
        })
      }
    }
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
   * Send an event to a loaded machine. Returns the set of machine names
   * whose actors received any event during the dispatch (the origin plus
   * any subscriber targets that fired via cross-machine listeners).
   *
   * Throws if the origin machine isn't loaded — call `loadGraph` first. The
   * event is sent as the system.
   */
  processEvent(machineName: string, event: { type: string; [k: string]: unknown }): Set<string> {
    return this.dispatchEvent(machineName, event, { system: true }).touched
  }

  /**
   * `processEvent`, plus the origin machine's refusal when its guard gave a
   * reason. Only the origin's: a subscriber that refuses a delivered emit is
   * logged at debug and not reported. `refusal` is present only when the
   * origin committed nothing. `sender` is who the event is from, and every
   * subscriber the event reaches is sent to as the same sender.
   */
  dispatchEvent(
    machineName: string,
    event: { type: string; [k: string]: unknown },
    sender: Sender,
    /** The page the event came from, when there is one to answer. */
    origin?: Origin,
  ): { touched: Set<string>; refusal?: Refusal; navigate?: string } {
    // A session machine is this runtime's own. A shared machine is the
    // store's one instance, and what it emits is wired there.
    const handle = this.actors.get(machineName) ?? this.store.sharedInstance(machineName)
    if (!handle) {
      throw new Error(
        `stator: machine "${machineName}" is not loaded into this runtime — ` +
          `call loadGraph(...) with the relevant defs first.`,
      )
    }
    if (!this.wired) this.wireSubscriptions()
    const ctx: DispatchContext = {
      runtime: this,
      touched: new Set<string>([machineName]),
    }
    const before = handle.actor.getCommitCount()
    let refusal: Refusal | undefined
    const { navigate } = askedFrom(origin, () =>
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
    return navigate !== undefined ? { touched: ctx.touched, navigate } : { touched: ctx.touched }
  }

  /** Write the current persisted snapshot for each touched machine back to
   *  its store: session machines to the session Store, shared machines (touched
   *  via session→app subscriptions) to the SharedStore when they opted in.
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
        // Not a session machine in this runtime — a shared machine reached via
        // subscription. Safe no-op unless it opted into persistence.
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
