---
title: Middleware & security
description: "Cross-cutting HTTP middleware via middleware.ts, the built-in cross-site guard, trustedOrigins, cors(), and securityHeaders()."
sidebar:
  order: 13.5
---

Stator handles cross-cutting HTTP concerns, such as auth guards, CORS and security headers, with a single `middleware.ts` at your app root. Config holds data (which origins you trust). Behavior (a guard, a header) lives in code, in the middleware file.

## `middleware.ts`

Export a middleware definition as the default. Handlers are plain [Hono](https://hono.dev) middleware and run in array order, ahead of every route, so a guard added here can't be missed by a route added later.

```ts
// middleware.ts
import { defineMiddleware, cors, securityHeaders } from '@statorjs/stator/server'

export default defineMiddleware([
  securityHeaders(),
  cors(),
  // your own auth guard, rate limiter, etc.
  async (c, next) => {
    if (isProtected(c.req.path) && !(await isAuthed(c))) return c.redirect('/login')
    await next()
  },
])
```

The **framework security defaults run first**, then your handlers, then the route. With no `middleware.ts` at all, the defaults still apply.

### A page's guard covers its events and live updates

A page keeps talking to the server after it loads: events post to `/__events` and live updates stream from `/__sse`, each naming the page it belongs to. A guard written against `c.req.path` would only ever see those two paths. So before either endpoint touches a page, Stator asks your middleware the question a navigation would: a `GET` for the page's own URL, with the caller's cookies and headers. A caller your guard turns away from `/members` is turned away from its events and its live stream too.

- If the guard **redirects**, the event response tells the page to navigate there, so an expired session lands on the login page as it would on a reload. A cookie the guard set on the way out is kept.
- If the guard **refuses**, the event and the stream are refused with the same status.

Two things follow. Your handlers run a second time for these requests, once for the endpoint's own path and once for the page's, so keep a guard cheap or cache what it looks up. The question is also asked as a `GET`: a guard that admits by method sees `GET`, never the event's `POST`. An app with no handlers of its own skips the extra pass.

## Middleware runs at the HTTP layer

Middleware runs before the per-request machine pipeline, so it sees the request (cookies, headers, method, path) and resolved config via `stator(c)`, but **not your machines' state**. It can't ask `AuthMachine.isAuthenticated`, because the machine hasn't been touched yet. Fine-grained authorization that reads a machine stays in your routes as a guard.

What middleware can read is **session claims**: a small, app-owned projection of identity you set at login (see below). That projection is enough for **coarse admission**: redirect an anonymous visitor away from a members' area at the door, before any route runs. The `with-auth` example shows the layering: coarse admission in middleware from claims, and fine-grained authorization in the machine chart and route guards.

## Session identity: claims, lifecycle, cookies

Stator ships the primitives an auth flow needs, not an auth system. What a claim contains, how you verify a password and which provider you federate to are yours, or a third-party toolkit's. The framework gives you three things, on `stator(c)` in middleware and on the handler `ctx` in a route.

**Claims** are opaque per-session identity, persisted for you. They are kept on the server and are never in the cookie, so a visitor cannot edit them. Set the minimum a coarse check needs, never the whole user record. **Set them only from what the server checked itself**, such as a password it verified, and never from a field the request carried:

```ts title="routes/auth/login.ts"
// after verifying credentials against your own store
handler: async (request, { setClaims, rotateSession }) => {
  const user = await verify(request)        // your logic; a guard drop on failure
  if (!user) return { directives: [{ type: 'navigate', to: '/login?error=bad' }] }
  setClaims({ userId: user.id, role: user.role })
  rotateSession()                            // fixation defense — see below
  return { directives: [{ type: 'navigate', to: '/' }] }
}
```

```ts title="middleware.ts"
// coarse admission off the projection
async (c, next) => {
  const s = stator(c)
  if (c.req.path.startsWith('/members') && !s.claims()) return c.redirect('/login')
  await next()
}
```

Reading claims withdraws [derived caching](/reference/config/#notes) from that response, whatever the read returns, so keep the read inside the path check: middleware that calls `claims()` on every request leaves no page cacheable.

A gate that reads something else, such as a raw cookie or a request header, is invisible to that proof. Have it set the header itself: `c.header('Cache-Control', 'private, no-store')` before `await next()`. A `Cache-Control` already on the response is never replaced by the derived one. A request carrying an `Authorization` header never gets a derived header, so `basicAuth()` and `bearerAuth()` gates are covered without it.

Claims are a **projection**, not a second source of truth. Your machine still owns identity, and claims carry only what the machine-unaware edge needs to gate. Keep them minimal and they can't meaningfully drift.

A session machine's guard reads the same claims, with [`claims()` from its helpers](/reference/machine/#reading-the-sessions-claims-in-a-guard), so a transition can ask who is signed in without the role being copied into a machine.

**Lifecycle.** `rotateSession()` moves the session to a fresh id. This is the fixation defense: call it on any privilege change, so an id captured while anonymous is worthless after login. A session that arrives with a cookie and gains claims is moved to a fresh id by the framework itself, whether or not `rotateSession()` is called, so a sign-in that forgets it is still safe. Claims that change later leave the id alone. Whenever a request changes a session's claims, in a route or in middleware, the session's live connections close and reconnect, and the `Sessions` source announces `claimsChanged` for a [flow](/guides/flows/#sessions-as-a-source) to hear. `clearClaims()` drops the claims and keeps the session. `clearSession()` deletes the session outright (logout on a shared computer). In a **handler** both are deferred: they are applied after the handler returns, so state persists before the id changes, and claims set in the same request follow to the new id. In **middleware** both are immediate (`await`), because there is no "after the handler" upstream:

```ts title="middleware.ts"
// kill a revoked session at the door
if (s.claims() && (await isRevoked(s.claims()))) {
  await s.clearSession()
  return c.redirect('/login')
}
```

A request already in flight on the same session finishes and saves first. The move then takes what it saved along, and the delete removes it, so the old id is never written back.

Ending a session other than the one making the request, for a "sign out everywhere" button or an account that was disabled, is not something a middleware or a route does, and neither is handed a session's id. A [flow](/guides/flows/) does it, on a fact a machine announced: see [Ending another session](/reference/server/#ending-another-session). **Who may end a session is decided by the guard on the transition that announces the fact, and by nothing else.** The id it names comes from that machine's own context or from the claims, and never from a field of the event.

A revocation check has to run on every request, so this one can't sit inside a path check: it reads claims everywhere, and no page keeps its derived caching. That is the price of the check. A site that needs both revocation and edge-cached public pages scopes the check to the paths a session matters on.

**Cookies.** `stator(c).cookies` / `ctx.cookies` (`get`/`set`/`delete`) are for app-owned cookies, distinct from the framework's session cookie. The canonical use is a login `returnTo`: middleware stashes where the visitor was headed, and the login route reads it back and redirects there.

```ts
// middleware.ts
s.cookies.set('returnTo', c.req.path, { httpOnly: true, path: '/', maxAge: 300 })
return c.redirect('/login')

// routes/auth/login.ts — consume it, guard against open redirects
const returnTo = cookies.get('returnTo')
cookies.delete('returnTo', { path: '/' })
const to = safeLocalPath(returnTo) // from '@statorjs/stator/server'
```

`cookies.get` reads the inbound request cookie. A `set` in this request isn't visible to a later `get` in the same request (standard cookie semantics).

**Signed cookies.** The jar also has `cookies.setSigned` / `getSigned`, which add a tamper-evident signature over the value using an app **secret** (`secret` in `stator.config.ts`, or `STATOR_SECRET` in the environment). This is the sealed short-lived-state primitive for auth handshakes (OAuth `state`/PKCE, magic-link, WebAuthn). `getSigned` returns `undefined` for a missing or invalid signature. An app always has a secret: production does not start without one, and the dev server makes its own. The full pattern (seal before the redirect, verify on the callback) is the [Signed cookies & sealed state](/recipes/sealed-state/) recipe.

Two things are reserved. Machine names may not start with `__`, the prefix that namespaces per-session framework keys like claims. The session cookie is framework-managed, so use the lifecycle operations, not the cookie jar, to touch it.

### Saying your claims type once

Claims are yours to shape, so the framework does not know their type until you say it. Say it once, in the file where the type lives, and every read of a session's claims is typed by it:

```ts title="lib/claims.ts"
export interface Claims {
  userId: string
  role: 'admin' | 'member'
}

declare module '@statorjs/stator/machine' {
  interface Register {
    claims: Claims
  }
}
```

With that in the project, these need no type written at the call:

- `sender()` in a guard, an action and an effect
- `who.claims()` in a [flow](/guides/flows/)
- `request.claims()` in a route, and `stator(c).claims()` in middleware
- `session.claims()` in a machine's `seed`
- `setClaims(…)`, which is checked against the type
- `endSessions({ … })`, whose fields are checked against it

Three things to know:

- **An `access` rule still writes the type on its parameter**: `access: (claims: Claims | undefined) => …`. A rule written for some other type is a type error.
- **An app registers, and a library does not.** There is one registration in a project. A package that ships machines reads claims with the type named at the call, `sender<Their>()`.
- **Without a registration nothing changes.** Claims are `unknown` until you name a type at the call, `sender<Staff>()`.

## The cross-site guard (a default, always on)

Every state-changing request (`POST`/`PUT`/`PATCH`/`DELETE`) is checked for cross-site origin: `Sec-Fetch-Site` first, with an `Origin` host comparison as fallback. A cross-site write is rejected with 403 before route matching, so a probe to an unknown path gets a 403 and not a 404 that reveals it. Same-origin and same-site (sibling subdomain) writes pass. So do server-to-server and webhook callers, which send no browser signal. This is on by default and needs no configuration.

### `trustedOrigins`: allow specific cross-site writes

For a decoupled frontend or partner domain that legitimately writes cross-site, allowlist it. Entries are exact or wildcard-subdomain:

```ts
// stator.config.ts
export default defineConfig({
  trustedOrigins: ['https://app.partner.com', 'https://*.tonysull.co'],
})
```

Matching is **boundary-safe**: `https://*.tonysull.co` matches `app.tonysull.co` and `a.b.tonysull.co`, never `tonysull.co.evil.com`, `eviltonysull.co`, or the apex `tonysull.co` (list it separately if you need it).

### Strict posture: `SameSite=Strict`

By default same-site siblings are allowed and `trustedOrigins` is additive. Opt into allowlist-only control:

```ts
export default defineConfig({
  sessions: { cookie: { sameSite: 'Strict' } },
  trustedOrigins: ['https://*.tonysull.co'],
})
```

`Strict` sets the session cookie `SameSite=Strict` (withheld from every cross-site request) and flips the guard: a same-site write must also match `trustedOrigins`. The allowlist becomes the whole gate.

## `cors()`: cross-origin reads

CSRF and CORS are different concerns. The guard governs cross-site **writes**, and CORS governs which cross-origin sites may **read** a response. If `app.tonysull.co` needs to read `admin.tonysull.co`'s API, that's a `cors()` need:

```ts
// stator.config.ts
export default defineConfig({
  cors: { origins: ['https://*.tonysull.co'], credentials: true },
})
```

```ts
// middleware.ts
export default defineMiddleware([cors()])
```

`cors()` reflects the request `Origin` when it matches (never `*`, so cookie-bearing reads work), sets `Vary: Origin`, and answers preflight `OPTIONS` with 204. `cors.origins` defaults to `trustedOrigins`, so one entry can cover both read and write trust for your own domains. Pass `cors({ origins })` to diverge.

## `securityHeaders()`: opt-in hardening

```ts
export default defineMiddleware([
  securityHeaders({ hsts: 31536000, contentSecurityPolicy: "default-src 'self'" }),
])
```

`securityHeaders()` always sets `X-Content-Type-Options: nosniff`. It sets `X-Frame-Options` (`SAMEORIGIN`) and `Referrer-Policy` (`strict-origin-when-cross-origin`) with safe defaults. HSTS and CSP are opt-in, because they vary per deploy and app.

## Reading config in middleware: `stator(c)`

Middleware reads resolved config off the request context, so the config file and the middleware file never import each other:

```ts
import { stator } from '@statorjs/stator/server'

const guard: MiddlewareHandler = async (c, next) => {
  const { origin, trustedOrigins } = stator(c)
  // …
  await next()
}
```

## Opting out of the defaults

Dropping the security defaults is a deliberate act in code, where a search finds it, and never a config flag:

```ts
import { dangerouslyDefineMiddleware, crossSiteGuard } from '@statorjs/stator/server'

// This app owns its security — no defaults injected. Re-add what you want.
export default dangerouslyDefineMiddleware([
  crossSiteGuard(),
  // …
])
```

`dangerouslyDefineMiddleware` skips only the security defaults. Framework request plumbing (sessions, dispatch routing, logging, static serving) is never bypassed.

## Break-glass: the raw Hono app

For the rare thing the surface doesn't cover (mounting a sub-app, a protocol upgrade), `createApp`/`createDevApp` expose the underlying Hono app as `.hono`. It is unsupported. Mutate it before `listen`.
