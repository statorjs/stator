import { type AnyMachineDef, checkKey, type InstanceKey, instanceId } from '../engine/index.ts'
import { deferSentinel } from '../template/defer.ts'
import { isHtmlFragment } from '../template/types.ts'
import { isLocalPath, isSafeNavigationUrl } from '../wire/safe-url.ts'
import { closedTo } from './access.ts'
import { isStop, pass, StopSignal } from './pass.ts'
import {
  createRenderState,
  type DeferRecord,
  popDeferScope,
  pushDeferScope,
  type RenderState,
  runInRender,
} from './render-context.ts'
import {
  machinesFor,
  type RequestMachine,
  type RouteDefinition,
  type RouteRenderContext,
  type RouteRequest,
  type RouteResponseContext,
} from './routing.ts'
import type { SessionRuntime } from './session-runtime.ts'

export interface RenderResult {
  html: string
  renderState: RenderState
  /** Response side effects the render function wrote (status, headers, cookies).
   *  Caller (HTTP layer) is responsible for applying these to the outgoing
   *  HTTP response. */
  response: RenderedResponseEffects
}

export interface RenderedResponseEffects {
  status: number
  headers: Headers
  cookies: Array<{
    name: string
    value: string
    options: import('./routing.ts').RouteCookieOptions | undefined
    deleted: boolean
  }>
}

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/**
 * Build a fresh RouteResponseContext for a render. The render function
 * mutates this; the HTTP layer reads back the effects and applies them
 * to the outgoing Response.
 */
function createResponseContext(status = 200): {
  ctx: RouteResponseContext
  effects: RenderedResponseEffects
} {
  const effects: RenderedResponseEffects = {
    status,
    headers: new Headers(),
    cookies: [],
  }
  const ctx: RouteResponseContext = {
    get status() {
      return effects.status
    },
    set status(s: number) {
      effects.status = s
    },
    headers: effects.headers,
    cookies: {
      set(name, value, options) {
        effects.cookies.push({ name, value, options, deleted: false })
      },
      delete(name, options) {
        effects.cookies.push({
          name,
          value: '',
          options: { ...options, maxAge: 0 },
          deleted: true,
        })
      },
    },
    pass,
    notFound() {
      effects.status = 404
      throw new StopSignal()
    },
    redirect(to: string, status: number, options?: { external?: boolean }) {
      const external = options?.external === true
      if (!REDIRECTS.has(status)) {
        throw new Error(
          `stator: redirect() was given status ${String(status)}. Say which redirect it is: ` +
            '302 for a move that may change, 301 for one that will not (303, 307 and 308 are ' +
            'taken too): redirect(to, 302).',
        )
      }
      if (external ? !isSafeNavigationUrl(to) : !isLocalPath(to)) {
        throw new Error(
          external
            ? 'stator: redirect() was given a target that is not a URL a browser should follow.'
            : 'stator: redirect() was given a target that is not a path on this site. A value ' +
                'from the request goes through safeLocalPath() first, which gives a path or a ' +
                'fallback. A URL the app chose itself, on another origin, takes ' +
                '{ external: true } as a third argument.',
        )
      }
      effects.status = status
      effects.headers.set('Location', to)
      throw new StopSignal()
    },
  }
  return { ctx, effects }
}

/**
 * Build the route's render context from a SessionRuntime (which already
 * holds transient proxies for every machine the route depends on), then
 * invoke the route's render function under a fresh RenderState.
 *
 * RenderState lifetime in the current model is request-scoped: a GET
 * discards it after the response, a POST keeps it just long enough to
 * run `recompute` against the post-event state. SSE connections retain
 * it for the connection's lifetime.
 *
 * `request` carries URL-derived state and body access. `response` carries
 * side-effect helpers (status, headers, cookies). The render function
 * returns the rendered HTML; the HTTP layer combines the HTML with the
 * response effects to build the final Response.
 */
