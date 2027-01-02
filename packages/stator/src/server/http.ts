import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { type Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { SessionRef } from '../engine/flow.ts'
import {
  type AnyMachineDef,
  checkKey,
  describeMachine,
  instanceId,
  keyOf,
} from '../engine/index.ts'
import { escapeAttribute } from '../template/parser.ts'
import type { Directive, WireEnvelope } from '../wire/index.ts'
import { isNotReachable, mayReach, NOT_REACHABLE } from './access.ts'
import { applyRenderedEffects, bodyRefusedBySchema, runApiRoute } from './api-route.ts'
import { bodyLimit } from './body-limit.ts'
import { crossSiteGuard } from './csrf.ts'
import { scheduleSessionEffects } from './effects.ts'
import { record, replayFor } from './event-dedupe.ts'
import { sessionRef } from './flows.ts'
import { hydrateForRead } from './hydrate-read.ts'
import {
  type ImagesRenderInfo,
  type ResolvedImagesConfig,
  serveImage,
  unlistedWidthNotice,
} from './images.ts'
import { buildInspectPayload } from './inspect.ts'
import { layoutFingerprint } from './layout-fingerprint.ts'
import { scopedLogger } from './logger.ts'
import type { MachineStore } from './machine-store.ts'
import type { MiddlewareDefinition } from './middleware.ts'
import { isPass } from './pass.ts'
import { runQueryRoute } from './query-route.ts'
import { initialSyncPatches, recompute } from './recompute.ts'
import { type RenderResult, renderRoute } from './render.ts'
import {
  type DerivedCachingConfig,
  deriveCacheControl,
  markDerivedCaching,
  withContextHeaders,
  withdrawCachingForCookies,
} from './response-context.ts'
import { endIfRevoked } from './revocations.ts'
import type { DiscoveredRoute } from './route-discovery.ts'
import { buildRouteRequest } from './route-request.ts'
import {
  isStatorQueryRoute,
  machinesFor,
  type PageRequest,
  type RouteDefinition,
} from './routing.ts'
import {
  CLAIMS_KEY,
  claimsNow,
  getOrCreateSessionId,
  getSessionState,
  peekSessionId,
  replaceEndedSession,
  resumeSession,
  sessionUse,
  withRequestSessionLock,
} from './session.ts'
import { SessionRuntime } from './session-runtime.ts'
import { expireIfDue } from './sessions.ts'
import {
  closeIfSessionExpired,
  enqueue,
  enqueueOrdered,
  fanOut,
  markAway,
  registerConnection,
  sessionDueAt,
  unregisterConnection,
} from './sse.ts'
import { validateEvent } from './validate-event.ts'

/** Every event type a machine's chart handles anywhere (any state's `on`, or
 *  machine-level `on`), computed once per definition. */
const handledByDef = new WeakMap<AnyMachineDef, ReadonlySet<string>>()
function handledEvents(def: AnyMachineDef): ReadonlySet<string> {
  let set = handledByDef.get(def)
  if (!set) {
    set = new Set(describeMachine(def).events)
    handledByDef.set(def, set)
  }
  return set
}

/** Exported for tests that watch the request logger's levels. */
export const httpLog = scopedLogger('http')

export interface HttpConfig {
  routes: DiscoveredRoute[]
  store: MachineStore
  staticDir?: string
  /** Resolved image-serving config — present mounts the endpoint at
   *  `images.path` (see server/images.ts). */
  images?: ResolvedImagesConfig
  /** Optional hook to inject extra `<head>` HTML for a GET route, keyed by the
   *  route's file path. The dev server uses this to inline collected scoped CSS
   *  (SSR head injection). Inserted at the `</head>` boundary. */
  headExtras?: (filePath: string) => string | Promise<string>
  /** What a route's page offers the browser, by the file that renders it.
   *  Undefined (the lookup, or its answer) leaves that route ungated. */
  offeredEvents?: (
    routeFile: string,
  ) => Promise<
    | { types: ReadonlySet<string>; open: readonly string[]; machines?: ReadonlySet<string> }
    | undefined
  >
  /** See `StatorConfig.events.gate`. Default `enforce`. */
  eventGate?: 'enforce' | 'warn' | 'off'
  /** See `StatorConfig.events.maxBytes`. Default 64 KiB. */
  eventMaxBytes?: number
  /** See `StatorConfig.requests.maxBodyBytes`. Undefined: no project limit
   *  (a route can still set its own). */
  maxBodyBytes?: number
  /** Serve the dev inspector asset at `/@stator/inspector.js`. The dev server
   *  sets this and injects the script tag; production leaves it off. */
  inspector?: boolean
  /** Serve the state-inspection endpoint at `/@stator/inspect` — the caller's
   *  own session's machine snapshots plus the machine/route catalog. Only the
   *  dev servers set this; production never does (machine context is working
   *  state and may hold anything), even when it opts into the wire toolbar. */
  inspect?: boolean
  /** SSE heartbeat interval in ms (default 25s). Tests shorten it. */
  ssePingMs?: number
  /** See `StatorConfig.realtime.offlineAfterMs`. Default 30s. */
  offlineAfterMs?: number
  /** Origins allowed to make cross-site writes despite the guard (exact or
   *  wildcard-subdomain). Feeds the default `crossSiteGuard`. */
  trustedOrigins?: readonly string[]
  /** Session cookie `SameSite`. `Strict` flips the guard to allowlist-only for
   *  same-site writes too. */
  sameSite?: 'Lax' | 'Strict'
  /** Canonical app origin, exposed to middleware via `stator(c).origin`. */
  origin?: string
  /** The key the session cookie and signed cookies are signed with. */
  secret: string
  /** Build identifier — per-boot in dev, per-build in prod. Emitted into live
   *  pages as `<meta name="stator-build">`; the client echoes it on /__sse
   *  connect, and a mismatch reloads the page (its slot map may be stale). */
  buildId?: string
  /** Resolved CORS read policy, exposed via `stator(c).cors`. */
  cors?: { origins: readonly string[]; credentials: boolean }
  /** The app's discovered `middleware.ts` definition (if any). `withDefaults`
   *  controls whether the framework security stack is prepended. */
  middleware?: MiddlewareDefinition
  /** Layer-3 derived Cache-Control: emitted on GET responses the framework can
   *  PROVE anonymous-identical (no session reads declared, no session use or
   *  claims read while handling, nothing hand-set). Absent → never emitted
   *  (the dev servers leave it off so editing always re-renders). */
  caching?: DerivedCachingConfig
}

/** Placeholder sid for session-free page renders — `loadGraph` loads only
 *  session-lifecycle machines, so on app-only routes this never reaches the
 *  store; it exists to keep SessionRuntime's signature honest. */
const ANONYMOUS_SID = '@anonymous'

/** The body of a POST to `/__events`. */
interface EventBody {
  machine: string
  /** An island's `dispatch(Machine.at(key), …)`: the key as the island wrote
   *  it, for a `machine` that is the machine's name. A page's own events name
   *  the instance by its id and carry no key. */
  key?: unknown
  event: { type: string; [key: string]: unknown }
  /** Client-generated idempotency key — see server/event-dedupe.ts. */
  eventId?: string
}

/** Read the envelope of an event POST, or say in a sentence what is wrong
 *  with it. Only the envelope: what the event's own fields must be is the
 *  machine's schema, checked later by `validateEvent`. */
function readEventBody(text: string): EventBody | { problem: string } {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { problem: 'the body is not JSON' }
  }
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
  if (!isObject(json)) return { problem: 'the body is not a JSON object' }
  const { machine, event, eventId, key } = json
  if (typeof machine !== 'string') return { problem: '"machine" must be a string' }
  if (!isObject(event)) return { problem: '"event" must be an object' }
  if (typeof event.type !== 'string') return { problem: '"event.type" must be a string' }
  if (eventId !== undefined) {
    if (typeof eventId !== 'string' || eventId.length < 1 || eventId.length > 128) {
      return { problem: '"eventId" must be a string of 1 to 128 characters' }
    }
  }
  return {
    machine,
    ...(key !== undefined && key !== null ? { key } : {}),
    event: event as EventBody['event'],
    ...(eventId !== undefined ? { eventId } : {}),
  }
}

