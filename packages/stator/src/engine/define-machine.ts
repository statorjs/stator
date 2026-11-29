import type {
  AnyMachineDef,
  Capabilities,
  EffectSession,
  EmitDeclaration,
  EmitsConfig,
  EventObject,
  Lifecycle,
  MachineDef,
  OnMap,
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
  TReads extends readonly AnyMachineDef[],
  Sel extends SelectorMap<C, PeersMap<TReads>>,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
> {
  name: Name
  lifecycle: L
  /** Machines this one consults. Inferred as a tuple so `helpers.peers` is
   *  typed per peer machine (keyed by name, selectors preserved). */
  peers?: TReads
  /** @deprecated Renamed `peers` (same meaning). Removed in 4.0. Declaring
   *  both is an error. */
  reads?: TReads
  subscribes?: SubscribeEntry[]
  /** Typed event surface. Pass `{} as MyEvents` — a phantom carrier the engine
   *  reads only for its type. Actions/guards then narrow per transition. */
  events?: E
  /** Event types NO client may dispatch to `/__events` — effect completions
   *  (`CHARGE_APPROVED`), timer/`after:` events, cross-machine internals: events
   *  only the server/engine generates. A production `stator start` rejects a
   *  client POST of one with 403 (dev does not enforce). Typed against the event
   *  union, so a name that isn't a real event is a compile error. The chart still
   *  handles them normally when the engine/effects raise them. */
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
function computeCapabilities(reads: readonly AnyMachineDef[]): Capabilities {
  const reasons: string[] = []
  for (const r of reads) {
    reasons.push(`reads machine "${r.name}" (cross-machine reads resolve server-side only)`)
  }
  // TODO(capability-pass): also flag secret access and cross-session emit.
  return { serverPinned: reasons.length > 0, reasons }
}

export function defineMachine<
  C extends object,
  E extends EventObject = EventObject,
  S extends string = string,
  Name extends string = string,
  const TReads extends readonly AnyMachineDef[] = readonly [],
  Sel extends SelectorMap<C, PeersMap<TReads>> = SelectorMap<C, PeersMap<TReads>>,
  L extends Lifecycle = Lifecycle,
  Rc extends string = string,
>(
  config: DefineMachineConfig<C, E, S, Name, TReads, Sel, L, Rc>,
): MachineDef<C, E, S, Sel, Name, Rc> & { lifecycle: L } {
  // Both set is an error — unless they are the same array, which is what a
  // def spread back into defineMachine (`{ ...Def, subscribes }`) carries.
  if (config.peers !== undefined && config.reads !== undefined && config.peers !== config.reads) {
    throw new Error(
      `stator: machine "${config.name}" got both peers and reads — keep peers ` +
        `(reads is its old name).`,
    )
  }
  const reads = (config.peers ?? config.reads ?? []) as unknown as AnyMachineDef[]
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
  return {
    __isStatorMachine: true,
    name: config.name,
    lifecycle: config.lifecycle,
    persist: config.persist ?? false,
    peers: reads,
    reads,
    subscribes: config.subscribes ?? [],
    serverOnly: config.serverOnly ?? [],
    ...(config.seed ? { seed: config.seed as MachineDef<C, E, S, Sel, Name, Rc>['seed'] } : {}),
    emits: normalizeEmits<C, E>(config.emits),
    selectors: (config.selectors ?? {}) as Sel,
    capabilities: computeCapabilities(reads),
    initial: config.initial,
    states: config.states as Record<string, StateNode<C, E, S>>,
    on: config.on as OnMap<C, E, S> | undefined,
    context: config.context,
    __context: undefined as unknown as C,
    __event: undefined as unknown as E,
  }
}
