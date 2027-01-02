/**
 * The slice of runtime context an action or guard needs while a single
 * event is being processed:
 *   - `runtime` so it can resolve `reads:` proxies on demand (both session
 *     and app-scoped) via the active SessionRuntime
 *   - `touched` to record which machines need recomputed patches after
 *     the event settles
 *
 * Populated by `SessionRuntime.processEvent`. What a flow sends because of
 * the event shares this context, so actions running in any machine it
 * reaches see the same runtime.
 */
export interface DispatchContext {
  /** Resolves a peer by name. A `SessionRuntime` is one. A delivery with no
   *  session behind it resolves among shared machines alone. */
  runtime: { proxyFor(name: string): unknown }
  touched: Set<string>
  /** Facts announced during the dispatch that a flow hears, for whoever
   *  started the dispatch to run once it has ended. */
  flowJobs?: import('./flows.ts').FlowJob[]
  /** The flows whose sends led to this dispatch, outermost first. */
  flowChain?: readonly string[]
}

let current: DispatchContext | null = null

/** The number of dispatches running now, where a module that imports no
 *  server code can read it: a keyed collection refuses a write while it is
 *  above zero. */
const DEPTH = Symbol.for('stator.dispatch.depth')
const depth = globalThis as { [DEPTH]?: number }

export function getDispatchContext(): DispatchContext | null {
  return current
}

export function withDispatchContext<T>(ctx: DispatchContext, fn: () => T): T {
  const prev = current
  current = ctx
  depth[DEPTH] = (depth[DEPTH] ?? 0) + 1
  try {
    return fn()
  } finally {
    current = prev
    depth[DEPTH] = (depth[DEPTH] ?? 1) - 1
  }
}

/**
 * Run `fn` as code that is no part of the dispatch around it. An app effect
 * is started from inside the send that entered its state, and its body is
 * the app's own work, free to write where a guard or an action is not.
 */
export function outsideDispatch<T>(fn: () => T): T {
  const prev = current
  const prevDepth = depth[DEPTH]
  current = null
  depth[DEPTH] = 0
  try {
    return fn()
  } finally {
    current = prev
    depth[DEPTH] = prevDepth
  }
}

export function recordTouch(machineName: string): void {
  if (current) current.touched.add(machineName)
}

/** The page an event came from: a session and the page load within it. It is
 *  an address for an answer and gives nothing: an effect's completion is sent
 *  by the system whoever's page it started from. */
export interface Origin {
  sessionId: string
  clientId: string
}

interface Asking {
  origin?: Origin
  navigate?: string
  /** An effect was queued: what the event asked for is still being done. */
  started?: boolean
}

let asking: Asking | null = null

/**
 * Run one event's synchronous dispatch as asked from `origin`, and report
 * where a transition it committed sends that page. Every machine the event
 * reaches, through what it announces and the flows that hear it, is inside the one asking, so a
 * dispatch started within another keeps the outer one's.
 */
export function askedFrom<T>(
  origin: Origin | undefined,
  fn: () => T,
): { result: T; navigate?: string; started?: true } {
  if (asking) return { result: fn() }
  const mine: Asking = origin ? { origin } : {}
  asking = mine
  try {
    const result = fn()
    return {
      result,
      ...(mine.navigate !== undefined ? { navigate: mine.navigate } : {}),
      ...(mine.started ? { started: true as const } : {}),
    }
  } finally {
    asking = null
  }
}

/** A transition that committed names somewhere to go. One event sends its
 *  page to one place: the first transition to name one, which is the
 *  machine the event was sent to before any a flow sent to. */
export function recordNavigate(to: string): void {
  if (asking && asking.navigate === undefined) asking.navigate = to
}

const origins = new WeakMap<object, Origin>()

/** Remember, for an effect queued during this dispatch, the page whose event
 *  started it, so the effect's completion can answer that page. */
export function stampOrigin(invocation: object): void {
  if (asking) asking.started = true
  if (asking?.origin) origins.set(invocation, asking.origin)
}

export function originOf(invocation: object): Origin | undefined {
  return origins.get(invocation)
}
