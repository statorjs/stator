---
title: Gated routes and redirects
description: "Protect a page, send someone to login, and come back after. The patterns from with-auth, in short."
sidebar:
  order: 2
---

The [authentication recipe](/recipes/authentication/) gets people signed in. This one shows how to protect a page, and the redirects that go with it. Everything here comes from the [`with-auth` example](https://github.com/statorjs/stator/tree/main/examples/with-auth) (`pnpm create stator my-app --template with-auth`).

## Gate a page: honest status, deliberate arms

The default shape, used by with-auth's `/profile`, is a frontmatter guard plus explicit `when()` arms:

```astro
---
import AuthMachine from '../machines/auth.ts'

const [auth] = Stator.machines([AuthMachine])
if (!auth.isAuthenticated) Stator.response.status = 401
---
{when(read(auth, (a) => !a.isAuthenticated), () => (
  <p>You're not signed in — <a href="/login">sign in</a> first.</p>
))}
{when(read(auth, (a) => a.isAuthenticated), () => (
  <section>{/* the real page */}</section>
))}
```

Three things this shape gets right:

- **The status is honest.** The frontmatter runs on the server, so the response is a real `401`. Crawlers, monitoring and `curl` see the truth, not a 200 with an apology in it.
- **The signed-out view is deliberate.** An inactive `when()` arm renders nothing. The protected markup is not hidden in the HTML, it was never sent, so private content stays on the server.
- **Both arms are declared.** The signed-out experience is designed, not an accident of missing data.

## Redirect from a page

When a page means nothing without identity (a settings form, a dashboard), send the visitor to login instead of describing it:

```astro
---
import AuthMachine from '../machines/auth.ts'

const [auth] = Stator.machines([AuthMachine])
if (!auth.isAuthenticated) return Stator.response.redirect('/login', 303)
---
```

`Stator.response.redirect(to, status)` sends the visitor on and stops the route. Nothing after it runs, so the template below is not rendered for that visitor. The status is said each time: `303` after a form post, `302` for a move that may change, `301` for one that will not.

The target is typed as a path on this site, a string written in place that starts with `/`. A value that came from the request is a type error until it has been through `safeLocalPath`, so a redirect cannot be turned into an open one by accident. A redirect that does leave the site says so with `{ external: true }` as a third argument.

## Gate on a shared machine: ask, then read

A session machine is the visitor's own, so a page can always read it. A [shared machine](/guides/shared-machines/) says who may reach it with its `access` rule, and a page that reads one its visitor may not reach is refused whole with a `403`. So the page asks first with `Stator.request.canReach(machine)` and decides what that visitor gets:

```astro
---
import AuthMachine from '../machines/auth.ts'
import PrefsMachine from '../machines/prefs.ts'

const [auth, prefs] = Stator.machines([AuthMachine, PrefsMachine])
// The watch list is members only. A visitor who may not reach it is sent to sign in.
if (!Stator.request.canReach(prefs)) return Stator.response.redirect('/login', 303)
---
<p>{read(prefs, (p) => p.watchedBy(auth.userId).length)} watched</p>
```

The types hold you to it. A machine whose `access` reads the claims cannot be read until the page has asked, and a `read` before the question is an error in the editor and in `stator check`.

A page for guests and members alike keeps the answer and reads the machine only where it is yes:

```astro
---
const [auth, prefs] = Stator.machines([AuthMachine, PrefsMachine])
const watches = Stator.request.canReach(prefs)
---
{watches && (
  <footer>watching: {read(prefs, (p) => p.watchedBy(auth.userId).length)}</footer>
)}
```

When a session's claims change, its live pages connect again and are asked afresh. A page whose fence now redirects is told to load again, so a visitor who signs out in one tab is sent to sign in from the others.

## One page for every refusal

A file named for a status is the app's page for it. `routes/403.stator` is shown whenever a page answers `403`, which a page that reads a machine its visitor may not reach does. It is an ordinary page, so it can redirect, and one file sends every refused visitor to sign in:

```astro title="routes/403.stator"
---
return Stator.response.redirect('/login', 303)
---
```

`routes/401.stator` does the same for the `401` shape at the top of this recipe. The nearest status page above the path wins, so `routes/admin/403.stator` answers for `/admin/…` alone. [Routing](/guides/routing/#a-page-for-any-other-status) has the rest.

## Redirect from an API route

Form posts (login, logout, create-and-view) redirect from the [API route](/guides/api-routes/) that handled the POST, with a `navigate` directive:

```ts
// routes/auth/login.ts
import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import AuthMachine from '../../machines/auth.ts'

export const POST = defineApiRoute({
  machines: [AuthMachine],
  body: v.object({ email: v.string(), password: v.string() }),
  handler: async (request, { dispatch, rotateSession }) => {
    const { email, password } = request.body
    const { committed } = await dispatch(AuthMachine, { type: 'LOGIN', email, password })
    if (!committed) {
      return { refusal: { code: 'bad-credentials', message: "That email/password combination didn't check out." } }
    }
    rotateSession()
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
```

This route is cut down to the redirect. A real sign-in route also writes the session's claims with `setClaims`, which the middleware gate below reads. The [authentication recipe](/recipes/authentication/#the-sign-in-route-writes-claims) has the whole route.

The directive adapts to the caller. An enhanced submit gets a client-side navigation, and a raw browser form POST gets an HTTP **303 + Location**: post/redirect/get, with no double submit on refresh. A `reload` directive becomes a 303 back to the referer, and unsafe `to:` URLs are coerced to `/`. A failure is a `refusal`, which a form with `data-stator-enhance` shows in place with what was typed still in it, so no error travels in a query string. [Forms and inputs](/guides/forms-and-inputs/#a-form-that-goes-somewhere-else) covers the form's side.

A machine can send the page on too. `navigate: '/thanks'` on a transition moves the page whose event led to it, and no other page reading the machine.

## Come back after login

Carry the destination through sign-in as a query parameter:

```astro
---
if (!auth.isAuthenticated) {
  const here = new URL(Stator.request.url).pathname
  return Stator.response.redirect(`/login?next=${encodeURIComponent(here)}`, 303)
}
---
```

The login form echoes `next` in a hidden field, and the login API route navigates to it on success. The route first checks that it is a same-site path with `safeLocalPath(next)` from `@statorjs/stator/server`, so sign-in cannot be used as an open redirect. Do not write that check by hand: `next.startsWith('/')` lets through `//host` and `/\host`, which browsers resolve to another site.

## Role-gating

The shapes are the same with a different selector. With-auth's admin role gates like this:

```astro
if (!auth.isHarbormaster) Stator.response.status = 403
```

With a `routes/403.stator` in the app, that visitor is shown it.

:::caution[Page gating is presentation, not security]
The page guard controls what renders. It is not the permission model. Enforcement lives on the machines: [authorization is guards](/recipes/authentication/#authorization-is-guards), and a role-guarded transition drops a forbidden event no matter what page sent it. A hidden button is UX, and the guard is the law. For a shared machine the law has two parts: its `access` rule says who may reach it at all, and the guard on each transition says who may do that one thing. An event sent without the page meets both and nothing else.
:::

## Section-wide gating

To gate a whole section in one place, put the guard in [`middleware.ts`](/guides/middleware/): a handler that checks `c.req.path` against `/admin` and redirects a signed-out caller covers every page under it, including pages added later. It also covers those pages' events and live updates, since Stator asks the middleware about the page's own URL before either endpoint runs. The per-page guard line above is still the right tool for a single page, and enforcement still belongs on the machines (see the caution above). The [`with-auth` example](https://github.com/statorjs/stator/tree/main/examples/with-auth) gates `/profile` this way, and remembers where the visitor was headed in a cookie the login route reads back through `safeLocalPath`:

```ts
// middleware.ts
import { defineMiddleware, securityHeaders, stator } from '@statorjs/stator/server'

export default defineMiddleware([
  securityHeaders({ frameOptions: 'DENY' }),
  async (c, next) => {
    const s = stator(c)
    const path = new URL(c.req.url).pathname

    if ((path === '/profile' || path.startsWith('/profile/')) && !s.claims()) {
      if (c.req.method === 'GET') s.cookies.set('returnTo', path, { httpOnly: true, path: '/', maxAge: 300 })
      return c.redirect('/login')
    }

    await next()
  },
])
```

Middleware runs before any machine and cannot read one, so it asks the session's claims, which the [sign-in route writes](/recipes/authentication/#the-sign-in-route-writes-claims).