/** Compiled matcher: turns `/p/:id` into a regex that captures params. */
interface RouteMatcher {
  route: DiscoveredRoute
  regex: RegExp
}

function compileMatcher(route: DiscoveredRoute): RouteMatcher {
  // Translate Hono-pattern (`/p/:id`) into a regex that matches a literal
  // URL path and captures each param value.
  // A rest segment (`*name`) consumes the remainder including its leading slash,
  // so it can match zero segments (`/files` for `/files/[...path]`).
  const parts = route.urlPath.split('/')
  let pattern = ''
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!
    if (seg.startsWith('*')) {
      // Absorb the preceding `/` and match the (possibly empty) remainder.
      pattern = `${pattern.replace(/\/$/, '')}(?:/(.*))?`
    } else if (seg.startsWith(':')) {
      // A param may carry a literal suffix (`:id.json`): the capture stops
      // before the suffix, lazily, so `/p/a.b.json` yields id `a.b`.
      const dot = seg.indexOf('.')
      if (dot === -1) {
        pattern += '([^/]+)'
      } else {
        pattern += `([^/]+?)${seg.slice(dot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
      }
      if (i < parts.length - 1) pattern += '/'
    } else {
      pattern += seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (i < parts.length - 1) pattern += '/'
    }
  }
  return { route, regex: new RegExp(`^${pattern}$`) }
}

/** One matcher's result against a literal path: the route plus its
 *  extracted path params. */
interface PathMatch {
  route: DiscoveredRoute
  params: Record<string, string>
}

function decodeParams(
  names: readonly string[],
  result: RegExpExecArray,
): Record<string, string> | null {
  const params: Record<string, string> = {}
  try {
    names.forEach((name, i) => {
      params[name] = decodeURIComponent(result[i + 1] ?? '')
    })
  } catch {
    return null
  }
  return params
}

/**
 * Match a literal URL path against every compiled matcher that matches it,
 * in `matchers`' own (priority-sorted) order — every candidate a 404-
 * cascading GET dispatch might need to try, not just the first.
 */
function matchAllPaths(matchers: RouteMatcher[], literalPath: string): PathMatch[] {
  const matches: PathMatch[] = []
  for (const m of matchers) {
    const result = m.regex.exec(literalPath)
    if (!result) continue
    const params = decodeParams(m.route.paramNames, result)
    // A malformed percent-escape names no resource, so it is no match (a 404).
    if (params) matches.push({ route: m.route, params })
  }
  return matches
}

/**
 * Match a literal URL path against compiled matchers. Returns the FIRST
 * matched route + extracted params, or null if nothing matches — for call
 * sites resolving an already-known route key (the SSE/event endpoints),
 * where there is exactly one right answer and no cascading question.
 */
function matchPath(matchers: RouteMatcher[], literalPath: string): PathMatch | null {
  return matchAllPaths(matchers, literalPath)[0] ?? null
}

/** True when any segment of a urlPath is a rest/catch-all (`*name`). */
function isRestPattern(urlPath: string): boolean {
  return urlPath.split('/').some((seg) => seg.startsWith('*'))
}

/** True when any segment of a urlPath is a suffixed param (`:name.ext`) —
 *  the file-extension-routing pattern (`[id].json.ts` → `/p/:id.json`). */
function isSuffixedParamPattern(urlPath: string): boolean {
  return urlPath.split('/').some((seg) => seg.startsWith(':') && seg.includes('.'))
}

/**
 * Candidates a 404-cascading GET dispatch may actually try, in priority
 * order.
 *
 * Two matches can structurally overlap for one literal URL in ways that
 * were never meant to form a "try something more general" chain:
 *
 *   - A suffixed param (`/p/:id.json`, from `[id].json.ts`) and its bare
 *     sibling (`/p/:id`) — `compileMatcher`'s bare `:id` regex doesn't
 *     exclude dots, so both structurally match `/p/abc.json`. The suffix
 *     is the author's own explicit, dedicated handler for exactly that
 *     extension (`sortRoutes`'s own doc comment: "so `/p/:id.json` wins
 *     `/p/abc.json` before `/p/:id` can swallow it") — nothing ranked
 *     below it, bare OR rest, is a MORE correct answer than what was
 *     written on purpose for this exact case. (A rest/catch-all can't
 *     even carry a suffix of its own — `filePathToRoute` rejects
 *     `[...name].ext` outright — so it's exactly as wrong a fallback here
 *     as bare is: confirmed against a real app, examples/live-poll's
 *     `/p/:id.json` data route + `/p/:id` HTML page pair, where a 404
 *     from the JSON route cascading into the page handed back HTML for a
 *     request that explicitly asked for JSON.) So a winning suffixed
 *     match is unconditionally terminal — no cascading at all, into
 *     anything, once it's the one that matched.
 *   - Anything bare/static vs. a rest/catch-all IS a legitimate fallback
 *     chain (`routes/media/[...path].ts`, this feature's original
 *     motivating case) — a catch-all stays cascade-eligible unless the
 *     winning match was itself suffixed.
 */
function passCandidates<T extends PathMatch>(all: T[]): T[] {
  if (all.length === 0) return all
  const winner = all[0]!
  if (isSuffixedParamPattern(winner.route.urlPath)) return [winner]
  return [winner, ...all.slice(1).filter((m) => isRestPattern(m.route.urlPath))]
}

/**
 * The route a page's /__sse and /__events requests belong to. A GET cascades
 * past a 404, so the page may have been rendered by a later candidate than
 * the first match; such a page sends that route's `urlPath` as `pattern`.
 * `'stale'` when it names a route that is not a GET candidate for the path.
 */
function resolvePageRoute(
  matchers: RouteMatcher[],
  literalPath: string,
  pattern: string | undefined,
  statusMatchers: RouteMatcher[] = [],
): PathMatch | 'stale' | null {
  if (!pattern) return matchPath(matchers, literalPath)
  const candidates = passCandidates(
    matchAllPaths(matchers, literalPath).filter((m) => !!m.route.GET),
  )
  return (
    candidates.find((m) => m.route.urlPath === pattern) ??
    // The page shown for a status names itself the same way.
    matchAllPaths(statusMatchers, literalPath).find((m) => m.route.urlPath === pattern) ??
    'stale'
  )
}

/** The reload sent to a page whose `pattern` names no route for its path. Its
 *  token is one no page fingerprint equals, so the client's record of the
 *  attempt outlives a reload that hands the same page back. */
const STALE_ROUTE_RELOAD: Directive = { type: 'reload', reason: 'layout', layout: 'pattern' }

/** Whether a render ended in the fence sending the request somewhere else. */
const redirects = (rendered: RenderResult): boolean =>
  rendered.response.status >= 300 &&
  rendered.response.status < 400 &&
  rendered.response.headers.has('Location')

/** Parse a route key like "GET /p/abc-123" into method + literal path. */
function parseRouteKey(
  routeKey: string,
): { method: string; path: string; query: Record<string, string | undefined> } | null {
  const space = routeKey.indexOf(' ')
  if (space < 0) return null
  const target = routeKey.slice(space + 1)
  // The page's ?query travels IN the route key — a baseline re-render for a
  // query-dependent page (facets, pagination) must see the same request the
  // GET did, or its diffs describe a page the browser isn't showing.
  const q = target.indexOf('?')
  const path = q === -1 ? target : target.slice(0, q)
  const query: Record<string, string | undefined> = {}
  if (q !== -1) {
    for (const [k, v] of new URLSearchParams(target.slice(q + 1))) query[k] = v
  }
  return { method: routeKey.slice(0, space), path, query }
}

/**
 * Admission probes. `/__events` and `/__sse` act on a page they name out of
 * band, so the app's middleware, which guards by request path, never sees
 * that page's path on them. Before either endpoint touches the page, the
 * framework asks the whole middleware stack the question a navigation would:
 * a GET for the page's own URL, with the caller's headers. The page dispatch
 * recognises the probe and answers it without rendering.
 */
const admissionProbes = new WeakSet<Request>()
const admittedProbes = new WeakSet<Request>()

export async function buildHonoApp(config: HttpConfig): Promise<Hono> {
  const app = new Hono()
  // Render-side view of the images config: `<Image>`/`<Picture>` read this
  // from the render state so their URLs can't drift from the endpoint.
  const imagesInfo = config.images
    ? { widths: config.images.widths, aspectRatios: config.images.aspectRatios }
    : undefined
  // `inspect` is the dev servers' flag: a dev session reads these scripts in
  // the browser's debugger, production ships them small.
  const minifyScripts = !config.inspect
  const clientJs = await bundleScript('runtime', minifyScripts)

  // Request logger: one line per request with method, path, status, duration.
  // SSE endpoints stay open indefinitely; we log on entry, not on close.
  app.use('*', async (c, next) => {
    if (admissionProbes.has(c.req.raw)) return next()
    const start = performance.now()
    await next()
    withdrawCachingForCookies(c)
    const ms = Math.round(performance.now() - start)
    const status = c.res.status
    const isLive = c.req.path === '/__sse'
    // Successful requests log at debug (one line per asset is prod noise); 4xx
    // warns and 5xx errors stay visible at the default level. A 422 from
    // /__events is a guard's refusal (a visitor's typo, not a fault), so it
    // logs at debug like a 200. So does a 422 for a body that failed a command
    // route's schema. A 422 a handler chose to return is the handler's, and
    // still warns.
    const refused = status === 422 && (c.req.path === '/__events' || bodyRefusedBySchema(c))
    httpLog[status >= 500 ? 'error' : status >= 400 && !refused ? 'warn' : 'debug'](
      {
        method: c.req.method,
        path: c.req.path,
        status,
        ms,
        sse: isLive || undefined,
      },
      isLive ? 'sse open' : 'request',
    )
  })

  // Context bridge — expose resolved config to every middleware (cors, app
  // middleware) that follows, off `stator(c)`. Runs first. Sessions are LAZY
  // (the cacheable-read-path layer 1): an arriving cookie RESUMES its session
  // (claims eager-loaded, no cookie write), but first contact establishes
  // nothing — creation happens only at a dispatch, a session-machine read, an
  // SSE connect, or an explicit session op. Anonymous reads therefore carry
  // no Set-Cookie and stay CDN-cacheable. Dirty claims persist at the end,
  // to the current (possibly rotated or just-established) sid.
  app.use('*', async (c, next) => {
    c.set('stator', {
      origin: config.origin,
      trustedOrigins: config.trustedOrigins ?? [],
      sameSite: config.sameSite ?? 'Lax',
      cors: config.cors,
    })
    // Stash the store so middleware session ops (rotate/clear) can act now.
    c.set('statorStore', config.store)
    // Stash the signing key, for the session cookie and the cookie jar's
    // signed methods.
    c.set('statorSecret', config.secret)
    sessionUse(c)
    const resumed = resumeSession(c)
    if (resumed) {
      // A session a flow ended, or one whose time has come, is deleted here,
      // before anything reads it.
      // The visitor is anonymous, under a new id.
      const ended =
        (await endIfRevoked(config.store, resumed.sid)) ||
        (await expireIfDue(config.store, resumed.sid))
      if (ended) replaceEndedSession(c, resumed)
      resumed.claims = (await config.store.persistence.get(resumed.sid, CLAIMS_KEY)) ?? undefined
      resumed.claimsSaved = JSON.stringify(resumed.claims)
    }
    await next()
    // A request that took its session's lock saved its claims inside it.
    // What is left is a request that took none, such as a page that reads no
    // session machine. Re-read: the session may have been established
    // mid-request, and rotation changes `.sid` in place.
    const session = getSessionState(c)
    if (session?.claimsDirty) {
      await withRequestSessionLock(c, config.store, session.sid, async () => {})
    }
  })

  // Compile matchers for every route, in discovery's specificity order. Our own
  // matcher (not Hono's router) is the routing authority: GET/API dispatch and
  // SSE/POST resolution all go through `matchPath`, so rest params (`*name`) and
  // specificity ordering behave identically everywhere. Hono only routes the
  // fixed framework endpoints (static exact paths it prioritizes over `*`).
  //
  // A page for a status other than 404 is kept apart. It answers no request by
  // its path, and is looked up only for a response that carries its status.
  const isStatusOnly = (route: DiscoveredRoute) => !!route.statusPage && !route.isNotFoundFallback
  const matchers: RouteMatcher[] = config.routes
    .filter((route) => !isStatusOnly(route))
    .map(compileMatcher)
  const statusMatchers: RouteMatcher[] = config.routes.filter(isStatusOnly).map(compileMatcher)

  // Security defaults (unless the app opted out via dangerouslyDefineMiddleware),
  // then the app's own middleware — all ahead of route matching, so a guard here
  // can't be missed by a route added later. crossSiteGuard runs before matching,
  // so a cross-site write to an unknown path 403s (not a route-revealing 404).
  const mw = config.middleware
  if (mw?.withDefaults ?? true) {
    app.use(
      '*',
      crossSiteGuard({
        trustedOrigins: config.trustedOrigins,
        strict: config.sameSite === 'Strict',
      }),
    )
  }
  // Request body limits: framework plumbing, not a security default, so it
  // runs with or without them. After the cross-site guard (a cross-site write
  // is still a 403) and before the app's middleware, so a body read there is
  // counted too. Resolves the route the same way command dispatch does below.
  app.use(
    '*',
    bodyLimit({
      match: (path) => matchPath(matchers, path)?.route,
      maxBodyBytes: config.maxBodyBytes,
    }),
  )
  for (const handler of mw?.handlers ?? []) {
    app.use('*', handler)
  }

  /**
   * Would the app's middleware admit this caller to the page `target` (a path
   * with its query)? Undefined when it would; otherwise the response the
   * middleware gave instead. An app with no middleware of its own has nothing
   * to ask.
   */
  const refusal = async (c: Context, target: string): Promise<Response | undefined> => {
    if ((mw?.handlers.length ?? 0) === 0) return undefined
    const headers = new Headers(c.req.raw.headers)
    headers.delete('content-length')
    headers.delete('content-type')
    const probe = new Request(new URL(target, c.req.url), { method: 'GET', headers })
    admissionProbes.add(probe)
    const res = await app.fetch(probe, c.env)
    return admittedProbes.has(probe) ? undefined : res
  }

  const getMatchers = matchers // SSE/POST filter by `.GET` after matching

  app.get('/static/client.js', (c) => serveScript(c, clientJs))

  // Dev inspector asset — served only when enabled (the dev server injects the
  // matching script tag). Bundled lazily on first build of the app.
  if (config.inspector) {
    const inspectorJs = await bundleScript('inspector', minifyScripts)
    app.get('/@stator/inspector.js', (c) => serveScript(c, inspectorJs))
  }

  // Dev state inspection — cookie-scoped to the caller's own session (the
  // request bridge above established it). See server/inspect.ts for the
  // privacy stance; the flag is dev-server-only by construction.
  if (config.inspect) {
    app.get('/@stator/inspect', async (c) => {
      const payload = await buildInspectPayload({
        store: config.store,
        routes: config.routes,
        // Inspecting IS session use — the route shows the caller's own
        // session, so establish one for a first-contact dev visit.
        sessionId: getOrCreateSessionId(c).sessionId,
        buildId: config.buildId,
      })
      c.header('Cache-Control', 'no-cache')
      return c.json(payload)
    })
  }

  if (config.staticDir) {
    const staticDir = resolve(config.staticDir)
    app.get('/static/*', async (c) => {
      const rel = c.req.path.replace(/^\/static\//, '')
      // Containment check: resolve, then require the result to stay under
      // staticDir. This defeats `..` traversal AND absolute-path escapes —
      // `/static//etc/passwd` yields rel `/etc/passwd`, which `resolve` would
      // otherwise honor verbatim (discarding staticDir) and serve. A lexical
      // `..` check alone misses the absolute-path case.
      const full = resolve(staticDir, rel)
      if (full !== staticDir && !full.startsWith(staticDir + sep)) {
        return c.text('forbidden', 403)
      }
      try {
        const st = await stat(full)
        if (!st.isFile()) return c.text('not found', 404)

        // Caching contract: `/static/assets/*` is the framework's hashed-output
        // namespace (island bundles, emitted URL assets) — content-addressed by
        // construction, so a year of `immutable` is correct. Everything else
        // under `/static/` is user files with stable names: always revalidate,
        // but revalidation is a bodyless 304 (ETag from size+mtime, plus
        // Last-Modified for validators that only speak dates).
        const etag = `"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`
        c.header(
          'Cache-Control',
          rel.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=0, must-revalidate',
        )
        c.header('ETag', etag)
        c.header('Last-Modified', st.mtime.toUTCString())

        const inm = c.req.header('if-none-match')
        if (inm) {
          if (etagMatches(inm, etag)) return c.body(null, 304)
        } else {
          const ims = Date.parse(c.req.header('if-modified-since') ?? '')
          // HTTP dates have second precision; compare mtime truncated to match.
          if (!Number.isNaN(ims) && Math.trunc(st.mtimeMs / 1000) * 1000 <= ims) {
            return c.body(null, 304)
          }
        }

        const buf = await readFile(full)
        c.header('Content-Type', contentTypeFor(rel))
        return c.body(buf)
      } catch {
        return c.text('not found', 404)
      }
    })
  }

  if (config.images) {
    const images = config.images
    // Dev only (`inspect` is the dev servers' flag): name an unlisted width
    // once, with the page that asked, so its template can be fixed.
    const noticed = new Set<string>()
    app.get(`${images.path}/*`, async (c) => {
      let rel: string
      try {
        rel = decodeURIComponent(c.req.path.slice(images.path.length + 1))
      } catch {
        return c.text('not found', 404) // malformed percent-encoding is a 404, not a 500
      }
      if (config.inspect) {
        const notice = unlistedWidthNotice(
          images.widths,
          c.req.query('w'),
          c.req.query('h') !== undefined,
        )
        if (notice && !noticed.has(notice)) {
          noticed.add(notice)
          httpLog.warn({ path: c.req.path, page: c.req.header('referer') }, `stator: ${notice}`)
        }
      }
      return withContextHeaders(
        c,
        await serveImage(
          images,
          rel,
          c.req.query('w'),
          c.req.query('h'),
          c.req.header('if-none-match') ?? null,
        ),
      )
    })
  }

  // SSE endpoint. The connection's runtime + renderState stay alive for
  // the connection's lifetime — this is the one place per-session state
  // outlives a request, because the connection *is* one (very long) request.
  app.get('/__sse', async (c) => {
    const routeKey = c.req.query('route')
    if (!routeKey) return c.text('missing route param', 400)
    const parsed = parseRouteKey(routeKey)
    if (parsed?.method !== 'GET') {
      return c.text(`malformed route key "${routeKey}"`, 400)
    }
    const matched = resolvePageRoute(
      getMatchers,
      parsed.path,
      c.req.query('pattern'),
      statusMatchers,
    )
    if (matched === 'stale') {
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({ data: JSON.stringify({ directives: [STALE_ROUTE_RELOAD] }) })
      })
    }
    if (!matched?.route.GET) {
      return c.text(`unknown route "${routeKey}"`, 404)
    }
    const route = matched.route.GET
    if (isStatorQueryRoute(route)) {
      return c.text(`route "${routeKey}" is a data route — data routes are not live`, 400)
    }
    const turnedAway = await refusal(c, routeKey.slice(routeKey.indexOf(' ') + 1))
    if (turnedAway) {
      return c.text(
        'not admitted to this route',
        (turnedAway.status >= 400 ? turnedAway.status : 403) as ContentfulStatusCode,
      )
    }
    if (!route.live) {
      return c.text(`route "${routeKey}" is not declared live: true`, 400)
    }
    // The SSE endpoint's own Request becomes the connection's request
    // object for fan-out renders. params come from the matched literal path;
    // the page's ?query rides in the route key.
    const { sessionId } = getOrCreateSessionId(c)
    const request = {
      ...buildRouteRequest(c, matched.route.paramNames),
      params: matched.params,
      query: parsed.query,
      session: route.session
        ? await sessionRef(config.store, { id: sessionId, held: true })
        : undefined,
    }

    // Tell intermediate proxies (Fly edge, nginx, others) not to buffer the
    // response. Without this, small SSE messages can accumulate in a proxy
    // buffer waiting for a fill threshold, producing batched / dropped-
    // looking delivery on the client.
    c.header('X-Accel-Buffering', 'no')

    return streamSSE(c, async (stream) => {
      // Build-id handshake: this page was rendered against a server build
      // (`build` param, from its `stator-build` meta). If ours differs — a dev
      // restart or a deploy since page load — its DOM↔slot-ID map may be stale,
      // so reload to fetch a fresh page instead of resyncing onto it. Checked
      // before any render/registration: a doomed connection does no work.
      const pageBuild = c.req.query('build')
      if (config.buildId && pageBuild && pageBuild !== config.buildId) {
        await stream.writeSSE({
          data: JSON.stringify({
            directives: [{ type: 'reload', reason: 'build', build: config.buildId }],
          }),
        })
        return
      }

      const runtime = new SessionRuntime(sessionId, config.store, claimsNow(c))
      // As a page request does: a machine this connection is the first to
      // load is saved, and its entry effect is scheduled.
      const named = machinesFor(route, request)
      await hydrateForRead(
        runtime,
        config.store,
        named.map((machine) => machine.def),
      )
      let rendered: RenderResult
      try {
        rendered = await renderRoute(route, routeKey, sessionId, runtime, request, {
          images: imagesInfo,
          mayReach: (def, key) => mayReach(c, def, key),
          named,
        })
      } catch (err) {
        if (!isPass(err) && !isNotReachable(err)) throw err
        // The route passes on this request, so the page was rendered by
        // another and named none. Or the session may no longer reach a
        // machine the page shows. Either way it is not a page to patch, and
        // loading it again gets the visitor what they should now see.
        if (isNotReachable(err)) httpLog.debug({ route: routeKey }, err.message)
        runtime.dispose()
        await stream.writeSSE({ data: JSON.stringify({ directives: [STALE_ROUTE_RELOAD] }) })
        return
      }
      // The page's own fence now sends this session somewhere else, as it
      // does a session that may no longer reach what the page shows. There
      // is nothing here to patch, and loading again follows the redirect.
      if (redirects(rendered)) {
        runtime.dispose()
        await stream.writeSSE({ data: JSON.stringify({ directives: [STALE_ROUTE_RELOAD] }) })
        return
      }
      const { renderState } = rendered

      // Layout handshake: the page echoes the fingerprint of the HTML it holds
      // (`layout` param, from its `stator-layout` meta). When this render's
      // differs, its root-scope ids address other elements than the page's,
      // so the page reloads instead of taking a sync computed from it.
      const reload = layoutReload(c.req.query('layout'), rendered, routeKey)
      if (reload) {
        runtime.dispose()
        await stream.writeSSE({ data: JSON.stringify({ directives: [reload] }) })
        return
      }

      // The handler parks on `finished` until the connection ends. Both ways
      // out resolve it: the client aborting, and the server hanging up on a
      // superseded connection. A server-side `stream.close()` does NOT raise
      // onAbort, so without the second path an evicted connection would leave
      // its heartbeat interval running for the life of the process.
      //
      // Subscribe BEFORE registering — and before the ': open' flush and the
      // initial sync below. Hono fires its abort subscribers exactly once, at
      // abort time (utils/stream.ts), so a listener added after the client has
      // already gone is never called: the connection would sit in the registry
      // for the life of the process, pinning its SessionRuntime and taking a
      // slice of every fan-out. A page that opens the channel and immediately
      // navigates away hits that window every time.
      let finish!: () => void
      const finished = new Promise<void>((resolveFn) => {
        finish = resolveFn
      })
      stream.onAbort(() => finish())

      const conn = registerConnection({
        sessionId,
        clientId: c.req.query('client'),
        routeKey,
        pattern: matched.route.urlPath,
        ...(config.offlineAfterMs !== undefined ? { offlineAfterMs: config.offlineAfterMs } : {}),
        route,
        request,
        runtime,
        renderState,
        sessionDueAt: await sessionDueAt(config.store.persistence, sessionId),
        send: async (data: string) => {
          await stream.writeSSE({ data })
        },
        close: () => {
          void stream.close()
          finish()
        },
      })

      // Force an immediate flush so edge proxies commit response headers
      // and consider the stream "alive" before any fan-out arrives.
      await stream.write(': open\n\n')

      // Converge the page onto this connection's baseline: the DOM was
      // rendered at page-GET time, the baseline at connect time, and any
      // state change in between (an effect settling mid-navigation) would
      // otherwise never reach this page.
      //
      // Sent even with nothing to converge. It is the first message in the
      // connection's order and tells the page which connection it is now on,
      // so an answer to a dispatch that follows at once can be placed.
      const sync = initialSyncPatches(renderState, runtime)
      enqueueOrdered(conn, sync.length > 0 ? { patches: sync } : {})

      // Heartbeat every 25s. This is a real DATA message, not a comment, on
      // purpose: SSE comments keep proxies from reaping the connection but
      // are invisible to the browser's EventSource API — a client can't
      // detect a half-open zombie (device sleep, silent NAT drop: no FIN
      // ever arrives, no error fires) unless liveness is OBSERVABLE. The
      // runtime tracks last-message time and reconnects when pings stop.
      const keepAlive = setInterval(() => {
        // Through the same queue fan-out uses, so it is bounded like any other
        // write: a half-open socket never settles its writes, and the heartbeat
        // is what reaps it when the app is otherwise idle and no dispatch would
        // ever notice.
        enqueue(conn, '{"ping":true}')
        // The same tick notices a session that expired with no request to
        // notice it.
        void closeIfSessionExpired(conn, config.store.persistence)
      }, config.ssePingMs ?? 25_000)

      try {
        await finished
      } finally {
        clearInterval(keepAlive)
        unregisterConnection(conn.id)
      }
    })
  })

  // A page says it is letting its live connection go because its tab is
  // hidden, so that the session is announced as asleep and not as gone. It
  // names a connection of the caller's own session and changes nothing else.
  app.post('/__away', (c) => {
    const routeKey = c.req.query('route')
    const client = c.req.query('client')
    const session = getSessionState(c)
    if (routeKey && client && session?.sid) markAway(session.sid, client, routeKey)
    return c.body(null, 204)
  })

  app.post('/__events', async (c) => {
    const { sessionId } = getOrCreateSessionId(c)
    const routeKey = c.req.header('X-Stator-Route')
    if (!routeKey) {
      return c.json({ error: 'missing X-Stator-Route header' }, 400)
    }
    const parsed = parseRouteKey(routeKey)
    if (parsed?.method !== 'GET') {
      return c.json({ error: `malformed route key "${routeKey}"` }, 400)
    }
    const matched = resolvePageRoute(
      getMatchers,
      parsed.path,
      c.req.header('X-Stator-Pattern'),
      statusMatchers,
    )
    if (matched === 'stale') {
      return c.json({ patches: [], directives: [STALE_ROUTE_RELOAD], committed: false })
    }
    if (!matched?.route.GET) {
      return c.json({ error: `unknown route "${routeKey}"` }, 404)
    }
    const route = matched.route.GET
    // A data route serves no HTML, so no page runtime ever posts under its
    // key — a request that does is malformed or hand-crafted.
    if (isStatorQueryRoute(route)) {
      return c.json({ error: `route key "${routeKey}" targets a data route` }, 404)
    }
    // The page's own admission applies to its events: a caller the middleware
    // would redirect from the page is sent the same way, and one it would
    // refuse is refused.
    const turnedAway = await refusal(c, routeKey.slice(routeKey.indexOf(' ') + 1))
    if (turnedAway) {
      for (const cookie of turnedAway.headers.getSetCookie()) {
        c.header('Set-Cookie', cookie, { append: true })
      }
      const to = turnedAway.headers.get('location')
      if (turnedAway.status >= 300 && turnedAway.status < 400 && to) {
        return c.json({ patches: [], directives: [{ type: 'navigate', to }], committed: false })
      }
      return c.json(
        { error: 'not admitted to this route' },
        (turnedAway.status >= 400 ? turnedAway.status : 403) as ContentfulStatusCode,
      )
    }

    const request = {
      ...buildRouteRequest(c, matched.route.paramNames),
      params: matched.params,
      query: parsed.query,
      session: route.session
        ? await sessionRef(config.store, { id: sessionId, held: true })
        : undefined,
    }

    // An event is a type and a few fields. A body past the cap is refused
    // while it is read, before anything is parsed or stored.
    const maxBytes = config.eventMaxBytes ?? 64 * 1024
    const text = await readCapped(c.req.raw, maxBytes)
    if (text === undefined) {
      return c.json({ error: `event body exceeds ${maxBytes} bytes` }, 413)
    }
    const body = readEventBody(text)
    if ('problem' in body) {
      return c.json({ error: 'invalid event payload', detail: body.problem }, 400)
    }

    // The `@` event-name prefix is RESERVED for the framework, so an internal
    // event is unreachable from untrusted input by construction — a clean 400
    // at the boundary rather than a silent no-op.
    if (body.event.type.startsWith('@')) {
      return c.json({ error: `event type "${body.event.type}" is reserved` }, 400)
    }

    const originDef = config.store.getDef(body.machine)
    if (!originDef) {
      return c.json({ error: `unknown machine "${body.machine}"` }, 404)
    }
    // An island named an instance by its key. The key is read through the
    // machine's schema here, and from then on the event is one for that
    // instance's id, as a page's own are. A key that does not fit gets the
    // answer an instance the page may not reach gets.
    if (body.key !== undefined) {
      const checked = originDef.key ? checkKey(originDef.key, body.key) : { refused: 'no key' }
      if ('refused' in checked) return c.json({ error: NOT_REACHABLE }, 403)
      body.machine = instanceId(originDef.name, checked.key)
    }

    // A session machine is the sender's own. A shared machine is reached by
    // those its `access` rule lets in, and by nobody when it has none.
    //
    // An event for one instance of a machine with a key names it by its id,
    // and is taken only for an instance the page's own render reached, which
    // is decided below once the page has been rendered. An id the page did
    // not render, a key it made up, and an instance its visitor may not reach
    // all get the one answer.
    if (originDef.key) {
      if (keyOf(body.machine) === undefined) return c.json({ error: NOT_REACHABLE }, 403)
    } else if (body.machine !== originDef.name) {
      return c.json({ error: `unknown machine "${body.machine}"` }, 404)
    } else if (!mayReach(c, originDef)) {
      return c.json({ error: NOT_REACHABLE }, 403)
    }

    // `serverOnly` events are server-generated — effect completions
    // (`CHARGE_APPROVED`), `after:` timers, cross-machine internals — that no
    // client legitimately sends. A client POST of one is forgery (e.g. faking a
    // settled charge), so reject at the wire boundary with 403. The chart still
    // handles the event when the engine/effects raise it internally: that path
    // is `runtime.processEvent`, never `/__events`, so it's untouched. Enforced
    // in dev and prod alike — the declaration is explicit, so there's no
    // false-positive risk and no dev/prod divergence. Origin legitimacy only,
    // not per-user authorization — guards still own that.
    if (originDef.serverOnly.includes(body.event.type)) {
      return c.json({ error: `event type "${body.event.type}" is server-only` }, 403)
    }

    // An event no part of the chart handles, in any state or at machine level,
    // can never commit: it is a typo or a stale client, so it is refused with a
    // 400 that names it. An event the chart handles in some OTHER state is
    // different: the same click can be valid now and stale a moment later, so
    // it still reaches the machine and reports `committed: false`.
    if (!handledEvents(originDef).has(body.event.type)) {
      return c.json(
        { error: `machine "${body.machine}" handles no event "${body.event.type}"` },
        400,
      )
    }

    // The page must offer the event: some template or island it can render
    // sends this type. What no UI sends (an effect's completion, a timer's
    // event) is refused here whether or not the machine lists it `serverOnly`.
    // A route with a send the build could not read is open, and so is one
    // with no list at all.
    const gate = config.eventGate ?? 'enforce'
    // The machines the page's code imports, when they could all be read.
    let imported: ReadonlySet<string> | undefined
    if (gate !== 'off' && config.offeredEvents) {
      const offered = await config.offeredEvents(
        matched.route.getFilePath ?? matched.route.filePath,
      )
      imported = offered?.machines
      if (offered && offered.open.length === 0 && !offered.types.has(body.event.type)) {
        const error = `route "${routeKey}" offers no event "${body.event.type}"`
        if (gate === 'enforce') return c.json({ error }, 403)
        httpLog.warn({ machine: body.machine }, `${error} (events.gate is "warn": accepted)`)
      }
    }

    // The payload, against the schema the machine declared for this event.
    // After every admission check, so field-level detail about an event goes
    // only to a page that offers it; before the lock, so nothing is loaded
    // and nothing is recorded for a payload the machine is never sent.
    const checked = await validateEvent(originDef, body.event)
    if (checked.refusal) {
      const refused: WireEnvelope = {
        patches: [],
        directives: [],
        committed: false,
        refusal: checked.refusal,
      }
      return c.json(refused, 422)
    }
    const event = checked.event

    return withRequestSessionLock(c, config.store, sessionId, async () => {
      // Idempotent replay: a duplicate POST (client retry after a lost
      // response) returns the original response body verbatim instead of
      // re-applying — keyed-list patches are positional, not idempotent.
      // Checked under the session lock so a retry racing its first attempt
      // queues behind it and always sees the recorded body.
      if (body.eventId) {
        const cached = replayFor(sessionId, body.eventId)
        if (cached !== undefined) {
          return c.body(cached.body, cached.status as ContentfulStatusCode, {
            'Content-Type': 'application/json',
          })
        }
      }
      const runtime = new SessionRuntime(sessionId, config.store, claimsNow(c))
      try {
        const named = machinesFor(route, request)
        // The machine must be one of the page's own: one the route names, or
        // one its code imports, as an island that dispatches does. This holds
        // for an open route too, so a send the build could not read opens the
        // route's own machines and no others.
        if (
          imported &&
          !imported.has(originDef.name) &&
          !named.some((machine) => machine.def === originDef)
        ) {
          const error = `route "${routeKey}" sends nothing to machine "${originDef.name}"`
          if (gate === 'enforce') return c.json({ error }, 403)
          httpLog.warn({ machine: body.machine }, `${error} (events.gate is "warn": accepted)`)
        }
        await runtime.loadGraph([...named.map((machine) => machine.def), originDef])

        // Baseline render for the diff runs UNDER the session lock — never
        // resolve defer slots here (that would kick their I/O under the lock).
        let rendered: RenderResult
        try {
          rendered = await renderRoute(route, routeKey, sessionId, runtime, request, {
            resolveDeferred: false,
            images: imagesInfo,
            mayReach: (def, key) => mayReach(c, def, key),
            named,
          })
        } catch (err) {
          if (!isPass(err) && !isNotReachable(err)) throw err
          // As on /__sse: the page is another route's, or shows what this
          // session may no longer reach.
          return c.json({ patches: [], directives: [STALE_ROUTE_RELOAD], committed: false })
        }
        // The page's fence now redirects this session, so the page that sent
        // this is not one the session is shown any more. The event is not
        // taken, and loading again follows the redirect.
        if (redirects(rendered)) {
          return c.json({ patches: [], directives: [STALE_ROUTE_RELOAD], committed: false })
        }
        const { renderState } = rendered
        if (originDef.key && !renderState.reached.has(body.machine)) {
          return c.json({ error: NOT_REACHABLE }, 403)
        }

        // The page's root-scope ids match this baseline's only when their
        // layout fingerprints do. On a mismatch the event still commits, and
        // the response reloads the page instead of patching it.
        let reload = layoutReload(c.req.header('X-Stator-Layout'), rendered, routeKey)

        // The page that sent this: where a transition's `navigate` is
        // answered, now or when an effect it starts completes.
        const clientId = c.req.header('X-Stator-Client')
        // The session behind the event, by its reference: what a guard on a
        // shared machine tells one visitor from another by.
        const session = await sessionRef(config.store, { id: sessionId, held: true })
        const {
          touched,
          refusal,
          navigate: asked,
        } = runtime.dispatchEvent(
          body.machine,
          event,
          { system: false, claims: claimsNow(c)(), ...(session ? { session } : {}) },
          { sessionId, clientId: clientId ?? '' },
        )
        // The flows the event set off run before the page is answered, so the
        // answer carries what they changed. The event's own transition says
        // where the page goes. When it names nowhere, a transition a flow led
        // to may.
        const led = await runtime.settleFlows(touched, { sessionId, clientId: clientId ?? '' })
        const navigate = asked ?? led

        // Reads-aware selectors: bindings of machines whose selectors READ a
        // touched machine must re-diff too. Persistence stays direct-only —
        // derived machines' own state didn't move.
        const { all: recomputeSet } = config.store.expandTouchedForRecompute(touched)
        const patches = []
        if (!reload) {
          try {
            for (const name of recomputeSet) {
              patches.push(...recompute(renderState, name, runtime))
            }
          } catch (err) {
            if (!isNotReachable(err)) throw err
            // The change opened a part of the page that reads a machine this
            // session may not reach. The event stands, and the page loads
            // again to show what the session may see.
            patches.length = 0
            reload = STALE_ROUTE_RELOAD
          }
        }

        // Persist committed machines plus any fresh machine that fired its
        // initial entry effect (an entry commits no transition, so it's not in
        // `touched`) — so it isn't re-created and re-fired next request.
        await runtime.persistTouched(new Set([...touched, ...runtime.entryFiredMachines()]))

        // Queues patches on every affected channel and returns; no socket is
        // awaited under the lock.
        const { originatorQueued, originator } = await fanOut(touched, {
          sessionId,
          originClientId: c.req.header('X-Stator-Client'),
        })

        // Fire-and-forget: the effects' I/O runs after this callback returns
        // (the lock is never held across it); completions re-enter via the
        // normal event path in server/effects.ts.
        scheduleSessionEffects(runtime, config.store, sessionId)

        // This page's patches normally ride the response. When its live
        // channel already had a backlog, fan-out queued them behind it instead
        // (two channels to one page must not reorder a positional list op), so
        // the response carries none.
        const committed = touched.size > 0
        const envelope: WireEnvelope = {
          patches: originatorQueued ? [] : patches,
          directives: reload
            ? [reload]
            : navigate !== undefined
              ? [{ type: 'navigate', to: navigate }]
              : [],
          committed,
          // Where this page's patches fall among the ones its event stream
          // delivers, when the response is what delivers them.
          ...originator,
        }
        // A guard that refused with a reason answers 422 with the same
        // envelope and the reason beside `committed: false`. A bare refusal
        // stays a 200, byte for byte as before: a 422 always has a
        // `refusal`, a 200 never does.
        const status = !committed && refusal ? 422 : 200
        if (status === 422) envelope.refusal = refusal
        if (body.eventId) record(sessionId, body.eventId, JSON.stringify(envelope), status)
        return c.json(envelope, status)
      } finally {
        runtime.dispose()
      }
    })
  })

  // User-route dispatch: catch-alls resolved by our matcher, registered LAST so
  // the fixed framework endpoints (/__events, /__sse, /static/*) — all registered
  // above — take their requests first. A request that matches no user route falls
  // through to Hono's default (so framework paths handled above are untouched).
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    app.on(method, '*', async (c, next) => {
      const matched = matchPath(matchers, c.req.path)
      const apiRoute = matched?.route[method]
      if (!matched || !apiRoute) return next()
      return runApiRoute(c, matched.route, apiRoute, config.store, matched.params)
    })
  }

  // A GET is answered by the first route that matches its path and takes it.
  //
  // A route that calls `pass()` does not take it, and the next that matches
  // is tried: a catch-all, for one. `passCandidates` says which routes those
  // can be.
  //
  // A page that answers 404 has taken the request, and nothing else is tried.
  // What the visitor is shown is the app's not-found page, `404.stator`, when
  // there is one, so an app writes that page once. With none, the route's own
  // markup goes out under the 404. A data route's 404 is its own response
  // either way: a request for JSON is not answered with a page.
  //
  // When every route passed, the request is not found: `404.stator` again, or
  // a bare 404 with none.
  //
  // Any other status from 400 to 599 works the same way for a page that
  // answers with it: `403.stator`, `410.stator`, `503.stator`. The nearest one
  // above the path is shown under that status, and with none the route's own
  // response goes out. A page that reads a machine its visitor may not reach
  // answers 403, and a page that throws is shown `500.stator`, which reads
  // what was thrown from `request.error`.
  app.get('*', async (c, next) => {
    // An admission probe got past the middleware: that is its whole answer.
    if (admissionProbes.has(c.req.raw)) {
      admittedProbes.add(c.req.raw)
      return c.body(null, 204)
    }
    const candidates = passCandidates(
      matchAllPaths(matchers, c.req.path).filter(
        (
          m,
        ): m is PathMatch & {
          route: DiscoveredRoute & { GET: NonNullable<DiscoveredRoute['GET']> }
        } => !!m.route.GET,
      ),
    )
    if (candidates.length === 0) return next()

    const fallback = candidates.find((m) => m.route.isNotFoundFallback)
    const page = (matched: PathMatch, error?: unknown) =>
      renderGetCandidate(
        c,
        matched.route,
        matched.route.GET as RouteDefinition,
        matched.params,
        config.store,
        config.headExtras,
        config.buildId,
        config.caching,
        imagesInfo,
        matched === candidates[0] ? undefined : matched.route.urlPath,
        error,
      )
    // A page threw. The app's `500.stator` is shown, and is handed the error
    // as `request.error`. With none, or when that page throws too, the error
    // goes on as it would have.
    const failed = async (err: unknown): Promise<Response> => {
      const shown = matchAllPaths(statusMatchers, c.req.path).find(
        (m) => m.route.statusPage === 500,
      )
      if (!shown?.route.GET || isStatorQueryRoute(shown.route.GET)) throw err
      httpLog.error(
        { path: c.req.path, err: err instanceof Error ? (err.stack ?? err.message) : String(err) },
        'a page threw',
      )
      try {
        return (await page(shown, err)).commit()
      } catch (second) {
        httpLog.error({ path: c.req.path, err: String(second) }, 'the 500 page threw as well')
        throw err
      }
    }
    // The app's page for a status a route answered with, or the route's own
    // response when there is none or that page passes.
    const forStatus = async (candidate: GetCandidate): Promise<Response> => {
      if (candidate.status === 404) return notFound(candidate.commit)
      const shown =
        candidate.status >= 400
          ? matchAllPaths(statusMatchers, c.req.path).find(
              (m) => m.route.statusPage === candidate.status,
            )
          : undefined
      if (!shown) return candidate.commit()
      try {
        const get = shown.route.GET
        if (get && isStatorQueryRoute(get)) {
          return await runQueryRoute(
            c,
            shown.route,
            get,
            config.store,
            shown.params,
            config.caching,
          )
        }
        return (await page(shown)).commit()
      } catch (err) {
        if (!isPass(err)) throw err
        return candidate.commit()
      }
    }
    const notFound = async (own?: () => Response): Promise<Response> => {
      if (fallback) {
        try {
          const get = fallback.route.GET
          if (isStatorQueryRoute(get)) {
            return await runQueryRoute(
              c,
              fallback.route,
              get,
              config.store,
              fallback.params,
              config.caching,
            )
          }
          return (await page(fallback)).commit()
        } catch (err) {
          if (!isPass(err)) throw err
        }
      }
      return own ? own() : next().then(() => c.res)
    }

    for (const matched of candidates) {
      if (matched === fallback) continue
      const getRoute = matched.route.GET
      try {
        // Brand decides the GET plane: data routes never touch the HTML path
        // (no client-runtime injection, no live meta — a raw Response out).
        if (isStatorQueryRoute(getRoute)) {
          return await runQueryRoute(
            c,
            matched.route,
            getRoute,
            config.store,
            matched.params,
            config.caching,
          )
        }
        const candidate = await page(matched)
        return await forStatus(candidate)
      } catch (err) {
        if (isPass(err)) continue
        if (isStatorQueryRoute(getRoute)) throw err
        return failed(err)
      }
    }
    return notFound()
  })

  return app
}

