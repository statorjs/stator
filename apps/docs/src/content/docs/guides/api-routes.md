---
title: API routes
description: "defineApiRoute and defineDataRoute, the request/response surface, and response directives."
sidebar:
  order: 7
---

An API route is a `.ts` file under `routes/` that handles non-page requests — form posts, mutations, JSON endpoints.

## Define a route

```ts
import { defineApiRoute } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'

export const POST = defineApiRoute({
  machines: [CartMachine],
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    await dispatch(CartMachine, { type: 'ADD_ITEM', productId: String(form.get('id')) })
    return { directives: [{ type: 'navigate', to: '/cart' }] }
  },
})
```

Export by method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`). The export name is the HTTP method; `defineApiRoute` has no `method` field. The mutation methods are **command** routes, as above. A `GET` export is either a page (`defineRoute`) or a **[data route](#data-get-routes)** (`defineDataRoute`) serving JSON, XML, or text instead of a rendered page.

A `DELETE` is the same shape under another export name:

```ts title="routes/cart/items/[id].ts"
// DELETE /cart/items/:id
export const DELETE = defineApiRoute({
  machines: [CartMachine],
  handler: async (request, { dispatch }) => {
    await dispatch(CartMachine, { type: 'REMOVE_ITEM', productId: request.params.id })
    return { directives: [{ type: 'navigate', to: '/cart' }] }
  },
})
```

## The request

`request` carries `params`, `query`, `headers`, the raw `Request`, and body helpers `formData()` / `json()` / `text()`. `request.claims<T>()` reads the session's claims, and in a data route `request.canReach(machine)` asks whether this visitor may reach a [shared machine](/guides/shared-machines/#asking-before-reading).

## Checking the body

Declare a `body` schema and the body is read and checked before your handler runs. Any [Standard Schema](https://standardschema.dev) works, so a Zod, Valibot or ArkType schema goes in as it is:

```ts
// routes/signup.ts
import { defineApiRoute } from '@statorjs/stator/server'
import { z } from 'zod'
import SignupMachine from '../machines/signup.ts'

const Signup = z.object({ name: z.string().min(1), age: z.coerce.number().int() })