export interface RenderRouteOptions {
  /** Resolve `defer` slots (default true). The `/__events` re-diff baseline
   *  passes false: it runs under the session lock and must not kick defer I/O;
   *  its defer slots emit inert placeholders that the diff never touches. */
  resolveDeferred?: boolean
  /** Endpoint widths/aspects for `<Image>`/`<Picture>` (see RenderState.images). */
  images?: import('./images.ts').ImagesRenderInfo
  /** The status the response starts at (default 200); the route may still set its own. */
  status?: number
  /** Whether the session behind this render may reach a machine. Absent for
   *  a render no person is behind. A machine it may not reach is handed to
   *  the route closed: reading it refuses the request. */
  mayReach?: (def: AnyMachineDef, key?: InstanceKey) => boolean
  /** The route's machines for this request, already made ready. With none
   *  given they are made ready here. */
  machines?: PreparedMachines
  /** The machines the route named for this request, when the caller has
   *  already asked: the route's function is called once for a request. */
  named?: ReadonlyArray<RequestMachine>
}

/** A route's machines for one request, ready to be read. */
export interface PreparedMachines {
  /** One per machine the route named, in its order. */
  entries: Array<{ def: AnyMachineDef; proxy: unknown }>
  /** The ids of the instances of machines with a key that may be read. */
  reached: string[]
  /** A key did not fit its machine's schema: the page is not found. */
  notFound: boolean
}

/**
 * Make ready every machine a request names, before its render starts. This
 * is where an instance's `load` is awaited, all of a route's at once, so the
 * render that follows is synchronous and reads nothing that is still empty.
 *
 * For `Machine.at(key)` the order is the key, then whether the visitor may
 * reach that instance, and only then is it started, so a visitor who may not
 * reach an instance never brings one into being. No key at all names nothing:
 * the machine is handed over closed and the page decides.
 */
export async function prepareMachines(
  named: ReadonlyArray<RequestMachine>,
  runtime: SessionRuntime,
  opts: Pick<RenderRouteOptions, 'mayReach'>,
): Promise<PreparedMachines> {
  const prepared: PreparedMachines = { entries: [], reached: [], notFound: false }
  // Instances the visitor may reach, in the route's order, each loading as
  // the others do.
  const reaching: Array<{
    at: number
    def: AnyMachineDef
    key: InstanceKey
    reached: ReturnType<SessionRuntime['reachShared']>
  }> = []
  for (const { def, at } of named) {
    if (!at) {
      const proxy =
        opts.mayReach && !opts.mayReach(def) ? closedTo(def) : runtime.proxyFor(def.name)
      if (!proxy) {
        throw new Error(`stator: route reads "${def.name}" but it's not loaded into the runtime`)
      }
      prepared.entries.push({ def, proxy })
      continue
    }
    if (!def.key) {
      throw new Error(
        `stator: machine "${def.name}" has no key, so it has one instance and is named by itself.`,
      )
    }
    if (at.key === null || at.key === undefined) {
      prepared.entries.push({ def, proxy: closedTo(def) })
      continue
    }
    const checked = checkKey(def.key, at.key)
    if ('refused' in checked) {
      prepared.notFound = true
      prepared.entries.push({ def, proxy: closedTo(def) })
      continue
    }
    if (opts.mayReach && !opts.mayReach(def, checked.key)) {
      prepared.entries.push({ def, proxy: closedTo(def) })
      continue
    }
    reaching.push({
      at: prepared.entries.length,
      def,
      key: checked.key,
      reached: runtime.reachShared(def, checked.key),
    })
    prepared.entries.push({ def, proxy: closedTo(def) })
  }
  for (const { at, def, key, reached } of reaching) {
    const handle = await reached
    // `load` answered that the key names nothing.
    if ('missing' in handle) {
      prepared.notFound = true
      continue
    }
    if ('refused' in handle) {
      throw new Error(`stator: machine "${def.name}" cannot start an instance: ${handle.refused}`)
    }
    prepared.reached.push(instanceId(def.name, key))
    prepared.entries[at] = { def, proxy: handle.proxy }
  }
  return prepared
}