/**
 * The reload a page is owed when the layout fingerprint it sent is not the
 * one of the render the server would patch it from; undefined when they match
 * or the page sent none.
 */
function layoutReload(
  pageLayout: string | undefined,
  rendered: RenderResult,
  routeKey: string,
): Directive | undefined {
  if (!pageLayout) return undefined
  const layout = layoutFingerprint(rendered.renderState) ?? ''
  if (pageLayout === layout) return undefined
  httpLog.debug(
    { route: routeKey, page: pageLayout, layout },
    'layout mismatch: reloading the page',
  )
  return { type: 'reload', reason: 'layout', layout }
}

/**
 * A request body as text, or undefined once it passes `maxBytes`. The declared
 * length is checked first, then the bytes as they arrive, so an oversized or
 * mislabelled body is dropped without being buffered whole.
 */
async function readCapped(request: Request, maxBytes: number): Promise<string | undefined> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return undefined
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return undefined
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** Does an `If-None-Match` header name this strong ETag? Weak comparison,
 *  as revalidation asks for: a `W/` the client or a proxy added still matches. */
function etagMatches(ifNoneMatch: string, etag: string): boolean {
  return ifNoneMatch.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)
}

/** A framework script the server bundles at start, with its validator. */
interface BundledScript {
  body: string
  etag: string
}

