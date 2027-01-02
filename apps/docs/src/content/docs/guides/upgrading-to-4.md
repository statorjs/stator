---
title: Upgrading to 4.0
description: "Every change a 3.x app has to make for Stator 4.0, in the order you'll meet them."
sidebar:
  order: 16.5
---

The changes below start with what to do before you deploy, then go by area. Most removed names throw or fail to typecheck with the replacement in the message, so `stator check` is the fastest way through. The [changelog](/changelog/) has the full list.

## Before you deploy: every machine starts fresh

**Upgrading resets every persisted shared machine and every session machine.** A saved snapshot is tied to the code that made it, and that includes the framework's own engine, which changed in 4.0. So this is every machine in the app, not only the ones you edit.

- **Shared machines with `persist: true`** come back at their initial state. Anything kept only there, such as posts, orders or stock counts, is gone.
- **Session machines** come back at their initial state. Carts and form progress are lost.
- **A session's claims survive**, as long as its cookie was signed. A signed-in visitor stays signed in when the machine that shows it uses [`seed`](/guides/persistence/#what-survives-a-deploy).

Before you cut over:

1. Find what would be lost. Anything a `persist: true` machine holds that is not also in your database has to be copied out first. There is no import step, so write it somewhere a `load` or an effect can read it back.
2. Run `stator build --previous <the deployed stator-manifest.json>` to see the reset reported for each machine.
3. Stop every 3.x process before you start 4.0. The two versions cannot share a store: each resets the other's snapshots, and a shared store assumes one writer. For a blue and green deploy, give 4.0 its own Redis key prefix.
4. Treat a rollback as a second reset. Going back to 3.x discards what 4.0 saved.
5. With Redis, delete the `stator:app*` keys once 4.0 is running. The shared store's default prefix is now `stator:shared`, so 4.0 never reads or clears what 3.x saved under `stator:app`. A 3.x process started again would find those old snapshots and take them for current.

## Before you deploy: set a secret

An app does not start in production without a secret. The session cookie is always signed, and the server takes back only a session id it issued.

```sh
stator secret   # prints a new one and writes nothing
```

**If the app already sets `STATOR_SECRET`, keep it.** A new secret makes every session cookie unreadable, which signs everyone out on top of the reset. Otherwise set it as `STATOR_SECRET` wherever the app runs, or as `secret` in `stator.config.ts`. Do this on every deployment before upgrading. The dev server makes its own and keeps it in `.stator/dev-secret`.

A visitor whose cookie was never signed starts a new session. A test that names its own session id must take the cookie from a first response instead.

## Do these on 3.x first

Several of the changes can be made on 3.x, one at a time, with the app still deployed. Each is one fewer thing to change at the cutover:

- **Set `STATOR_SECRET`**, a full session lifetime before you upgrade. 3.x moves each visitor's cookie to a signed one as they return, and 4.0 takes only signed cookies. A visitor who has not been back since the secret was set is given a new session.
- **Rename `reads` to `machines` on routes and to `peers` on machines.** Both names exist on 3.x.
- **Declare events with `events({ … })`**, and mark the ones only the server sends with `serverOnly<T>()`.
- **Move a `GET` handler from `defineApiRoute` to `defineDataRoute`.**
- **Give every `each` over a machine's list a `key`.**
- **Declare `zod` in the app** if the app imports it.

What has to wait for 4.0: `shared` and `access`, flows, `browserAllowed`, rows as entries, and `read:` and `once:`.

## What compiles and behaves differently

Most of what 4.0 changes is a type error or stops the app at start, with the fix in the message. These are not. Each compiles, starts and does something else:

- **A page that reads a shared machine with no `access` rule is a 403.** The fix is the rule. See the next two sections.
- **A form is reset when its event commits.** A form that adds something is ready for the next one. A form whose event only starts the work, with a database still to answer, loses what was typed before the answer arrives: give it `{ reset: false }` as the third argument to `submit`. A form that edits a record and stays on the page should render the saved value in each control's `value`, not a starting value fixed with `once`. See [Forms](/guides/forms-and-inputs/).
- **An event is taken only for a machine its page names or imports.** An island that dispatches to a machine the route does not name is refused. This includes a machine a library ships. Name it in the route's `machines`.
- **A route's 404 is final**, and no longer falls through to a catch-all.
- **A read renders inside a `<span data-slot>`.** A test that matches exact HTML, or CSS that counts children, may need a change.
- **A request body over 1 MiB is refused.**
- **A command route sets the session cookie only when its handler uses the session.** A test that took a cookie from any `POST` should take it from a page that reads a session machine.
- **A file under `routes/` named with a leading underscore is not a route.**

## `app` machines are `shared` machines

| 3.x | 4.0 |
| --- | --- |
| `lifecycle: 'app'` | `lifecycle: 'shared'` |
| `app.dispatchToApp(Machine, event)` | `app.dispatch(Machine, event)` |
| `dispatchToApp(store, machine, event)` | `dispatchShared(store, machine, event)` |
| `persistence.app` | `persistence.shared` |
| `AppStore`, `InMemoryAppStore`, `RedisAppStore` | `SharedStore`, `InMemorySharedStore`, `RedisSharedStore` |
| `appStore()` | `sharedStore()` |

Each old name throws and says what to write.

## A shared machine is closed until `access` opens it

This is the change most likely to turn a working page into a `403`. A shared machine with no `access` is reached by no browser. Every shared machine a page shows needs the line.

```ts
export default defineMachine({
  name: 'BoardMachine',
  lifecycle: 'shared',
  access: () => true, // anyone may reach it
  events: events({
    POST: browserAllowed(v.object({ text: v.string() })), // a page sends it
    SWEEP: serverOnly(), // only the server does
  }),
  // or: access: (claims: Staff | undefined) => claims?.role === 'staff',
})
```

`access` gates the pages that read the machine, their live connections, and the events a browser sends. **Every machine must say who sends each of its events**, session machines included. Go through each one: an event a page, a form or an island sends becomes `browserAllowed(schema)`, or `browserAllowed()` with no payload, and an event only server code sends becomes `serverOnly<T>()`. An event that says neither is a type error and stops the app at start. See [Shared machines](/guides/shared-machines/).

A page that reads a machine whose rule looks at the claims must ask first, with `Stator.request.canReach(machine)`. Reading before asking is a type error.

## Events are declared with `events()`

`events: {} as MyEvents` is gone. Declare the map, so every event the server takes has something to check it against.

```ts
import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'

const CartEvents = events({
  ADD: browserAllowed(v.object({ sku: v.string() })), // a schema checks the payload
  CLEAR: browserAllowed(), // no payload
  PRICED: serverOnly<{ total: number }>(), // only server code sends it
})
```

- The `serverOnly: [...]` list on a machine is removed. Mark each event in the map.
- `events.schemas` is removed from `stator.config.ts`.
- A handler for an event that is not declared is an error.
- A client `machine()` in an island is not affected.

## `subscribes` is a flow

A machine no longer has `subscribes`. What happens between machines is written as a [flow](/guides/flows/), in a `flows/` directory beside `machines/`.

```ts
// 3.x, in machines/orders.ts
subscribes: [{ from: CartMachine, event: 'orderPlaced', dispatch: 'ORDER_PLACED' }]
```

```ts
// 4.0, in flows/orders.ts
import { defineFlow, to } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'
import OrdersMachine from '../machines/orders.ts'

export const recordOrder = defineFlow({
  from: CartMachine,
  event: 'orderPlaced',
  send: (placed) => to(OrdersMachine, { type: 'ORDER_PLACED', ...placed }),
})
```

A machine that still declares `subscribes` throws where it is defined. Take the entry out, and write a flow from the machine that emits to the machine that subscribed.

Three things differ from a subscription.