export const POST = defineApiRoute({
  machines: [SignupMachine],
  body: Signup,
  handler: async (request, { dispatch }) => {
    // request.body is the schema's output: { name: string; age: number }
    await dispatch(SignupMachine, { type: 'SUBMIT', ...request.body })
    return { directives: [{ type: 'navigate', to: '/welcome' }] }
  },
})
```

The body is read as JSON, or as a form whose fields become an object. A field name sent once is its value, and a name sent more than once is a list of its values. A file field is a `File`. Form values are strings. [`formBody`](/guides/forms-and-inputs/#reading-what-a-form-posts) reads a number, a checkbox or a list out of them for the schema you already have, and anything else, such as a date, you coerce in the schema.

What the caller gets when the body is not right:

| The body | Status | Response |
| --- | --- | --- |
| fails the schema | `422` | the envelope `/__events` refuses with: `{ committed: false, refusal: { code: 'invalid', source: 'schema', issues } }` |
| is not valid JSON, or is not a readable form | `400` | `{ "error": "could not read the body as JSON" }` |
| has another content type, or none | `415` | `{ "error": "expected a JSON or form body" }` |

Your handler runs for none of them, and nothing is dispatched. A `422` from a schema is a caller's mistake, so the request log records it at debug, as it does a refusal from `/__events`. Each issue carries a `path` and a `message`, the same shape an [event's schema](/guides/event-failures/) reports, so one piece of client code can show both.

The body is read once. `request.json()` answers with what a JSON body parsed to and `request.formData()` with a form's fields. `request.text()` and `request.arrayBuffer()` reject on a route with a `body` schema, because the bytes are gone.

A form posted with [`data-stator-enhance`](/guides/forms-and-inputs/#a-form-that-goes-somewhere-else) shows that `422` in the form, each issue under its field. A form posted without JavaScript gets the same `422` as any caller. A page that has to render its errors again from a plain form post leaves `body` off and checks in its handler, where it can redirect back with the reason.

## Body size

Set a limit on how large a request body can be. `requests.maxBodyBytes` in `stator.config.ts` applies to every API route and to anything your middleware reads; `maxBodyBytes` on a command route's `defineApiRoute` overrides it for that route and method, up or down:

```ts title="stator.config.ts"
export default defineConfig({
  requests: { maxBodyBytes: 1024 * 1024 },
})
```

```ts title="routes/admin/publish.ts"
export const POST = defineApiRoute({
  maxBodyBytes: 12 * 1024 * 1024, // a 10 MiB photo plus the form around it
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    // …
  },
})
```

A body over its limit is answered `413` with `{ "error": "request body exceeds N bytes" }`. When the client sends a `Content-Length` over the limit, the handler never runs. When it does not (a chunked upload), the body is counted as the handler reads it: the read (`formData()`, `json()`, `text()`, `arrayBuffer()` or `request.raw`) rejects with a `BodyTooLargeError` and the response is the 413, whatever the handler does with the error. Read the body before you dispatch or write anything, so a refused upload leaves nothing half-done. A route that never reads its body is refused only by `Content-Length`.

`Infinity` accepts any size. With neither key set, the limit is 1 MiB. `/__events` has its own limit, `events.maxBytes`. See [config](/reference/config/).

## Mutate with dispatch

`dispatch(Machine, event)` is typed against the machine's declared events, and the payload is checked against the event's [schema](/reference/machine/#declaring-events) before the machine sees it: a handler usually passes on a parsed request body, which is outside data. A session machine must be in the route's loaded `machines` graph. A [shared machine](/guides/shared-machines/) takes the event too, and is asked first whether the person behind the request may reach it: a `dispatch` its `access` rule refuses answers the request with a `403`. One instance of a machine with a key is named with `Machine.at(key)`, as in `dispatch(OrgCustomers.at(request.params.org), event)`, and a key that does not fit the machine's schema is a refusal with `code: 'invalid'`. For server-originated events with no session at all (webhooks, cron), use `app.dispatch(Machine, event)`.

**A route's own checks are not the machine's.** The same event can arrive from a page, so whatever decides who may send it belongs in the machine's guard, where every sender meets it. A handler passes on what was asked and lets the guard answer.

`dispatch` resolves `{ committed, refusal?, navigate? }`. `navigate` is there when the transition that committed [names somewhere to go](/guides/dispatching-events/#how-patches-come-back). `refusal` is there when the payload failed its schema (`code: 'invalid'`, `source: 'schema'`, with `issues`) or the machine's guard refused with [`refuse(code, …)`](/reference/machine/#refusing-with-a-reason), and what it becomes is the handler's call. Its `code` is typed by the machine's `refusals:` vocabulary, plus `'invalid'`.

Return it, and the route answers as `/__events` refuses: a `422` with `{ committed: false, refusal }`, which a form posted with `data-stator-enhance` shows beside its fields. A handler can also write a refusal of its own, with any `code`. It needs no `source`: a refusal the handler wrote goes out with `source: 'route'`, and one it passes on from `dispatch` keeps the `'schema'` or `'guard'` it came with:

```ts
const { committed, refusal } = await dispatch(DeskMachine, { type: 'UPDATE', id, ...request.body })
if (!committed && refusal) return { refusal }
return { directives: [{ type: 'navigate', to: '/' }] }
```

```ts
if (isLocked(email)) return { refusal: { code: 'too-many-attempts', message: 'Try again in 15 minutes.' } }
```

The `422` goes to a caller that accepts JSON, which the page runtime does. A browser posting the form with no script gets the route's directives as a redirect and no refusal. A handler that wants another shape returns its own `Response`:

```ts
if (refusal?.code === 'duplicate') return Response.json({ error: 'already registered' }, { status: 422 })
```

A guard that reads [`sender()`](/reference/machine/#reading-who-sent-the-event) sees the person whose request this is, as it would for the same event sent from the page. When the event is the app's own, as for a webhook whose signature the handler has checked, say so:

```ts
import { system } from '@statorjs/stator/server'

await dispatch(OrdersMachine, { type: 'PAID', id }, { as: system })
```

## The session

A command handler's helpers carry the session beside `dispatch`:

- **`claims<T>()`** reads the session's claims, and **`setClaims(claims)`** and **`clearClaims()`** write them. Claims are kept on the server and are what [middleware](/guides/middleware/#session-identity--claims-lifecycle-cookies), a shared machine's `access` rule and a guard read.
- **`rotateSession()`** moves the session to a new id, and **`clearSession()`** deletes it. Both are applied after the handler returns.
- **`cookies`** reads and writes the app's own cookies.

```ts title="routes/auth/login.ts"
import { defineApiRoute } from '@statorjs/stator/server'
import { verify } from '../../lib/accounts.ts'