const bundledScripts = new Map<string, Promise<BundledScript>>()

/** Bundle `client/<name>.ts` as a classic script, once per process and form. */
function bundleScript(name: 'runtime' | 'inspector', minify: boolean): Promise<BundledScript> {
  const key = `${name}:${minify}`
  let pending = bundledScripts.get(key)
  if (!pending) {
    pending = (async () => {
      const here = dirname(fileURLToPath(import.meta.url))
      const result = await build({
        entryPoints: [resolve(here, `../client/${name}.ts`)],
        bundle: true,
        format: 'iife',
        target: 'es2020',
        write: false,
        minify,
        // The inspector imports its CSS as a text string (bundled inline, no
        // separate stylesheet request).
        loader: { '.css': 'text' },
        logLevel: 'silent',
      })
      const body = result.outputFiles[0]!.text
      return { body, etag: `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"` }
    })()
    bundledScripts.set(key, pending)
  }
  return pending
}

/**
 * Serve a framework script. Its URL is stable across deploys, so the browser
 * revalidates on every page load (`no-cache`) and a deploy is picked up at
 * once. The ETag is the body's hash, which makes that revalidation a bodyless
 * 304 until the script really changes.
 */
function serveScript(c: Context, script: BundledScript): Response {
  c.header('Cache-Control', 'no-cache')
  c.header('ETag', script.etag)
  const inm = c.req.header('if-none-match')
  if (inm && etagMatches(inm, script.etag)) return c.body(null, 304)
  c.header('Content-Type', 'application/javascript; charset=utf-8')
  return c.body(script.body)
}

