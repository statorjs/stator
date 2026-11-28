import type { Context } from 'hono'
import type { StatusCode } from 'hono/utils/http-status'
import { sessionUse } from './session.ts'

/**
 * A `Response` a handler built itself (`new Response(…)`: a download, a
 * proxied body, a redirect) carries none of what the request's context
 * gathered on the way in: headers a middleware set before the route ran
 * (`securityHeaders()`, `cors()`), the session cookie, a rotated id, the
 * cookie jar. Hono applies those only to responses built through the context.
 * This rebuilds the response through it. The handler's own headers win, and
 * `Set-Cookie` from both sides is kept.
 */
export function withContextHeaders(c: Context, res: Response): Response {
  const headers: Record<string, string | string[]> = {}
  res.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value
  })
  const cookies = res.headers.getSetCookie()
  if (cookies.length > 0) headers['set-cookie'] = cookies
  return c.newResponse(res.body, res.status as StatusCode, headers)
}

/** The lifetimes a derived `Cache-Control` carries (`caching` in the config). */
export interface DerivedCachingConfig {
  sMaxAge: number
  staleWhileRevalidate: number
}

export interface DeriveCacheControlInput {
  /** Absent: derivation is off (`caching: false`, or a dev server). */
  caching?: DerivedCachingConfig
  /** The route declares a session-machine read. */
  needsSession: boolean
  /** The status the response goes out with. */
  status: number
  /** Headers the route or handler set on its own response. */
  headers: Headers
  /** The route set cookies of its own (page `response.cookies`). */
  setsCookies?: boolean
}

/**
 * The derived `Cache-Control` for a page or data-route GET, or undefined when
 * the framework cannot prove the response is the same for every visitor. One
 * rule for both paths:
 *
 * - no session-machine read declared, and no session use, claims read or
 *   request-input read while handling;
 * - a 2xx, or a 304 (its headers refresh the stored entry's lifetime); a
 *   redirect or an error is never marked;
 * - the request carries no `Authorization` header (RFC 9111 §3.5: `public`
 *   would let a shared cache store an authorized answer);
 * - nobody set `Cache-Control` already, neither the route on its own response
 *   nor middleware on the context. A hand-set header always wins.
 *
 * The caller writes the value and calls `markDerivedCaching`.
 */
export function deriveCacheControl(c: Context, input: DeriveCacheControlInput): string | undefined {
  const { caching } = input
  if (!caching || input.needsSession) return undefined
  const use = sessionUse(c)
  if (use.used || use.claimsRead || use.varied) return undefined
  if (!((input.status >= 200 && input.status < 300) || input.status === 304)) return undefined
  if (input.setsCookies) return undefined
  if (c.req.header('authorization') !== undefined) return undefined
  if (input.headers.has('cache-control') || contextHasCacheControl(c)) return undefined
  return `public, max-age=0, s-maxage=${caching.sMaxAge}, stale-while-revalidate=${caching.staleWhileRevalidate}`
}

/**
 * Whether middleware put a `Cache-Control` on the context before the route
 * ran. Hono keeps those headers private until a response is built through
 * the context, so build a throwaway one. Touching `c.res` instead would
 * create the context's response early, and Hono then copies its headers over
 * the route's response when the handler returns.
 */
function contextHasCacheControl(c: Context): boolean {
  return c.newResponse(null, 200).headers.has('cache-control')
}

// Requests whose `Cache-Control` the framework derived, as opposed to one the
// app set by hand.
const derived = new WeakSet<Request>()

/** Record that this response's `Cache-Control: public` is the framework's. */
export function markDerivedCaching(c: Context): void {
  derived.add(c.req.raw)
}

/**
 * The derived header claims the response is the same for everyone. A
 * `Set-Cookie` on it, from middleware or a handler, says otherwise, and a
 * shared cache that stores it would hand one visitor's cookie to the next.
 * Run once the whole stack has had its say.
 */
export function withdrawCachingForCookies(c: Context): void {
  if (!derived.has(c.req.raw) || c.res.headers.getSetCookie().length === 0) return
  try {
    c.res.headers.delete('cache-control')
  } catch {
    // Immutable headers. Assigning `c.res` over an existing response copies
    // the old headers back, so clear it first.
    const headers = new Headers(c.res.headers)
    headers.delete('cache-control')
    const rebuilt = new Response(c.res.body, { status: c.res.status, headers })
    c.res = undefined
    c.res = rebuilt
  }
}
