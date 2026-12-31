---
title: "server"
description: "App assembly, machine and route definition, server-originated dispatch, and the persistence stores."
sidebar:
  order: 2
---

`@statorjs/stator/server` is the Node-side surface: everything that assembles, serves and persists an app.

## createApp

Most apps don't call this directly. The [`stator` CLI](/introduction/installation/#the-cli) (`stator dev`/`build`/`start`) is the entry point, and configuration lives in [`stator.config.ts`](/reference/config/). `createApp` sits under `stator start` and is exported for hand-wiring a custom production entry. Its config mirrors `stator.config.ts`.

```ts
function createApp(config: CreateAppConfig): Promise<StatorApp>

interface CreateAppConfig {
  root?: string                         // where .env is read and relative paths resolve; default process.cwd()
  machinesDir: string
  routesDir: string
  staticDir?: string
  secret?: string                       // signs the session cookie; falls back to STATOR_SECRET.
                                        // Required under NODE_ENV=production
  persistence?: {
    session?: Store                     // session persistence; default InMemoryStore
    shared?: SharedStore                // persistence for `persist: true` shared machines; default in-memory
  }
  sessions?: {
    ttlSeconds?: number                 // per-session TTL; default 86400 (24h)
    cookie?: { sameSite?: 'Lax' | 'Strict' }  // 'Strict' = allowlist-only CSRF posture
  }
  realtime?: { pingMs?: number }        // SSE heartbeat interval; default 25s
  dev?: { inspector?: boolean }         // serve + inject the wire inspector toolbar
  logging?: { level?: LogLevel }        // default warn in prod, info in dev; LOG_LEVEL wins
  events?: { gate?: 'enforce' | 'warn' | 'off'; maxBytes?: number }  // the /__events gate and body cap
  requests?: { maxBodyBytes?: number }  // largest body outside /__events; default 1048576
  caching?: false | { sMaxAge?: number; staleWhileRevalidate?: number }  // derived Cache-Control
  images?: { dir: string; … }           // the image endpoint, as in stator.config.ts
  host?: string                         // bind address (containers: '0.0.0.0')
  origin?: string                       // canonical URL; exposed via stator(c).origin
  trustedOrigins?: string[]             // cross-site WRITE allowlist (exact or *.wildcard)
  cors?: { origins?: string[]; credentials?: boolean }  // cross-origin READ policy
  headExtras?: (filePath: string) => string | Promise<string>
  buildId?: string                      // per-build id for the reload handshake
  machineHashes?: Record<string, string> // loadProductionHead(dist).machines
  offeredEvents?: Record<string, { types: string[]; open: string[] }>  // loadProductionHead(dist).events
  middlewareFile?: string               // path to the app's middleware.ts
  bootFile?: string                     // path to the app's boot.ts
}

interface StatorApp {
  listen(port: number): Promise<{ port: number }> // resolves with the port bound; listen(0) takes a free one
  close(): Promise<void>                // stop serving and free the port; the app can listen() again
  hono: Hono                            // break-glass: the raw Hono app
  fetch(request: Request): Response | Promise<Response>
  store: MachineStore
  presence: Presence                    // who has a live page open (see below)
  dispatch(machine: Machine | MachineAt, event: EventInputOf<typeof machine>, opts?: { as?: unknown }): Promise<SendResult<RefusalOf<typeof machine>>>
}
```

