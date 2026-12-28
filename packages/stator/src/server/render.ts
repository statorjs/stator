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
import type {
  RouteDefinition,
  RouteRenderContext,
  RouteRequest,
  RouteResponseContext,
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

  // `Machine.at(key)`, named by the page as it renders. The key is checked
  // first, then whether the visitor may reach that instance, and only then is
  // it started: a key that does not fit is a page that is not found, and a
  // visitor who may not reach it never brings an instance into being.
  state.reach = (at) => {
    const def = at.def as AnyMachineDef
    if (!def.key) {
      throw new Error(
        `stator: machine "${def.name}" has no key, so it has one instance and is named by itself.`,
      )
    }
    // No key to name an instance with, so there is nothing this visitor
    // could reach: the machine is handed over closed, and the page decides.
    if (at.key === null || at.key === undefined) return closedTo(def)
    const checked = checkKey(def.key, at.key)
    if ('refused' in checked) {
      effects.status = 404
      throw new StopSignal()
    }
    if (opts.mayReach && !opts.mayReach(def, checked.key)) return closedTo(def)
    const reached = runtime.reachShared(def, checked.key)
    if ('refused' in reached) {
      throw new Error(`stator: machine "${def.name}" cannot start an instance: ${reached.refused}`)
    }
    state.reached.add(instanceId(def.name, checked.key))
    return reached.proxy
  }

  for (const def of route.machines) {
    if (def.name === 'response') {
      throw new Error(
        'stator: a machine cannot be named "response"; the render context reserves that key',
      )
    }
    // An instance of a machine with a key is named as the page renders.
    if (def.key) continue
    const proxy = opts.mayReach && !opts.mayReach(def) ? closedTo(def) : runtime.proxyFor(def.name)
    if (!proxy) {
      throw new Error(`stator: route reads "${def.name}" but it's not loaded into the runtime`)
    }
    ;(renderCtx as Record<string, unknown>)[def.name] = proxy
  }
  // A page that stops, with `notFound()` or a `return` of nothing, has no
  // markup: the response is its status and headers alone.
  let html = ''
  try {
    html = runInRender(state, () => route.render(renderCtx, request))?.html ?? ''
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