- **A flow names its target.** A subscription to a session machine's fact used to reach a shared machine with a `sourceSessionId` added to the event. That field is gone. A flow reads `who.session`, which is a `SessionRef`, and passes it in the event when the target needs to know which session.
- **A collection subscription** is a flow whose `from` is the collection and whose `event` is `'changed'`.
- **`stator check` refuses** flows that set one another off without end, and an event a flow or an `after` timer sends to a shared machine that a browser could send too. Mark such events `serverOnly`.

## `reads` is `machines` or `peers`

| 3.x | 4.0 | Where |
| --- | --- | --- |
| `Stator.reads([...])` | `Stator.machines([...])` | a route's frontmatter |
| `reads: [...]` | `machines: [...]` | `defineRoute`, `defineApiRoute`, `defineDataRoute` |
| `reads: [...]` | `peers: [...]` | `defineMachine` |
| `helpers.reads`, `{ reads }` | `helpers.peers`, `{ peers }` | actions, guards and selectors |
| `defineApiRoute({ method: 'GET', … })` | `defineDataRoute({ … })` | a read-only data route |

Machines that read one another in a circle are refused where they are defined.

## `claims()` in a shared machine's guard

A shared machine belongs to no session, so `claims()` there is a type error. Read `sender()`, which says who sent the event and carries their claims.

```ts
MODERATE: {
  when: (_ctx, _ev, { sender }) => {
    const who = sender()
    return !who.system && who.claims?.role === 'moderator'
  },
}
```

`sender()` is `{ system: true }` for an event the server raised itself, and `{ system: false, claims }` for one a person sent.

A session machine's guard is unchanged.

## Sessions

**A session's id is no longer handed to app code.** `sid` and `revokeSession` are gone from route handlers and from `stator(c)`, `sessions.revoke` is gone from the app and from `boot.ts`, `rotateSession()` returns nothing, a presence entry has no `sessionId`, and `meta.session.id` in an effect and `session.id` in `seed` are gone too.

To end another session, have a machine announce a fact and end the sessions in a flow that hears it:

```ts
import { defineFlow, endSessions } from '@statorjs/stator/server'

export const cutOff = defineFlow({
  from: Accounts,
  event: 'SUSPENDED',
  send: (suspended) => endSessions({ staffId: suspended.staffId }),
})
```

Where you recorded a session id against an account, record a claim such as the account's id, or a `SessionRef`. Who may cause the fact is the machine's guard to say, and nothing else decides it.

**A session that gains claims is given a new id by the framework.** A sign-in route that called `rotateSession()` for that reason can drop the call.

**The framework expires sessions.** A session whose time runs out is deleted by the framework, and `Sessions` announces `ended` with the reason `expired`.

**A custom `Store` has four methods to provide:** `renameSession(from, to)`, `expiresAt(sessionId)`, `sessionIds()` and `sessionsDue(at, limit)`. An app whose store lacks one refuses to start and names it. A store also no longer drops a session at its time: it holds a due session until the framework deletes it. See [Persistence](/guides/persistence/). A custom `SharedStore` has three methods, `load(name)`, `save(name, snapshot)` and `delete(name)`. The first two were `loadAppMachine` and `saveAppMachine`, and `delete` is new.

## Templates

**`each` is for live lists, and its row is an entry.** A row has `key` and nothing else, and every field is read.

```astro
{each(read(cart, (c) => c.lines), (line) => (
  <li>
    <span read:text={line.name}></span>
    <button on:click={() => cart.send({ type: 'REMOVE', id: line.key })}>Remove</button>
  </li>
), { key: (l) => l.id })}
```

- Change `row.id` to `row.key`, and `{row.name}` to `{read(row, (r) => r.name)}` or `read:text={row.name}`.
- The key is a string. A list keyed by a number writes `Number(row.key)` where an event wants the number.
- A list of a machine's items needs a `key`.
- A plain array is rendered with `map`: `{tags.map((tag) => <li>{tag}</li>)}`.
- The callback's second argument is gone.
- A row needs an element of its own. A row whose root is a `when()`, `match()` or `each()` throws.
- A component that takes a row takes an `Entry<T>`, and one that is handed a read takes a `ReadResult<T>`. Both are read with `read`.
- A read renders inside a `<span data-slot>`, so a test that matches exact HTML, or CSS that counts children, may need a change.
- `read(value, selector)` for a plain value is gone. A read takes a machine, an entry, a collection or another read.

