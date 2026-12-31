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

What this shape gets right:

- **The status is honest.** The frontmatter runs on the server, so the response is a real `401`. Crawlers, monitoring and `curl` see the truth, not a 200 with an apology in it.
- **The protected markup is never sent.** An inactive `when()` arm renders nothing, so private content stays on the server.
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

`Stator.response.redirect(to, status)` sends the visitor on and stops the route, so the template below is not rendered for that visitor. Use `303` after a form post. The target must be a path on this site, and a value that came from the request goes through `safeLocalPath` first. [Routing](/guides/routing/) covers statuses and external targets.

## Gate on a shared machine: ask, then read

A [shared machine](/guides/shared-machines/) says who may reach it with its `access` rule, and a page that reads one its visitor may not reach is refused whole with a `403`. So the page asks first with `Stator.request.canReach(machine)` and decides what that visitor gets:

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

The types hold you to it: a `read` before the question is an error in the editor and in `stator check`. A page for guests and members alike keeps the answer in a constant and reads the machine only where it is yes. [Shared machines](/guides/shared-machines/) shows that shape.

When a session's claims change, its live pages connect again and are asked afresh, so a visitor who signs out in one tab is sent to sign in from the others.

## One page for every refusal

`routes/403.stator` is shown whenever a page answers `403`. It is an ordinary page, so it can redirect, and one file sends every refused visitor to sign in:

```astro title="routes/403.stator"
---
return Stator.response.redirect('/login', 303)
---
```

`routes/401.stator` does the same for the `401` shape at the top of this recipe. [Routing](/guides/routing/) covers status pages.

## Redirect from an API route

Form posts (login, logout, create-and-view) redirect from the [command route](/guides/api-routes/) that handled the POST. The handler returns a `navigate` directive, `{ directives: [{ type: 'navigate', to: '/' }] }`, as the sign-in route in the [authentication recipe](/recipes/authentication/#the-sign-in-route-writes-claims) does.

The directive adapts to the caller. An enhanced submit gets a client-side navigation, and a raw browser form POST gets an HTTP **303 + Location**, so a refresh does not submit twice. A `reload` directive becomes a 303 back to the referer, and unsafe `to:` URLs are coerced to `/`. A failure is a `refusal`, which the form shows in place, so no error travels in a query string. [Forms and inputs](/guides/forms-and-inputs/) covers the form's side.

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
The page guard controls what renders. It is not the permission model. **Enforcement lives on the machines**: [authorization is guards](/recipes/authentication/#authorization-is-guards), and a role-guarded transition drops a forbidden event no matter what page sent it. For a shared machine, its `access` rule says who may reach it at all, and the guard on each transition says who may do that one thing.
:::

## Section-wide gating

To gate a whole section in one place, put the guard in [`middleware.ts`](/guides/middleware/). A handler that checks the path and redirects a signed-out caller covers every page under it, including pages added later, and those pages' events and live updates. Enforcement still belongs on the machines. The [`with-auth` example](https://github.com/statorjs/stator/tree/main/examples/with-auth) gates `/profile` this way, and remembers where the visitor was headed in a cookie the login route reads back through `safeLocalPath`:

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
