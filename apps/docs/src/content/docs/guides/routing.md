---
title: Routing and pages
description: "File-based .stator pages, path params, and query access."
sidebar:
  order: 6
---

Routes are files under `routes/`. A `.stator` file is a page; a `.ts` file is an [API route](/guides/api-routes/).

## File-based pages

`routes/index.stator` → `/`, `routes/cart.stator` → `/cart`. Discovery is automatic.

Every file under `routes/` is a route. One that exports none stops the app when it starts and names the file, since the usual cause is a forgotten or misspelled export, which would otherwise be a 404 with nothing to explain it. Keep components, islands and helpers out of `routes/`, in `templates/` and `lib/`. For the rare file that has to sit beside the routes it serves, start its name with an underscore: a file or directory named `_…` under `routes/` is never loaded and never a route.

## Path params

A `[name]` segment captures into `request.params` (always strings):

```
routes/product/[id].stator   →   /product/p1   →   params.id === "p1"
```

More specific routes win over param routes (`/product/new` beats `/product/[id]`).

A `[...name]` segment is a catch-all: it must be the last segment, matches zero or more segments, and captures the raw remainder — slashes included:

```
routes/media/[...path].ts   →   /media/2026/08/x.jpg   →   params.path === "2026/08/x.jpg"
                            →   /media                 →   params.path === ""
```

Specificity per segment runs static > extension-suffixed param (`[id].json`) > param > catch-all, so `/media/pinned.ts` and `/media/[id].ts` both win before the catch-all sees anything. A catch-all can't carry an extension suffix (`[...path].jpg` is a discovery error) — parse the extension from the captured remainder instead, and return a `Response` with an explicit `Content-Type`.

## Query and request

Access the request in frontmatter via `Stator.request`:

```astro
---
const { params, query } = Stator.request
---
```

`query` collapses repeated keys to the first value. The request also carries `claims<T>()`, the session's claims, and `canReach(machine)`, which asks whether this visitor may reach a [shared machine](/guides/shared-machines/#asking-before-reading).

## Declare machine reads

`Stator.machines([...])` hands the page live machine instances:

```astro
---
import CartMachine from '../machines/cart.ts'
const [cart] = Stator.machines([CartMachine])
---
```

