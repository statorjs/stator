import { createHash } from 'node:crypto'
import type { Context } from 'hono'
import { isNotReachable, mayReach, NOT_REACHABLE } from './access.ts'
import { isResponseLike } from './api-route.ts'
import { hydrateForRead } from './hydrate-read.ts'
import { scopedLogger } from './logger.ts'
import type { MachineStore } from './machine-store.ts'
import { isPass, pass } from './pass.ts'
import { prepareMachines } from './render.ts'
import {
  type DerivedCachingConfig,
  deriveCacheControl,
  markDerivedCaching,
  withContextHeaders,
} from './response-context.ts'
import type { DiscoveredRoute } from './route-discovery.ts'
import { buildRouteRequest } from './route-request.ts'
import {
  machinesFor,
  type QueryRouteDefinition,
  type QueryRouteHelpers,
  type QueryRouteResult,
  type RouteContext,
} from './routing.ts'
import { claimsNow, getOrCreateSessionId, peekSessionId } from './session.ts'
import { SessionRuntime } from './session-runtime.ts'

const queryLog = scopedLogger('query')

/** Default Content-Type by URL extension for data GET responses. The URL —
 *  not the file on disk — carries the extension (`rss.xml.ts` serves
 *  `/rss.xml`), so inference reads the request path. */
const DATA_CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.atom': 'application/atom+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ics': 'text/calendar; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

/** Second-level file extensions (`feed.xml.ts`) that mark a route file as
 *  unambiguously a data route — discovery hard-errors on malformed exports
 *  in one instead of skipping it as a utility. `.stator.ts` keeps its own,
 *  different second-level meaning and is not in this set. */
export const dataFileExtensions: ReadonlySet<string> = new Set(
  Object.keys(DATA_CONTENT_TYPES).map((e) => e.slice(1)),
)

/**
 * Run a data GET route: hydrate the reads graph, run the read-only handler,
 * synthesize the response.
 *
 * Lock discipline: hydration happens under the session lock so the snapshot
 * is coherent ACROSS machines (no half-committed view of a concurrent POST),
 * and the lock is released before the handler runs — the handler cannot
 * dispatch, so there is nothing to interleave with, and handler I/O never
 * holds the lock.
 */
export async function runQueryRoute(
  c: Context,
  discovered: DiscoveredRoute,
  route: QueryRouteDefinition,
  store: MachineStore,
  /** Path params from the framework's own matcher (the GET catch-all
   *  bypasses Hono's per-route param extraction). */
  params?: Record<string, string>,
  /** Layer-3 derived Cache-Control values (absent → never emitted). */
  caching?: DerivedCachingConfig,
): Promise<Response> {
  // Lazy layer 1: only session-machine reads establish; an app-only data
  // route (a feed, a sitemap) renders sessionless and stays CDN-cacheable.
  const request = params
    ? { ...buildRouteRequest(c, discovered.paramNames), params }
    : buildRouteRequest(c, discovered.paramNames)
  // The route's machines for this request, named before anything is loaded.
  const named = machinesFor(route, request)
  const defs = named.map((machine) => machine.def)
  const needsSession = defs.some((def) => def.lifecycle === 'session')

  // The revision ledger: when the route declares a cheap fingerprint, the
  // ETag derives from it and a match answers 304 BEFORE the handler — the
  // designed upgrade the body-hash ETag always pointed at. The fingerprint
  // runs outside any session machinery, so the derived-caching proof holds.
  let revisionEtag: string | undefined
  if (route.revision) {
    const rev = await route.revision()
    revisionEtag = `"r-${createHash('sha1').update(String(rev)).digest('base64url').slice(0, 16)}"`
    if ((c.req.header('if-none-match') ?? '').includes(revisionEtag)) {
      const notModified = new Response(null, { status: 304, headers: { ETag: revisionEtag } })
      applyDerivedCaching(c, notModified, { caching, needsSession })
      return withContextHeaders(c, notModified)
    }
  }
  const sessionId = needsSession
    ? getOrCreateSessionId(c).sessionId
    : (peekSessionId(c) ?? '@anonymous')

  const runtime = new SessionRuntime(sessionId, store, claimsNow(c))
  try {
    // A fresh machine whose hydrate fired a load entry effect or armed a timer
    // is saved here, so the next request restores it. The common query is a
    // pure read and writes nothing.
    await hydrateForRead(runtime, store, defs)

    // Same shape as a page's render context: proxies keyed by machine name.
    // Session machines come from the hydrated runtime, shared machines resolve
    // through the long-lived app-instance fallback.
    // A data route reads a shared machine for the person asking, as a page
    // does: one their session may not reach is handed over closed, and a
    // key that names no instance is a route that is not found.
    const prepared = await prepareMachines(named, runtime, {
      mayReach: (def, key) => mayReach(c, def, key),
    })
    if (prepared.notFound) return c.json({ error: 'not found' }, 404)
    const machines: RouteContext = {}
    for (const { def, proxy } of prepared.entries) machines[def.name] ??= proxy

    let result: QueryRouteResult
    try {
      // The map is built dynamically by machine name; the typed ReadsMap
      // guarantee is for the user's handler, recovered at their call site.
      result = await route.handler(request, {
        machines: machines as QueryRouteHelpers['machines'],
        pass,
      })
    } catch (err) {
      // Not a failure: the dispatch tries the next route.
      if (isPass(err)) throw err
      if (isNotReachable(err)) {
        queryLog.warn({ path: c.req.path }, err.message)
        return c.json({ error: NOT_REACHABLE }, 403)
      }
      queryLog.error({ err: String(err), path: c.req.path }, 'data route handler threw')
      return c.text('Internal Server Error', 500)
    }

    const res = synthesizeDataResponse(c, result)
    // A revision route's responses carry the revision ETag (overriding the
    // body hash) so the cheap 304 path and full responses validate against
    // one token.
    if (revisionEtag) {
      try {
        res.headers.set('etag', revisionEtag)
      } catch {
        // Immutable headers (proxied Response) — the handler's call.
      }
    }
    applyDerivedCaching(c, res, { caching, needsSession })
    return withContextHeaders(c, res)
  } finally {
    runtime.dispose()
  }
}

