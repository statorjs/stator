/**
 * The slice of runtime context an action or guard needs while a single
 * event is being processed:
 *   - `runtime` so it can resolve `reads:` proxies on demand (both session
 *     and app-scoped) via the active SessionRuntime
 *   - `touched` for cross-machine subscription listeners to record which
 *     machines need recomputed patches after the event settles
 *
 * Populated by `SessionRuntime.processEvent`. A single dispatch may fan
 * out through subscription listeners that synchronously call
 * `actor.send` on other machines; all of those nested calls share this
 * same context, so actions running in any of them see the same runtime.
 */
export interface DispatchContext {
  /** Resolves a peer by name. A `SessionRuntime` is one. A delivery with no
   *  session behind it resolves among shared machines alone. */
  runtime: { proxyFor(name: string): unknown }
  touched: Set<string>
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