/**
 * Insert framework HTML at the document's `<head>` and end-of-`<body>`
 * boundaries — each a no-op when its boundary is absent (e.g. a route that
 * renders a bare fragment, which can't host the runtime anyway). One
 * consolidated injector rather than stacked `.replace()` calls.
 */
function injectIntoDocument(html: string, parts: { head?: string; bodyEnd?: string }): string {
  let out = html
  if (parts.head && out.includes('</head>')) {
    out = out.replace('</head>', () => `${parts.head}</head>`)
  }
  if (parts.bodyEnd && out.includes('</body>')) {
    out = out.replace('</body>', () => `${parts.bodyEnd}</body>`)
  }
  return out
}

/** A rendered GET candidate, not yet committed to the shared Hono `Context`.
 *  Cascading (see `matchAllPaths`/the GET dispatch loop) speculatively tries
 *  several routes for one path — `applyRenderedEffects` writes headers,
 *  cookies, and status directly onto `c`, cumulatively, so calling it for a
 *  candidate that turns out to 404 would leak into whatever candidate wins
 *  next (worse: `applyRenderedEffects` only calls `c.status(...)` when the
 *  status isn't 200, so a losing 404 candidate followed by a winning 200 one
 *  would ship 200 content under a stale 404 status — confirmed the hard way
 *  designing this). Splitting render (safe to call speculatively, side-effect
 *  free on `c`) from commit (writes to `c`, only ever called once, for
 *  whichever candidate the dispatch loop actually decided to serve) is what
 *  makes cascading safe. */