The production entry point. It discovers machines and routes from the given directories and [flows](#defineflow) from the `flows/` directory beside `machinesDir`, boots shared-lifecycle machines, and serves over Hono. Under `NODE_ENV=production` it throws when there is no `secret` and no `STATOR_SECRET`. Anywhere else it makes a secret for the process.

- **`fetch`** is the raw handler for tests.
- **`close()`** stops what `listen()` started: no new connections, the `boot.ts` teardown, live streams hung up, and in-flight requests given a bounded deadline. It resolves once the port is free. It does not exit the process, which `stator start` does on `SIGTERM` after the same steps.
- **`dispatch`** is [`app.dispatch`](#appdispatch), for server-originated events.
- **`store`** is what the standalone `dispatchShared` takes.

In production, pass [`loadProductionHead`](/reference/dev-and-build/#loadproductionhead)'s result into the config: `headExtras`, `buildId`, and `machines` as `machineHashes`. A machine missing from the supplied hashes is a boot error. Omit `machineHashes` and machines are hashed live at boot. The dev server serves the wire inspector toolbar by default. `dev: { inspector: true }` opts a production app in, for a demo site that wants the wire visible.

## defineMachine

Not exported here. A machine is defined with `defineMachine` from [`@statorjs/stator/machine`](/reference/machine/#definemachine), whether it runs on the server, in a client island, or both. This entry is server code and a browser bundle can't import it. The machine-side types (`MachineDef`, `DefineMachineConfig`, `ActionHelpers`, `Lifecycle`, `SelectorMap`, `CollectionKeys`) are also exported from here, for typing server code.

## defineRoute

```ts
function defineRoute(config: DefineRouteConfig): RouteDefinition

interface DefineRouteConfig {
  machines?: MachineDef[] | ((request: RouteRequest) => Array<MachineDef | MachineAt>)
  render: (ctx: RouteRenderContext, request: RouteRequest, machines: any[]) => HtmlFragment | undefined
  live?: boolean
}
```

Defines a GET page. `machines` declares the machines the page renders from.

`render` receives a context keyed by machine name, plus a reserved `response` object for response-level concerns: `status`, `headers`, a `cookies.set`/`cookies.delete` helper, and `pass()`, `notFound()` and `redirect(to, status)`, each of which stops the route (see [`Stator.response`](/reference/template/#statorresponse)). A `render` that returns nothing answers with an empty body under whatever status it set.

`request` wraps the underlying `Request` (`raw`) with parsed `params`, `query` and body helpers (`formData()`, `json()`, `text()`, `arrayBuffer()`). It also carries:

- `claims<T>()`, the session's claims.
- `canReach(machine)`, which says whether this visitor may reach a [shared machine](/guides/shared-machines/#asking-before-reading) and narrows its type so it can be read.
- `error`, in [`routes/500.stator`](/guides/routing/#a-page-for-any-other-status): what the page it stands in for threw.

In a `.stator` page it is `Stator.request`, typed as this same object.

`machines` is a list, or a function of the request for a machine with a key: `machines: (request) => [StaffMachine, OrgCustomers.at(request.params.org)]`. The function runs before `render` and only names instances. `render` is handed the route's machines in that order as its third argument, `render: (ctx, request, [staff, customers]) => …`, as well as by name on its context.

Set `live: true` and the rendered page opens an SSE channel that receives patches whenever any of the route's `machines` change, from any session and not only the viewer's own POSTs. Without it, the route works by request and response alone.

`RouteDefinition`, `RouteRequest`, `RouteRenderContext`, `RouteResponseContext`, and `RouteCookieOptions` are all exported.

## defineApiRoute

```ts
function defineApiRoute(config: DefineApiRouteConfig): ApiRouteDefinition

interface DefineApiRouteConfig {
  maxBodyBytes?: number   // largest request body, in bytes; overrides requests.maxBodyBytes
  body?: StandardSchemaV1 // checked before the handler runs; its output is request.body
  machines?: MachineDef[]
  handler: (request: CommandRequest<Body>, helpers: ApiRouteHelpers) => ApiRouteResult | Promise<ApiRouteResult>
}

// RouteRequest for a route with no body schema.
// RouteRequest & { readonly body: Body } for a route with one.
type CommandRequest<Body = undefined>
```

Defines a **command** route. The export name (`POST`/`PUT`/`PATCH`/`DELETE`) is the HTTP method. There is no `method` field, and `method: 'POST'` is a type error. The handler returns either a raw `Response` or an `ApiRouteEnvelope`, the same `{ patches?, directives?, refusal? }` wire envelope the client already knows how to apply.

`helpers.dispatch(machine, event)` sends an event to a machine addressed by its imported def, type-checked against that machine's event union.

- A session machine must be in the route's `machines` graph.
- A shared machine is reached too, and one instance of a machine with a key is `dispatch(Machine.at(key), event)`.
- The event is sent for the person whose request it is, so a shared machine's `access` rule is asked, and a dispatch it refuses answers the request `403`. A third argument `{ as: system }` or `{ as: claims }` [says otherwise](/reference/machine/#reading-who-sent-the-event), and `system` is not asked.
- It resolves `{ committed, refusal?, navigate? }`, with `refusal` present when the machine's guard refused with `refuse()` and `navigate` when the transition [named somewhere to go](/reference/machine/#sending-the-page-somewhere). The handler decides what either becomes.

A refusal the handler writes itself needs no `source` and goes out as `source: 'route'`. An envelope with a `refusal` is answered `422` with `{ patches, directives, committed: false, refusal }` to a caller that accepts JSON. That is the shape `/__events` refuses with, so a form posted with `data-stator-enhance` shows it. The refusal's `code` is typed by the machine's [`refusals`](/reference/machine/#refusing-with-a-reason) vocabulary, or `string` when it declares none.

`maxBodyBytes` caps this route's request body for its method, overriding `requests.maxBodyBytes` in [config](/reference/config/) up or down. `Infinity` accepts any size, and anything else that is not a positive number throws when the route is defined. A body over the limit is answered `413` whatever the handler does. A declared `Content-Length` over it is refused before the handler runs. A chunked body makes the handler's read (`request.formData()`, `json()`, `text()`, `arrayBuffer()`, or `request.raw`) reject with a `BodyTooLargeError` (`name: 'BodyTooLargeError'`, `limit: number`, exported from `@statorjs/stator/server`). The handler can let it throw. A data route has no `maxBodyBytes`, since a GET has no body.

`body` takes a Standard Schema. The request body is read as JSON or as a form and checked against it before the handler runs, and the handler reads the schema's output as `request.body`. A body that fails is answered `422` with `{ patches: [], directives: [], committed: false, refusal }`, where `refusal` is `{ code: 'invalid', source: 'schema', issues }`. A body that is JSON or a form and cannot be read is answered `400`, and any other content type is answered `415`. A `body` that is not a Standard Schema throws when the route is defined. See [checking the body](/guides/api-routes/#checking-the-body).

### formBody

```ts
function formBody<S extends StandardSchemaV1>(
  schema: S,
  fields: { [K in keyof Input<S>]?: FormField<NonNullable<Input<S>[K]>> },
): StandardSchemaV1<unknown, Output<S>>

function formNumber<T extends number = number>(): FormField<T>
function formBoolean<T extends boolean = boolean>(): FormField<T>
function formList<T extends string = string>(): FormField<T[]>
```

`formBody` returns a route `body` that reads the named fields of a posted form before `schema` checks the result. Its output is `schema`'s output.

- `formNumber()` turns a string that is a plain decimal number (an optional minus, digits, an optional fraction, an optional exponent) into that number, after trimming. An empty string becomes `undefined`. Any other string, or a result that is not finite, is left unchanged.
- `formBoolean()` turns a field that was not posted into `false`, the strings `false`, `0`, `off` and `no` into `false`, and `true`, `1`, `on` and `yes` into `true`, in any case and after trimming. Any other string is left unchanged.
- `formList()` turns a field that was not posted into `[]` and a single value into a list of one, and leaves a list as it is.

A value that is not a string is passed through by `formNumber()` and `formBoolean()`, so a JSON body with real numbers and booleans checks against the same route. A field that a reader leaves with no value is handed to the schema as `undefined`. A body that is not an object goes to the schema as it is. See [reading what a form posts](/guides/forms-and-inputs/#reading-what-a-form-posts).

Command helpers also carry the session's identity:

```ts
interface ApiRouteHelpers {
  dispatch(machine, event, opts?: { as?: unknown }): Promise<SendResult>
  claims<T = unknown>(): T | undefined   // this session's claims
  setClaims(claims: unknown): void       // replace them; saved when the request ends
  clearClaims(): void                    // drop them and keep the session
  rotateSession(opts?: { clear?: boolean }): void
  clearSession(): void                   // rotateSession({ clear: true })
  readonly cookies: CookieJar            // the app's own cookies, not the session cookie
}
```

**`rotateSession(opts?: { clear?: boolean })`** is the session-fixation defense for privilege changes. Call it on login: state moves to a fresh session id, and a captured old id becomes worthless. Call it on logout with `{ clear: true }`: the old session's state is deleted and the browser starts anonymous. It applies after the handler returns, so state persists under the new id and the response carries the new cookie. It returns nothing, and no handler is handed a session's id. A session that arrives with a cookie and gains claims is moved to a fresh id by the framework itself, whether or not `rotateSession()` is called, so a sign-in that forgets it is still safe. Claims that change later leave the id alone. A request that changes its session's claims is announced to flows as [`Sessions`](#sessions) `claimsChanged`. See the [authentication recipe](/recipes/authentication/).

**Claims are the server's record of who a session is.** Set them only from what the server checked itself, such as a password it verified or a token it issued, and never from a field the request carried.

```ts
type Directive =
  | { type: 'navigate'; to: string }
  | { type: 'reload' }
  | { type: 'push-url'; to: string }
  | { type: 'replace-url'; to: string }
  | { type: 'focus'; target: { kind: 'slot' | 'element'; id: string } }
  | { type: 'scroll'; target: { kind: 'slot' | 'element'; id: string }; behavior?: 'smooth' | 'auto' }
  | { type: 'event'; name: string; detail?: unknown }
```

Related exports: `ApiRouteDefinition`, `ApiRouteHelpers`, `DefineApiRouteConfig`, `CommandRequest`, `BodyTooLargeError`, `ApiRouteResult`, `ApiRouteEnvelope`, `HandlerRefusal`, `Directive`.

## defineDataRoute

```ts
function defineDataRoute(config: DefineDataRouteConfig): QueryRouteDefinition

interface DefineDataRouteConfig {
  machines?: MachineDef[] | ((request: RouteRequest) => Array<MachineDef | MachineAt>)
  handler: (request: RouteRequest, helpers: QueryRouteHelpers) => QueryRouteResult | Promise<QueryRouteResult>
  revision?: () => string | number | Promise<string | number>
}
```

Defines a read-only **data route**, exported as `GET`. Exported under any other name, discovery rejects it. There is no `method` field (the export is `GET`) and no `maxBodyBytes` (a GET has no body).

- **The handler** receives `helpers.machines` (read proxies keyed by machine name and typed off `machines`, the same shape a page render context uses) and no `dispatch`.
- **The return value** decides the response. A plain value is served as JSON. A string takes its `Content-Type` from the URL's extension. A raw `Response` passes through verbatim.
- **Caching.** Synthesized responses carry a strong `ETag` and answer `If-None-Match` with 304. `revision` is a cheap fingerprint of everything the body depends on. When it is set, the `ETag` derives from it and a matching `If-None-Match` is answered 304 without running the handler.
- **`helpers.pass()`** says the request is not this route's to answer. It stops the handler and the next route that matches the path is tried.
- **`machines`** takes the function form a page takes, for a machine with a key. A shared machine whose `access` rule reads the claims cannot be read until the handler has asked `request.canReach(machine)`, and reading one the visitor may not reach answers `403`.

See the [API routes guide](/guides/api-routes/#data-get-routes).

```ts title="routes/cart.json.ts"
import { defineDataRoute } from '@statorjs/stator/server'
import Cart from '../machines/cart.ts'

export const GET = defineDataRoute({
  machines: [Cart],
  handler: (_request, { machines }) => ({ items: machines.CartMachine.items }),
})
```

Related exports: `DefineDataRouteConfig`, `QueryRouteDefinition`, `QueryRouteHelpers`, `QueryRouteResult`.

## defineFlow

```ts
function defineFlow(config: {
  from: MachineDef | typeof Sessions | Collection
  event: string | string[]        // a fact `from` announces, or several handled alike.
                                  // For a collection it is 'changed'
  peers?: (who: Who) => Array<MachineDef | MachineAt>   // machines the flow reads
  when?: (fact, helpers: { peers; who: Who }) => unknown
  send: (fact, helpers: { peers; who: Who }, passed) => Sent
}): FlowDef

function to(target: MachineDef | MachineAt, event: EventInputOf<typeof target>): Delivery

type Sent = Delivery | SessionEnd | Array<Delivery | SessionEnd> | null | undefined

interface Who {
  claims<T = unknown>(): T | undefined    // the claims of the session behind the fact
  readonly key: Key                       // the key of the instance that announced it
  readonly session: SessionRef | undefined  // the session behind the fact, when there is one
}
```

A flow is one rule between machines: when `from` announces `event`, decide whether to act and say what to send. It is the only way one machine's event leads to another's. Each flow is a named export of a file in `flows/`, beside `machines/`, and the framework finds it there.

```ts title="flows/orders.ts"
import { defineFlow, to } from '@statorjs/stator/server'
import CartMachine from '../machines/cart.ts'
import InventoryMachine from '../machines/inventory.ts'

export const takeFromStock = defineFlow({
  from: CartMachine,
  event: 'orderPlaced',
  send: (placed) => to(InventoryMachine, { type: 'ORDER_PLACED', items: placed.items }),
})
```

- **`from` and `event`** name a fact a machine declares in its [`emits`](/reference/machine/#definemachine). The fact handed to `when` and `send` is what the emit's `payload` returned.
- **`send`** returns `to(Machine, event)`, `to(Machine.at(key), event)`, an [`endSession` or `endSessions`](#ending-another-session), a list of them, or nothing. Nothing is delivered to a machine the flow did not name. A machine a flow sends to is loaded first.
- **`to(SessionMachine, event)`** reaches the machine in the session the fact came from, and in no other. A fact with no session behind it cannot be sent to a session machine.
- **`when`** decides whether to act. Anything falsy refuses, and what it returns is handed to `send` as its third argument.
- **`peers`** names machines the flow reads, worked out from `who`. Each is loaded before `when` is asked, and one named with a key may be `undefined`.
- **`who`** is where the fact came from. `who.key` is the announcing instance's own key, so a flow that sends to `Other.at(who.key)` cannot be pointed at another key by anything a browser sent.
- **`when` and `send` are synchronous.** A flow holds nothing and awaits nothing. Work that waits belongs in an effect of the machine the flow sends to.
- **The event a flow delivers keeps the sender** of the event that caused the fact, so the receiving machine's guard reads the same [`sender()`](/reference/machine/#reading-who-sent-the-event).
- A chain of flows 16 deep is taken for a loop and stopped, with an error that names the chain. [`stator check`](/reference/cli/) refuses a loop it can read from the source.
- Flows run on the server only. An island that imports `defineFlow` is refused by the build.

**A flow decides nothing about who may act.** It acts on a fact a machine announced, so the guard belongs on the transition that emits the fact. An event a flow sends to a shared machine with an `access` rule must be marked [`serverOnly`](/reference/machine/#declaring-events), or a browser the rule lets in could send it directly and skip that guard. `stator check` refuses one that is not.

The [flows guide](/guides/flows/) has the whole picture. Related exports: `FlowDef`, `FlowPeer`, `Delivery`, `Who`, `CollectionFlowConfig`, `SessionEnd`, `SessionRef`, `ClaimsMatch`, `ClaimValue`.

### Sessions

```ts
const Sessions   // a source for defineFlow's `from`
// 'claimsChanged'  fact: {}
// 'ended'          fact: { reason: 'cleared' | 'ended' | 'expired' }
```

What the framework does to a session, for a flow to hear. It is not a machine: no page reads it and it takes no event.

- **`claimsChanged`** is announced when a request changes its session's claims, before the request is answered. `who.claims()` gives the new ones. A flow that hears it is how a sign-in route's `setClaims` reaches the session's machines.
- **`ended`** is announced when a session clears itself (`cleared`), a flow ends it (`ended`) or its time runs out (`expired`). The session's state is gone, so a session machine cannot be sent to. `who.session` still names it, for a shared machine that kept something under that reference.

```ts title="flows/office.ts"
import { defineFlow, Sessions, to } from '@statorjs/stator/server'
import StaffMachine, { type StaffClaims } from '../machines/staff.ts'

export const signedIn = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  when: (_changed, { who }) => who.claims<StaffClaims>(),
  send: (_changed, _helpers, me) => to(StaffMachine, { type: 'SIGNED_IN', ...me }),
})
```

### A collection as a source

```ts
defineFlow({
  from: collection,             // a keyed collection
  event: 'changed',
  send: (change: { changed: readonly string[]; removed: readonly string[]; status: boolean }) => Sent,
})
```

A [keyed collection](/reference/collection/) announces `changed` once per batch of writes, with `{ changed, removed, status }`: the keys written, the keys removed, and whether `ready` or `stale` changed. Nobody is behind that fact, so `who` names no session, the event is the system's, and it cannot be sent on to a session machine.

## app.dispatch

```ts
app.dispatch(machine: Machine | MachineAt, event: EventInputOf<typeof machine>, opts?: { as?: unknown }): Promise<SendResult<RefusalOf<typeof machine>>>
// The same call with the store named: dispatchShared(store, machine, event, opts?)
// SendResult<Code>: { committed: boolean; refusal?: Refusal<Code>; navigate?: string }

const system: unique symbol   // { as: system }: the app's own authority, in a route's dispatch
```

Server-originated dispatch to a **shared-lifecycle** machine. It is the entry point for webhooks, cron jobs and out-of-band work. There is no HTTP request and no session. It sends the event, persists any touched `persist: true` shared machines, and fans the change out to every live SSE connection whose route reads a touched machine. It is typed like client dispatch (imported def, checked event union).

- It returns `{ committed, refusal?, navigate? }`. A guard-dropped event commits nothing, which is how a webhook receiver tells a processed event from a dropped duplicate. `refusal` is present when the guard gave a reason with `refuse()`, and its `code` is typed by the machine's [`refusals`](/reference/machine/#refusing-with-a-reason) vocabulary (`string` when it declares none).
- One instance of a machine with a key is `app.dispatch(Machine.at(key), event)`, which starts the instance if nothing holds it. A key that does not fit the schema, or that `load` says names nothing, is refused with `code: 'invalid'`.
- The payload is checked against the event's schema, since a webhook body is outside data.
- It throws if the machine is session-lifecycle or unknown.

Prefer the bound method `app.dispatch(machine, event)`, on both `StatorApp` and [`DevApp`](/reference/dev-and-build/), over the standalone form. The standalone form needs the `store`, which the dev server doesn't expose. In dev the method also runs in the right module instance, so SSE fan-out reaches live connections.

To a guard that reads [`sender()`](/reference/machine/#reading-who-sent-the-event) the event is the system's, and the machine's `access` rule is not asked. `{ as: claims }` sends it for the person those claims describe, so the guard's rule for people applies. **Nothing checks an `app.dispatch` but the machine's own guards.** Code that calls it for something that arrived from outside verifies it first.

## Session stores

```ts
interface Store {
  get(sessionId: string, machineName: string): Promise<unknown | null>
  set(sessionId, machineName, snapshot, opts?: { ttlSeconds?: number }): Promise<void>
  has(sessionId: string, machineName: string): Promise<boolean>
  deleteSession(sessionId: string): Promise<void>
  renameSession(oldSessionId: string, newSessionId: string): Promise<void>
  expiresAt(sessionId: string): Promise<number | null>
  sessionIds(): AsyncIterable<string>
  sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>>
}
```

The persistence boundary for session-scoped machine state. TTL is **per-session, not per-entry**: any `set` refreshes the whole session's expiry, so an active checkout keeps the cart alive too. Every method is required. The app refuses to start on a store that lacks one, and names it.

- **`renameSession(from, to)`** moves everything stored for one session id to another. A session is moved when it gains claims and when a route rotates it.
- **`expiresAt(sessionId)`** answers when the session is due, in epoch milliseconds: `Infinity` for one held with no expiry, and `null` when the store holds nothing for it.
- **`sessionIds()`** gives the id of every session the store holds, a few at a time. It is how the framework finds the sessions a flow ended.
- **`sessionsDue(at, limit)`** answers the sessions due at or before `at`, soonest first, and no more than `limit`. The store keeps its sessions in the order they fall due, so this reads the front of that order.

A store does not drop a session at its time. It holds a due session, still readable, until the framework deletes it with `deleteSession`, which is what lets the framework announce [`Sessions`](#sessions) `ended` with the reason `expired`. A store may drop one on its own a day past due. See [persistence](/guides/persistence/#the-framework-expires-sessions). Implementations:

- **`InMemoryStore`** is the default. It is gone on restart, which is fine for dev.
- **`RedisStore`** keeps one Redis hash per session, machine names as fields, with a sorted set at `<prefix>-due` that keeps the order sessions fall due. It takes a `redis://`/`rediss://` URL or ioredis options, and exposes `close()` and the raw client.
- **`CachedStore`** is a write-through, read-cached decorator over any backing `Store`. It is a bounded LRU (`maxEntries`, default 10 000) with a memory TTL capped at the backing TTL (`memoryTtlSeconds`, default 300). Single-replica only. Options type: `CachedStoreOptions`.

```ts
function sessionStore(opts?: StoreFromEnvOptions): Store
function sharedStore(opts?: StoreFromEnvOptions): SharedStore

interface StoreFromEnvOptions {
  redisUrl?: string                    // typically process.env.REDIS_URL; empty selects in-memory
  cache?: CachedStoreOptions | true    // sessionStore only: wrap Redis in a CachedStore
  keyPrefix?: string
  envName?: string                     // named in the startup report; default 'REDIS_URL'
}
```

`sessionStore` and `sharedStore` pick a store from the environment: Redis when `redisUrl` is set, in-memory when it is not. Passing `redisUrl` with an empty value says the app wanted a durable store, so in production the startup report names the empty variable. See [choosing from the environment](/guides/persistence/#choosing-from-the-environment).

## Shared stores

```ts
interface SharedStore {
  loadAppMachine(name: string): Promise<unknown | null>
  saveAppMachine(name: string, snapshot: unknown): Promise<void>
  deleteAppMachine(name: string): Promise<void>   // an instance that reached a final state
}
```

The sibling boundary for **shared-lifecycle** machines that opt in with `persist: true`: one blob per machine, or per instance of a machine with a key, with no TTL and no session key. All three methods are required. `deleteAppMachine` forgets the snapshot of an instance that reached a [`final`](/reference/machine/#definemachine) state, and deleting one that is not saved is not an error. `InMemorySharedStore` is the default and is wiped on restart. `RedisSharedStore` makes shared state durable. Two replicas persisting the same shared machine will drift, so a single writer is assumed.

## Wire types

```ts
type Patch =
  | { target: SlotTarget; op: 'text' | 'html'; value: string }
  | { target: ElementTarget; op: 'attr'; name: string; value: string }
  | { target: SlotTarget; op: 'insert'; index: number; value: string }
  | { target: SlotTarget; op: 'remove'; index: number }
  | { target: SlotTarget; op: 'move'; from: number; to: number }

interface WireEnvelope { patches?: Patch[]; directives?: Directive[] }
```

The shapes that cross the server/client boundary, re-exported for API routes and custom tooling: `Patch`, `PatchTarget`, `SlotTarget`, `ElementTarget`, `WireEnvelope`. Slot targets address `data-slot` positions, and element targets address `data-stator-id` identities. The keyed-list ops (`insert`/`remove`/`move`) index element children sequentially: each op assumes the previous ops in the batch have been applied.

## Images

```ts
interface ImageTransformer {
  probe(bytes: Uint8Array): Promise<{ width: number | null; height: number | null }>
  transform(input: Uint8Array, opts: { width?: number; height?: number; format: 'jpeg' | 'png' | 'webp' | 'avif' }): Promise<Uint8Array>
}
function sharpTransformer(): ImageTransformer   // the default implementation
function probeImage(bytes: Uint8Array, transformer?: ImageTransformer): Promise<{ width: number | null; height: number | null }>
function servedWidth(widths: readonly number[], requested: number): number | null  // the allowlisted width that answers a requested one
```

The transformer seam behind the [image endpoint](/guides/styling-and-assets/#images). It is pure bytes in, bytes out, so the default can be swapped with `images.transformer` in config. The default is sharp, imported lazily, so an app without images never loads it. The framework owns everything around the adapter: path resolution, the variant disk cache and conditional GET.

`probeImage` is for upload handlers. Probe intrinsic dimensions **once at write time** and store them beside the file path. Renders are synchronous and never do image IO, which is why [`<Image>`](/reference/components/#image--picture) requires dimensions from data.

EXIF orientation is normalized on both sides of the seam. `probeImage` reports display dimensions for transposing orientations, and the default transformer bakes the rotation into every variant's pixels, so stored dimensions and served bytes agree.

## logger

```ts
const logger: Logger                       // pino
function scopedLogger(scope: string): Logger
function setLogLevel(level: string): void  // the root logger and every scoped child
```

The framework's pino logger, exported for application use. Output is pretty and colored in dev (when `pino-pretty` is installed) and JSON in production. The level defaults to `warn` from `createApp` and in production: errors and warnings only, with successful per-request and per-connection lines logged at `debug`. It defaults to `info` from the dev server. Precedence is `LOG_LEVEL` env > `stator.config.ts`'s `logging.level` > default. `scopedLogger('checkout')` returns a child tagged with a `scope` field for filtering.

## Middleware & security

See the [Middleware & security guide](/guides/middleware/) for the full picture.

```ts
function defineMiddleware(handlers: MiddlewareHandler[]): MiddlewareDefinition
function dangerouslyDefineMiddleware(handlers: MiddlewareHandler[]): MiddlewareDefinition
function crossSiteGuard(opts?: { trustedOrigins?: string[]; strict?: boolean }): MiddlewareHandler
function cors(opts?: CorsOptions): MiddlewareHandler
function securityHeaders(opts?: SecurityHeadersOptions): MiddlewareHandler
function stator(c: Context): StatorContext  // resolved config on the request context
```

- **`defineMiddleware`** is the app's `middleware.ts` default export. Framework security defaults run first, then these handlers, then the route.
- **`dangerouslyDefineMiddleware`** is the same without the security defaults. It is a greppable opt-out that skips only security, never framework plumbing.
- **`crossSiteGuard`** is the default cross-site (CSRF) write guard, exported so a `dangerously…` app can re-add it. It is on by default and reads `trustedOrigins` from the context.
- **`cors`** is the cross-origin read policy. `origins` defaults to `trustedOrigins`.
- **`securityHeaders`** adds opt-in baseline headers: nosniff always, frame and referrer by default, HSTS and CSP opt-in.
- **`stator(c)`** reads resolved config (`origin`, `trustedOrigins`, `cors`, `sameSite`) inside a middleware, and the session: `claims<T>()`, `setClaims(claims)`, `clearClaims()`, `rotateSession(opts?)`, `clearSession()` and `cookies`. It hands out no session id. Type: `StatorContext`.

```ts
function safeLocalPath(target: string | null | undefined, fallback?: LocalPath): LocalPath
type LocalPath = `/${string}`
```

**`safeLocalPath`** answers `target` when it is a path that stays on this site as a browser resolves it, and `fallback` (default `'/'`) when it is not. A value from a query string, a form field or a cookie is the visitor's to choose, so it goes through this before a redirect: `//host` and `/\host` both start with `/` and both leave the site. Its result is what [`Stator.response.redirect`](/reference/template/#statorresponse) takes.

## defineBoot

```ts
function defineBoot(run: (ctx: BootContext) => void | BootTeardown | Promise<void | BootTeardown>): BootDefinition

interface BootContext {
  dispatch(machine: Machine | MachineAt, event: EventInputOf<typeof machine>): Promise<SendResult<RefusalOf<typeof machine>>>
  readonly config: { origin?; trustedOrigins; sameSite; cors? }   // what stator(c) reads
  readonly presence: Presence
}

type BootTeardown = () => void | Promise<void>
```

The default export of `boot.ts` at the app root: code that runs once when the server starts serving. It is the home for a long-lived source, such as a poll or a subscription, that dispatches events into shared machines. `dispatch` is [`app.dispatch`](#appdispatch), so its events are the system's. Return a teardown and it runs on shutdown. Boot is handed no session and no store. See [Startup & background work](/recipes/startup-and-background-work/). Related exports: `BootContext`, `BootDefinition`, `BootFn`, `BootTeardown`.

## activeConnectionCount

```ts
function activeConnectionCount(): number
```

How many live pages currently hold an SSE channel to this process. It is a natural read for a dashboard machine.

## presence

```ts
interface Presence {
  sessions(filter?: { route?: string; params?: Record<string, string> }): Promise<PresenceEntry[]>
}

interface PresenceEntry {
  route: string // the route's pattern: '/r/:id'
  params: Record<string, string>
  connections: number
}
```

Which sessions have a live page open right now. `boot.ts` receives it on its context and a `StatorApp` carries it as `app.presence`. There is one entry per session, route and params: two tabs on the same page are one entry with `connections: 2`, and the query string is not part of the key. The list is read from the live connections on every call, so a closed connection is absent from the next read.

- Only `live: true` pages hold a connection, so only they are present. A hidden tab releases its connection after 30 seconds, so "connected" means the page is in front of someone, or was within about 30 seconds.
- An entry does not say which session it is for. Two sessions on the same page are two entries.
- It reads this process's connections only, like fan-out.

See [Startup & background work](/recipes/startup-and-background-work/#work-only-for-what-someone-is-watching-one-loop) for the poll that uses it.

## Ending another session

```ts title="flows/sessions.ts"
import { defineFlow, endSessions } from '@statorjs/stator/server'
import AuthMachine from '../machines/auth.ts'

interface Claims {
  userId: string
  role: string
}

export const signOutEverywhere = defineFlow({
  from: AuthMachine,
  event: 'signedOutEverywhere',
  send: (signedOut) => endSessions<Claims>({ userId: signedOut.userId }),
})
```

```ts
function endSession(session: SessionRef): SessionEnd
function endSessions<Claims>(match: { [field in keyof Claims]?: string | number | boolean }): SessionEnd
```

A session other than the one making the request is ended by a flow. `endSessions<Claims>({ … })` ends every session whose claims have the fields it names with the values it gives. `endSession(session)` ends one, named by its `SessionRef`.

A session named either way cannot be used from that moment. Those with a live page are ended at once, and a page is hung up before it is sent another update. The rest are ended as they are next used, or as the framework finds them in the store, which it does in the background a batch at a time. It waits longer between batches while the server is busy, up to a limit, so requests come first and the search still finishes.

Everything stored for the session is deleted, its machines' state and its claims, and its live pages are disconnected. The browser's next request is an anonymous visitor's. When that request is what finds the session ended, the browser is given a new id with the response. When the search found it first, the browser keeps its cookie, which names a session with nothing behind it. The session source announces `ended` for each one.

- It is for ending a session from outside it: a "sign out everywhere" button, an account that was disabled, a credential that leaked. A session ends itself with `clearSession()`, which also gives the browser a new cookie.
- `endSession` and `endSessions` take effect only as something a flow's `send` returns. Called anywhere else it does nothing. A session is ended because a machine announced a fact, so who may cause that is the machine's guard to say. **Write that guard.** Nothing else decides who may sign someone else out.
- A machine that ends one session should name a reference it already holds. A reference taken from an event is whatever a browser sent.
- No route, middleware or `boot.ts` is handed a session's id. It is the session's credential and stays inside the framework.
- A field is matched as it stands. `'7'` is not `7`, and a session whose claims lack the field is not matched. A value is a string, a number or a boolean, and the claims type you name is what it is checked against. A match with no fields, or with a value that is absent, throws where it is written and ends nothing.
- `endSessions(…)` covers the sessions whose claims were written before it was returned. A person who signs in again afterwards keeps the new session.
- `ended` is announced for each session as it is found, so the announcements for a large group arrive over a short while and not together.
- What is still to be ended is saved with the shared machines, and the search is taken up again when the server starts.
- A session the search has not reached yet is still refused, and deleted, when it is next used.
- A request already being handled for the session finishes with the claims it started with. A timer or an effect of its machines that settles afterwards is dropped.
- It closes this process's connections only, like fan-out.

## Runtime subpath

`@statorjs/stator/server/runtime` carries the plumbing the framework itself runs on. It is exported because compiled `.stator` output, the dev server and the build import it across the package boundary, not because your app should need it. It is the Toolchain tier of the [stability policy](/reference/overview/#stability-policy): these may change in a minor, and the import path says so. They are reachable only here, and `/server` carries the Stable surface alone.

- `MachineStore`: the machine registry + actor manager behind `StatorApp.store`.
- `findPollLoops` (+ `PollLoopFinding`): the dev-plane lint that detects self-rescheduling poll loops on session machines. The dev server runs it at boot and logs findings.
- `discoverMachines` / `discoverRoutes` / `discoverMiddleware` / `discoverBoot` (+ `DiscoveryResult`, `DiscoveredRoute`): filesystem discovery `createApp` runs.
- `buildHonoApp` (+ `HttpConfig`): assembles the Hono app from routes and a store.
- `renderRoute` (+ `RenderResult`) / `runQueryRoute`: render one page route, or run one data route, for one session.
- `recompute`: re-evaluates bindings after a dispatch and emits wire patches.
- `withDispatchContext` / `getDispatchContext` / `recordTouch` (+ `DispatchContext`): the ambient context a dispatch runs under.
- `scheduleSessionEffects` / `wireAppEffects` / `runBoot`: host-side effect and boot scheduling.
- `createInstanceProxy` / `defForProxy` (+ `InstanceHandle`): the machine instance proxies `read()` resolves against.
- Render context: `createRenderState`, `runInRender`, `getCurrentRenderState`, `requireCurrentRenderState`, `registerBinding`, `unregisterBindingsForScope`, `allocElementId`, `allocSlotId`, `pushListScope`, `popListScope`, `createEventDescriptor`, `isEventDescriptor` (+ `Binding`, `BindingKind`, `ElementId`, `EventDescriptor`, `MachineName`, `RenderState`, `SessionId`, `SlotId`): slot/binding bookkeeping during render.
- Sessions: `getOrCreateSessionId`, `SESSION_COOKIE`, `setSessionSameSite`, `SessionRuntime`.
- SSE registry: `registerConnection`, `unregisterConnection`, `fanOut` (+ `Connection`).
- Machine code hashing: `codeHashOf`, `codeInputsOf`.
- Dev inspector: `buildInspectPayload` (+ `InspectPayload`, `InspectRoute`, `InspectRouteMethod`).
- Images: `resolveImagesConfig` (+ `ResolvedImagesConfig`), `DEFAULT_IMAGE_WIDTHS`.
- Brand guards: `isStatorMachine`, `isStatorRoute`, `isStatorApiRoute`, `isStatorQueryRoute`, `isMiddlewareDefinition`, `isBootDefinition`.