export async function renderRoute(
  route: RouteDefinition,
  routeKey: string,
  sessionId: string,
  runtime: SessionRuntime,
  request: RouteRequest,
  opts: RenderRouteOptions = {},
): Promise<RenderResult> {
  const state = createRenderState(sessionId, routeKey)
  state.resolveDeferred = opts.resolveDeferred ?? true
  state.images = opts.images
  const { ctx: responseCtx, effects } = createResponseContext(opts.status)
  const renderCtx: RouteRenderContext = {
    response: responseCtx,
  } as RouteRenderContext

  // The route's machines were named and made ready before this point. One
  // the visitor may not reach is handed over closed, and a key that names no
  // instance makes the page one that is not found, with nothing rendered.
  const prepared =
    opts.machines ??
    (await prepareMachines(opts.named ?? machinesFor(route, request), runtime, opts))
  for (const id of prepared.reached) state.reached.add(id)
  for (const { def, proxy } of prepared.entries) {
    if (def.name === 'response') {
      throw new Error(
        'stator: a machine cannot be named "response"; the render context reserves that key',
      )
    }
    ;(renderCtx as Record<string, unknown>)[def.name] ??= proxy
  }
  const handles = prepared.entries.map((entry) => entry.proxy)
  // A page that stops, with `notFound()` or a `return` of nothing, has no
  // markup: the response is its status and headers alone.
  let html = ''
  try {
    if (prepared.notFound) effects.status = 404
    else html = runInRender(state, () => route.render(renderCtx, request, handles))?.html ?? ''
  } catch (err) {
    if (!isStop(err)) throw err
  }
  if (state.resolveDeferred && state.deferred.length > 0) {
    html = await resolveDeferred(state, html)
  }
  return { html, renderState: state, response: effects }
}

/**
 * The `defer` resolve phase (v1: blocking-inline, no streaming). Runs after the
 * synchronous render, so it can `await` without losing `currentRenderState`.
 *
 * Drains `state.deferred` in batches: a resolve-window yield lets already-ready
 * data settle with no added latency, then the batch's resources are awaited in
 * parallel (bounded by the slowest, not the sum), then each slot's arm is
 * rendered and spliced into its sentinel. A defer arm may itself contain a
 * defer, which records during fill — so the loop drains until the page is quiet.
 */
async function resolveDeferred(state: RenderState, html: string): Promise<string> {
  while (state.deferred.length > 0) {
    const batch = state.deferred
    state.deferred = []
    // Macrotask yield: sync values, warm caches, already-resolved promises, and
    // multi-hop-but-instant chains settle here; real network/disk I/O does not.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.all(batch.map((record) => record.resource.settled))
    for (const record of batch) {
      // A function, so `$&` and its kin in rendered text are not replacement patterns.
      const filled = fillDeferSlot(state, record)
      html = html.replace(deferSentinel(record.slotId), () => filled)
    }
  }
  return html
}

/** Render a resolved defer slot's arm, scoped under the slot id (so nested
 *  static constructs get stable ids and machine reads are rejected). */
function fillDeferSlot(state: RenderState, record: DeferRecord): string {
  return runInRender(state, () => {
    pushDeferScope(state, record.slotId)
    try {
      const { resource } = record
      let fragment: ReturnType<DeferRecord['ready']>
      if (resource.status === 'fulfilled') {
        fragment = record.ready(resource.value)
      } else if (record.error) {
        fragment = record.error(resource.reason)
      } else {
        // No error arm — let the rejection bubble to route-level error handling.
        throw resource.reason
      }
      if (!isHtmlFragment(fragment)) {
        throw new Error('stator: a defer() ready/error arm must return an html`...` result')
      }
      return fragment.html
    } finally {
      popDeferScope(state)
    }
  })
}