**A machine's value outside a `read` is an error.** `{cart.total}` rendered once and never updated. `stator check` now refuses it and names the machine. Write `{read(cart, (c) => c.total)}` or `read:text={cart.total}`. A name the frontmatter set from a machine is refused the same way: `const product = catalog.bySlug(slug)` followed by `{product.name}` becomes `const product = read(catalog, (c) => c.bySlug(slug))` and `read:text={product.name}`. This is usually the largest part of moving a page over. Where rendering once is what you mean, such as a field's starting value, say so with `once:value={todo.title}` or `once(todo, (t) => t.title)`.

**An island's template** refuses a member of the island's class outside a `read` or a handler.

**A `defer()`** cannot sit in an arm of a `when()` or `match()` that a read drives, or in a row of `each()`.

## Routes

- **A route's 404 is final.** It no longer falls through to a catch-all. A route that relied on that calls `Stator.response.pass()` in a page, or `pass()` in a data route.
- **Every file under `routes/` is a route.** A file that exports none stops the app at start. Name a helper that sits beside a route with a leading underscore: `_helper.ts`.
- **A file named for a status is that status's page.** `routes/403.stator` or `routes/500.stator` is shown for that status and is no longer a page at its own path.
- **`Stator.request` is typed.** `query` is a plain object, so `Stator.request.query.get('q')` is an error.
- **A machine's `send` outside a render throws.** Server code sends with `dispatch` in a command route, `app.dispatch` for a shared machine, or a flow.
- **A route's `dispatch` to a shared machine is asked `access`** for the visitor whose request it is, and answers `403` when the rule refuses. Pass `{ as: system }` for an event the app sends on its own authority, such as a webhook's.
- **A page that throws is shown `routes/500.stator`** when the app has one.
- **An attribute spread refuses** `srcdoc` and the runtime's own attributes.

Two helpers replace hand-written responses:

```astro
---
if (!post) return Stator.response.notFound()
if (!member) return Stator.response.redirect('/login', 303)
---
```

`redirect` takes a path on this site. A value from the request goes through `safeLocalPath` first, and an external URL needs `{ external: true }`.

## Smaller changes

- **A request body is limited to 1 MiB.** A route that takes more sets `maxBodyBytes`, and `requests.maxBodyBytes` in the config sets the project's own.
- **`zod` is no longer a dependency of the framework.** An app that imports it declares it.
- **A `Refusal` written by hand**, in a test fixture or a mocked response, needs a `source`.
- **A helpers object built by hand for a test** needs `peers`, and `app.close()` now cancels `after` timers.
- **Removed exports:** `ReadsMap` is `PeersMap`, and `itemBind` and `renderListBody` are gone from `@statorjs/stator/template`.
- **A library compiled before 4.0 is refused** until it is compiled again.
- **An instance of a machine with a key** is let go a minute after nobody needs it, when it has a `persist` or a `load` to come back from.

## What is new

Nothing here needs a change, and each is worth a look once the app is running.

- [Machines with a key](/guides/shared-machines/): an instance for each organization, document or place, with `load`, `persist` and `idle`.
- [Flows](/guides/flows/): rules between machines, with `Sessions` and collections as sources. `Sessions` says when a session [opens a live page and when it leaves](/guides/flows/#who-is-on-a-page), asleep or offline.
- `navigate` on a transition sends the page that asked somewhere when it commits.
- `final` states finish an instance of a machine with a key.
- `sender()` in actions and effects says who sent the event.
- [Say your claims type once](/guides/middleware/#saying-your-claims-type-once), and `sender()`, `who.claims()`, `request.claims()`, `setClaims` and `endSessions` are typed by it with no type written at the call.
- `read:` and `once:` write a read or a single render in place on an attribute.
- Status pages, `Stator.response.notFound()`, `redirect()` and `pass()`.