interface GetCandidate {
  status: number
  commit: () => Response
}

async function renderGetCandidate(
  c: Context,
  discovered: DiscoveredRoute,
  route: RouteDefinition,
  params: Record<string, string>,
  store: MachineStore,
  headExtras?: (filePath: string) => string | Promise<string>,
  buildId?: string,
  caching?: DerivedCachingConfig,
  images?: ImagesRenderInfo,
  /** Set when this route is not the path's first match: the page names it. */
  pattern?: string,
  /** Set for the page shown because another threw: what it threw. */
  error?: unknown,
): Promise<GetCandidate> {
  // Lazy layer 1: only a session-machine read forces establishment. An
  // app-only (or read-free) page renders against the resumed sid when a
  // cookie arrived, or an inert placeholder — loadGraph loads session
  // machines only, so the placeholder never reaches the store.
  const request: PageRequest & { session: SessionRef | undefined } = {
    ...buildRouteRequest(c, discovered.paramNames),
    params,
    ...(error === undefined ? {} : { error }),
    session: undefined,
  }
  // The route's machines for this request, named before anything is loaded.
  const named = machinesFor(route, request)
  const machines = named.map((machine) => machine.def)
  const needsSession = machines.some((def) => def.lifecycle === 'session')
  const sessionId =
    needsSession || route.session
      ? getOrCreateSessionId(c).sessionId
      : (peekSessionId(c) ?? ANONYMOUS_SID)
  // A page that reads who is looking is told before it renders.
  if (route.session) request.session = await sessionRef(store, { id: sessionId, held: true })
  const literalPath = c.req.path
  const routeKey = `GET ${literalPath}`

  const runtime = new SessionRuntime(sessionId, store, claimsNow(c))
  try {
    // A machine this GET is the first to load is saved here, before the
    // render, whether or not this candidate ends up winning: that it was
    // loaded for the first time is a fact about the machine (shared,
    // cross-cutting state), not about which route's response is served.
    await hydrateForRead(runtime, store, machines)
    let result: RenderResult
    try {
      result = await renderRoute(route, routeKey, sessionId, runtime, request, {
        images,
        status: discovered.statusPage ?? (discovered.isNotFoundFallback ? 404 : undefined),
        mayReach: (def, key) => mayReach(c, def, key),
        named,
      })
    } catch (err) {
      if (!isNotReachable(err)) throw err
      // The page read a machine this session may not reach.
      httpLog.warn({ path: c.req.path }, err.message)
      return { status: 403, commit: () => c.text('Forbidden', 403) }
    }
    let html = result.html

    const headHtml: string[] = []
    if (headExtras) {
      const extra = await headExtras(discovered.filePath)
      if (extra) headHtml.push(extra)
    }
    // The fingerprint of this HTML's root-scope bindings, echoed by the client
    // on /__sse and /__events. Eight hex characters, or absent.
    const layout = layoutFingerprint(result.renderState)
    if (layout) headHtml.push(`<meta name="stator-layout" content="${layout}">`)
    if (pattern) {
      headHtml.push(`<meta name="stator-pattern" content="${escapeAttribute(pattern)}">`)
    }
    if (route.live) {
      headHtml.push('<meta name="stator-live" content="true">')
      // The build this page was rendered against — the client echoes it on
      // /__sse connect so the server can reload a page from a stale build.
      // `buildId` is a framework-generated UUID (no HTML-special chars).
      if (buildId) {
        headHtml.push(`<meta name="stator-build" content="${buildId}">`)
      }
    }

    // Auto-inject the client runtime (delegated events + patch application).
    // Apps never hand-include it — a forgotten <script> is a silently dead
    // page (events fire nothing, no patches apply). Idempotent: skipped if the
    // document already references it, so a layout that still carries the tag
    // (or two passes sharing a doc) never loads it twice.
    const bodyHtml: string[] = []
    if (!html.includes('/static/client.js')) {
      bodyHtml.push('<script src="/static/client.js"></script>')
    }

    // A page with no markup answers with its status and headers alone.
    if (html !== '') {
      html = injectIntoDocument(html, {
        head: headHtml.join(''),
        bodyEnd: bodyHtml.join(''),
      })
    }

    // Layer 3 — derived Cache-Control (`deriveCacheControl` holds the rule,
    // shared with data routes). Computed here but only ever WRITTEN from
    // `commit`, below — this render may be a losing, discarded candidate
    // under cascading, and only the winner's headers may reach `c` (the same
    // reason `applyRenderedEffects` is deferred to `commit` rather than
    // called here).
    const derivedCacheControl = deriveCacheControl(c, {
      caching,
      needsSession,
      status: result.response.status,
      headers: result.response.headers,
      setsCookies: result.response.cookies.length > 0,
    })

    return {
      status: result.response.status,
      commit: () => {
        applyRenderedEffects(c, result.response)
        if (derivedCacheControl) {
          markDerivedCaching(c)
          c.header('Cache-Control', derivedCacheControl)
        }
        return c.html(html)
      },
    }
  } finally {
    runtime.dispose()
  }
}

export function contentTypeFor(path: string): string {
  const ext = extname(path).toLowerCase()
  if (ext === '.css') return 'text/css; charset=utf-8'
  if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8'
  if (ext === '.json') return 'application/json; charset=utf-8'
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.avif') return 'image/avif'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.ico') return 'image/x-icon'
  if (ext === '.wasm') return 'application/wasm'
  if (ext === '.woff2') return 'font/woff2'
  if (ext === '.woff') return 'font/woff'
  if (ext === '.ttf') return 'font/ttf'
  if (ext === '.otf') return 'font/otf'
  return 'application/octet-stream'
}