/** Layer 3 — derived Cache-Control, the rule pages use
 *  (`deriveCacheControl`). Applied to 200 and 304 alike (a 304's headers
 *  update the cached entry's lifetime). */
function applyDerivedCaching(
  c: Context,
  res: Response,
  opts: { caching?: DerivedCachingConfig; needsSession: boolean },
): void {
  const value = deriveCacheControl(c, {
    caching: opts.caching,
    needsSession: opts.needsSession,
    status: res.status,
    headers: res.headers,
  })
  if (!value) return
  try {
    res.headers.set('cache-control', value)
    markDerivedCaching(c)
  } catch {
    // Immutable headers (proxied Response) — the handler's call.
  }
}

/** The URL's extension (`/rss.xml` → `.xml`). A leading dot alone
 *  (`/.well-known`) is not an extension. */
function urlExtension(path: string): string | undefined {
  const last = path.slice(path.lastIndexOf('/') + 1)
  const dot = last.lastIndexOf('.')
  return dot > 0 ? last.slice(dot).toLowerCase() : undefined
}

/**
 * Response synthesis for data GET results:
 *   - Response-like → passthrough, Content-Type filled from the URL extension
 *     only when the handler set none.
 *   - string → body as-is, Content-Type from the URL extension
 *     (`text/plain` fallback).
 *   - anything else → JSON, always — a plain value is data, whatever the URL
 *     looks like.
 *
 * Synthesized responses carry a strong body-hash ETag and answer
 * `If-None-Match` with 304, so polling consumers stop paying for unchanged
 * bodies. (The designed upgrade — 304 from the machine-revision ledger
 * WITHOUT invoking the handler — rides the same header contract.)
 */
function synthesizeDataResponse(c: Context, result: QueryRouteResult): Response {
  const ext = urlExtension(c.req.path)
  const inferred = ext ? DATA_CONTENT_TYPES[ext] : undefined

  if (isResponseLike(result)) {
    if (inferred && !result.headers.get('content-type')) {
      try {
        result.headers.set('content-type', inferred)
      } catch {
        // Immutable headers (e.g. a proxied response) — the handler's call.
      }
    }
    return result
  }

  const isString = typeof result === 'string'
  const body = isString ? result : (JSON.stringify(result) ?? 'null')
  const contentType = isString
    ? (inferred ?? 'text/plain; charset=utf-8')
    : 'application/json; charset=utf-8'

  const etag = `"${createHash('sha1').update(body).digest('base64url')}"`
  if ((c.req.header('if-none-match') ?? '').includes(etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag } })
  }
  return new Response(body, { headers: { 'Content-Type': contentType, ETag: etag } })
}