A [shared machine with a key](/guides/shared-machines/#an-instance-per-key) has an instance per key, and which one a page shows depends on the request. So the page's machines can be a function of the request, and `Machine.at(key)` names the instance:

```astro title="routes/orgs/[org]/customers.stator"
---
import OrgCustomers from '../../../machines/org-customers.ts'
import StaffMachine from '../../../machines/staff.ts'

const [staff, customers] = Stator.machines((request) => [
  StaffMachine,
  OrgCustomers.at(request.params.org),
])
if (!Stator.request.canReach(customers)) return Stator.response.notFound()
---
```

- The function runs before the rest of the frontmatter, and the page renders once every instance it names is ready.
- It is an arrow that returns its array directly. A key is read from the request and what is on it (`request.params`, `request.query`, `request.claims<T>()`, `request.headers.get(…)`), a constant, and `??` for a fallback. Anything else is a compile error.
- A key that does not fit the machine's schema, or that the machine's `load` says names nothing, is a page that is not found.
- A machine with a key named without one is a type error.

**A key in a URL is the visitor's to type.** What keeps one organisation's page from another's visitor is the machine's `access` rule, which is given the key, and `canReach` is how the page asks it. A machine whose rule reads the claims cannot be read until the page has asked.

## Layouts via composition

Wrap pages in a layout component that exposes insertion points with `<children>`:

```astro title="templates/customer-layout.stator"
<header><children name="header" /></header>
<main><children /></main>
```

```astro
<CustomerLayout><CartPage cart={cart} /></CustomerLayout>
```

## Response side effects

Set status, headers, or cookies during render via `Stator.response`:

```astro
---
const res = Stator.response
if (!user) res.status = 401
---
```

## Live updates

Add a pragma to opt the route into [SSE](/guides/realtime-sse/):

```astro
---
// @stator live
---
```

## Not found, and `routes/404.stator`

A GET is answered by the first route that matches its path. When that route answers 404, the request is over: nothing else is tried.

A page says so with `Stator.response.notFound()`, which sets the status and stops the route:

```astro title="routes/posts/[slug].stator"
---
const [posts] = Stator.machines([PostsMachine])
const slug = String(Stator.request.params.slug)
if (!posts.has(slug)) return Stator.response.notFound()
---
<h1 read:text={posts.bySlug(slug)!.title}></h1>
```

Nothing after the call runs, so the markup below it needs no guard for a missing post. The `return` is not required, since `notFound()` stops the route by itself, and it is worth writing: it says at a glance that the route ends there.

What the visitor sees depends on whether the app has a not-found page. `routes/404.stator` is that page, written once for the whole app. With one, every page 404 is answered by it. With none, the response is a bare 404. A path that no route matches gets the same answer.

`notFound()` is a shorthand. Setting the status yourself works as it always has, and a frontmatter can `return` at any point to end the route with no markup of its own:

```astro
---
if (!posts.has(slug)) {
  Stator.response.status = 404
  return
}
---
```

That is the same answer as `notFound()`. A `return` with no value ends a page under any status.

A page that sets `status = 404` and does not return goes on to render, which is how a route draws its own not-found markup in its own layout. With no `404.stator`, that markup is what goes out:

```astro title="routes/p/[id].stator"
---
const [polls] = Stator.machines([PollsMachine])
const pollId = Stator.request.params.id ?? ''
if (polls.byId(pollId) === undefined) Stator.response.status = 404
---
<Layout>
  {when(read(polls, (p) => p.byId(pollId) !== undefined), () => (
    <PollPage polls={polls} pollId={pollId} />
  ))}
  {when(read(polls, (p) => p.byId(pollId) === undefined), () => (
    <p>No poll with that id exists. <a href="/">Back to all polls.</a></p>
  ))}
</Layout>
```

When the lookup is async and lives in a `defer`, the function it calls can set the status instead. See [A missing row is a 404](/recipes/defer-vs-machine/#a-missing-row-is-a-404).

### Redirecting

`Stator.response.redirect(to, status)` sends the visitor somewhere else and stops the route. You say which redirect it is each time: 302 for a move that may change, 301 for one that will not.

```astro
---
if (!claims) return Stator.response.redirect('/login', 302)
if (slug === 'old-name') return Stator.response.redirect('/posts/new-name', 301)
---
```

The target is a path on this site, and the type checks it. A string you write in place is one when it starts with `/`, a template such as `` `/posts/${slug}` `` included. A value that came from the request, such as `?next=`, is the visitor's to choose, so it is not accepted until `safeLocalPath` has looked at it, which gives back the path when it stays on this site and a fallback when it does not:

```astro
---
import { safeLocalPath } from '@statorjs/stator/server'

const next = Stator.request.query.next
if (claims) return Stator.response.redirect(safeLocalPath(next, '/'), 302)
---
```

For another origin the app chose itself, such as a sign-in provider, pass `{ external: true }` after the status:

```astro
---
return Stator.response.redirect(authorizeUrl, 302, { external: true })
---
```

An external URL without it is a type error where it is written, in the editor and in `stator check`. A target that would leave the site and got past the types anyway, through a cast or from plain JavaScript, throws.

A browser caches a 301, so use it only for a move that will not be undone. 303, 307 and 308 are taken as well. A page is asked for with GET, where they behave as 302 and 301 do, so they are for a route that knows it needs one.

```astro title="routes/404.stator"
---
// Shown for every page 404, and for every path nothing matches.
---
<h1>Never stocked that.</h1>
<p><a href="/">Back to the shop.</a></p>
```

Its response starts at status 404, so the page needs no status line of its own. Set `Stator.response.status` only to answer with something else, such as 410.

A data route's 404 is its own response, with or without a not-found page: a request for JSON is not answered with a page.

### A page for any other status

A file named for a status from 400 to 599 is the app's page for it. A page that answers with that status is shown it, under that status:

```astro title="routes/403.stator"
---
// Shown when a page answers 403, which a page that reads a shared machine
// its visitor may not reach does.
---
<h1>Staff only.</h1>
<p><a href="/login">Sign in</a> with a staff account.</p>
```

`routes/410.stator` and `routes/503.stator` work the same way. A status page covers every path under its directory, and the nearest one wins: `routes/admin/403.stator` answers for `/admin/…` and `routes/403.stator` for the rest. With none for a status, the route's own response goes out.

A status page is an ordinary page. Its frontmatter can redirect, so `routes/403.stator` can send every refused visitor to sign in:

```astro title="routes/403.stator"
---
return Stator.response.redirect('/login', 303)
---
```

**A page that throws is shown `routes/500.stator`.** The page is handed what was thrown as `Stator.request.error`, so it can say more than "something went wrong" where it knows more:

```astro title="routes/500.stator"
---
const error = Stator.request.error
const busy = error instanceof UpstreamTimeout
---
<h1>{busy ? 'The supplier is slow to answer.' : 'Something broke on our side.'}</h1>
<p>{busy ? 'Try again in a minute.' : 'It has been logged.'}</p>
```

The error is logged before the page is shown. What the page prints is the app's choice, and a message or a stack shown to a visitor can say more about the server than they should learn. `error` is there only for a throw: a page that sets `status = 500` itself is shown `500.stator` with none. With no `500.stator`, or when it throws as well, the answer is a plain 500. An error in a data route, a command route or an event is answered as JSON or text and is not replaced.

Only `404.stator` answers a path that nothing matched. The others are shown for a response and never by their own path, so `/403` is not a page. A data route's response is never replaced.

### Handing a request to the next route

Two routes can match one path, a `[slug]` and a `[...rest]` for one. A route that finds the request is not its own to answer says so with `pass()`, and the next route that matches is tried:

```astro title="routes/docs/[slug].stator"
---
const [docs] = Stator.machines([DocsMachine])
const slug = String(Stator.request.params.slug)
// Not one of the guides this route serves: the catch-all may have it.
if (!docs.has(slug)) return Stator.response.pass()
---
```

```ts title="routes/media/[name].ts"
export const GET = defineDataRoute({
  handler: (request, { pass }) => {
    // Only thumbnails are this route's. The catch-all serves the rest.
    if (!isThumbnail(request.params.name)) return pass()
    return thumbnail(request.params.name)
  },
})
```

`pass()` stops the route where it is called, so nothing after it runs, with or without the `return` in front of it. It is not a 404. A 404 says the thing does not exist. `pass()` says only that this route is not the one to ask, and when every route that matches passes, the request is not found. A page a later route rendered keeps its events and live updates on that route.