export const POST = defineApiRoute({
  handler: async (request, { setClaims }) => {
    const user = await verify(request) // your own check of the password
    if (!user) return { refusal: { code: 'bad-credentials', message: 'That email and password do not match.' } }
    setClaims({ userId: user.id, role: user.role })
    return { directives: [{ type: 'navigate', to: '/' }] }
  },
})
```

**A session that gains claims is given a new id by the framework.** A session that arrived with a cookie, held no claims and is given some is rotated whether or not the handler calls `rotateSession()`, so a cookie planted before a sign-in is worth nothing after it. Call `rotateSession()` yourself for any other change of privilege.

**Claims are the server's record of who a session is.** Set them only from what the server checked itself, such as a password it verified, and never from a field the request carried.

A handler is never handed the session's id, and it cannot end a session other than its own. That is a [flow's](/guides/flows/#ending-sessions) to do, on a fact a machine announced.

## Commands don't read, queries don't dispatch

A command handler (`POST`/`PUT`/`PATCH`/`DELETE`) can **dispatch** but not read machine state; a data GET handler can **read** but not dispatch. The split is structural, not policy: a handler that cannot dispatch has nothing to interleave with effect completions or other sessions' commits, which is exactly what makes its reads safe. Command handlers that need state-dependent *responses* (redirect-to-created-id) remain a deferred design; the safe shape is settled (a read atomic with the dispatch), but a general "read anywhere in an async handler" can deadlock against effect completions and race shared state, so it will not exist in any version. Today's idioms: dispatch + navigate (the machine's guards decide; the page renders whichever state is true), put the data on a page and let `read()` do its job, or serve it from a data GET route.

## Data GET routes

`defineDataRoute` defines a read-only **data route**, exported as `GET`: the handler receives `machines` — read proxies keyed by machine name, the same shape a page's render context uses — and no `dispatch`. `machines` may be a function of the request, which is how a data route names one instance of a machine with a key: `machines: (request) => [OrgCustomers.at(request.params.org)]`.

```ts title="routes/api/collections/[name].ts"
// GET /api/collections/:name
import { defineDataRoute } from '@statorjs/stator/server'

export const GET = defineDataRoute({
  machines: [Collections],
  handler: (request, { machines }) =>
    machines.CollectionsMachine.forConsumers(request.params.name),
})
```

Machines hydrate under the session lock — a snapshot coherent *across* machines — and the lock is released before the handler runs. Session machines answer with the requesting cookie's own state; shared machines answer with the shared instance.

**The response.** A plain value is JSON, always. A string takes its `Content-Type` from the URL's extension — `routes/feed.xml.ts` serves `/feed.xml` as `application/xml` (also `.atom`, `.txt`, `.ics`, `.csv`, `.css`), with `text/plain` as the fallback. A raw `Response` passes through verbatim, `Content-Type` filled from the extension only when you set none.

Dynamic segments compose with the extension: `routes/p/[id].json.ts` serves `/p/:id.json` — the captured param excludes the literal suffix, and the suffixed route outranks a bare `/p/:id` page at match time, so a poll page and its JSON twin coexist.

**Conditional GETs are free.** Synthesized responses carry a strong `ETag` and answer `If-None-Match` with a bodyless 304, so polling consumers stop paying for unchanged data.

Data routes serve no HTML: no client runtime is injected, `live:` does not exist for them, and `/__events` refuses route keys that target them.

`defineApiRoute` has no `method` field. The export name is the method, and a `GET` that returns data is a `defineDataRoute`.

## Return value

Return a response envelope or a raw `Response`:

```ts
return { patches?, directives? }   // framework synthesizes the response
return new Response(...)           // full control
```

### Response directives

Side effects applied after patches:

| Directive | Shape | Effect |
|---|---|---|
| `navigate` | `{ type: 'navigate', to }` | client-side navigation to `to` |
| `reload` | `{ type: 'reload' }` | full page reload |
| `push-url` / `replace-url` | `{ type: 'push-url', to }` | update history without navigating |
| `focus` | `{ type: 'focus', target: { kind: 'slot' \| 'element', id } }` | move focus to a target |
| `scroll` | `{ type: 'scroll', target, behavior?: 'smooth' \| 'auto' }` | scroll a target into view |
| `event` | `{ type: 'event', name, detail? }` | dispatch a `CustomEvent(name, { detail })` on `window` |

## Content negotiation

HTML clients get a 303 redirect from a `navigate` directive; JSON clients get the envelope. The same handler serves both.

## Concurrency

Concurrent mutations to one session are serialized by a per-session lock, so transitions never interleave.
