---
title: "server"
description: "App assembly, machine and route definition, server-originated dispatch, and the persistence stores."
sidebar:
  order: 2
---

`@statorjs/stator/server` is the Node-side surface: everything that assembles, serves, and persists an app.

## createApp

Most apps don't call this directly — the [`stator` CLI](/introduction/installation/#the-cli) (`stator dev`/`build`/`start`) is the entry point, and configuration lives in [`stator.config.ts`](/reference/config/). `createApp` underlies `stator start` and is exported for hand-wiring a custom production entry. Its config mirrors `stator.config.ts`. The flat keys of 2.x (`store`, `sharedStore`, `sessionTtlSeconds`, `ssePingMs`, `inspector`) were removed in 3.0; passing one throws with its nested home.

```ts
function createApp(config: CreateAppConfig): Promise<StatorApp>

interface CreateAppConfig {
  root?: string                         // where .env is read and relative paths resolve; default process.cwd()
  machinesDir: string
  routesDir: string
  staticDir?: string
  persistence?: {
    session?: Store          // session persistence; default InMemoryStore
    app?: SharedStore           // persistence for `persist: true` shared machines; default in-memory
  }
  sessions?: {
    ttlSeconds?: number                 // per-session TTL; default 86400 (24h)
    cookie?: { sameSite?: 'Lax' | 'Strict' }  // 'Strict' = allowlist-only CSRF posture
  }
  realtime?: { pingMs?: number }        // SSE heartbeat interval; default 25s
  dev?: { inspector?: boolean }         // serve + inject the wire inspector toolbar
  logging?: { level?: LogLevel }        // default warn in prod, info in dev; LOG_LEVEL wins
  host?: string                         // bind address (containers: '0.0.0.0')
  origin?: string                       // canonical URL; exposed via stator(c).origin
  trustedOrigins?: string[]             // cross-site WRITE allowlist (exact or *.wildcard)
  cors?: { origins?: string[]; credentials?: boolean }  // cross-origin READ policy
  headExtras?: (filePath: string) => string | Promise<string>
  buildId?: string                      // per-build id for the reload handshake
  machineHashes?: Record<string, string> // loadProductionHead(dist).machines
  middlewareFile?: string               // path to the app's middleware.ts
}

interface StatorApp {
  listen(port: number): Promise<{ port: number }> // resolves with the port bound; listen(0) takes a free one
  close(): Promise<void>                // stop serving and free the port; the app can listen() again
  hono: Hono                            // break-glass: the raw Hono app
  fetch(request: Request): Response | Promise<Response>
  store: MachineStore
  dispatch(machine: MachineDef, event: EventOf<typeof machine>, opts?: { as?: unknown }): Promise<SendResult<RefusalOf<typeof machine>>>
}
```

The production entry point. Discovers machines and routes from the given directories, boots shared-lifecycle machines, wires cross-machine effects, and serves over Hono. `fetch` is the raw handler for tests. `close()` stops what `listen()` started: no new connections, the `boot.ts` teardown, live streams hung up, in-flight requests given a bounded deadline, and it resolves once the port is free. It does not exit the process, which `stator start` does on `SIGTERM` after the same steps. `store` is what you hand to [`app.dispatch`](#appdispatch) for server-originated events. In production, pass [`loadProductionHead`](/reference/dev-and-build/#loadproductionhead)'s result into the config (`headExtras`, `buildId`, and `machines` as `machineHashes` — a machine missing from the supplied hashes is a boot error; omit `machineHashes` and machines are hashed live at boot). The dev server serves the wire inspector toolbar by default; `dev: { inspector: true }` opts a production app in (demo sites want the wire visible).

## defineMachine

Not exported here. A machine is defined with `defineMachine` from [`@statorjs/stator/machine`](/reference/machine/#definemachine), whether it runs on the server, in a client island, or both; this entry is server code and a browser bundle can't import it. The machine-side types (`MachineDef`, `DefineMachineConfig`, `ActionHelpers`, `Lifecycle`, `SelectorMap`, `SubscribeEntry`, `SubscribeEvent`) are still exported from here for typing server code.

## defineRoute

```ts
function defineRoute(config: DefineRouteConfig): RouteDefinition

interface DefineRouteConfig {
  machines?: MachineDef[]   // 3.1+
  reads?: MachineDef[]      // deprecated: the old name of machines, removed in 4.0
  render: (ctx: RouteRenderContext, request: RouteRequest) => HtmlFragment
  live?: boolean
}
```

Defines a GET page. `machines` declares the machines the page renders from; `render` receives a context keyed by machine name plus a reserved `response` object (`status`, `headers`, and a `cookies.set`/`cookies.delete` helper) for response-level concerns. `request` wraps the underlying `Request` (`raw`) with parsed `params`, `query`, and body helpers (`formData()`, `json()`, `text()`, `arrayBuffer()`). It also carries `claims<T>()`, the session's claims, and `canReach(machine)`, which says whether this visitor may reach a [shared machine](/guides/shared-machines/#asking-before-reading) and narrows its type so it can be read. In [`routes/500.stator`](/guides/routing/#a-page-for-any-other-status) it carries `error`, what the page it stands in for threw. In a `.stator` page it is `Stator.request`, typed as this same object.

`machines` is a list, or a function of the request for a machine with a key: `machines: (request) => [StaffMachine, OrgCustomers.at(request.params.org)]`. The function runs before `render` and only names instances. `render` is handed the route's machines in that order as its third argument, `render: (ctx, request, [staff, customers]) => …`, as well as by name on its context.

Set `live: true` and the rendered page opens an SSE channel that receives patches whenever any of the route's `machines` change — from any session, not just the viewer's own POSTs. Without it, the route operates purely on request/response.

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

Defines a **command** route. The export name (`POST`/`PUT`/`PATCH`/`DELETE`) is the HTTP method; there is no `method` field, and `method: 'POST'` is a type error. The handler returns either a raw `Response` or an `ApiRouteEnvelope` (the same `{ patches?, directives?, refusal? }` wire envelope the client already knows how to apply), and `helpers.dispatch(machine, event)` sends an event to a machine addressed by its imported def — type-checked against that machine's event union, session-lifecycle only, and the machine must be in the route's `machines` graph. The event is sent for the person whose request it is, and a third argument `{ as: system }` or `{ as: claims }` [says otherwise](/reference/machine/#reading-who-sent-the-event). It resolves `{ committed, refusal? }`, with `refusal` present when the machine's guard refused with `refuse()`; the handler decides what the reason becomes. An envelope with a `refusal` is answered `422` with `{ patches, directives, committed: false, refusal }` to a caller that accepts JSON, the shape `/__events` refuses with, so a form posted with `data-stator-enhance` shows it. The refusal's `code` is typed by the machine's [`refusals`](/reference/machine/#refusing-with-a-reason) vocabulary, `string` when it declares none.

`maxBodyBytes` caps this route's request body for its method, overriding `requests.maxBodyBytes` in [config](/reference/config/) up or down; `Infinity` accepts any size, and anything else that is not a positive number throws when the route is defined. A body over the limit is answered `413` whatever the handler does: a declared `Content-Length` over it is refused before the handler runs, and a chunked body makes the handler's read (`request.formData()`, `json()`, `text()`, `arrayBuffer()`, or `request.raw`) reject with a **`BodyTooLargeError`** (`name: 'BodyTooLargeError'`, `limit: number`, exported from `@statorjs/stator/server`). The handler can let it throw. A data route has no `maxBodyBytes`: a GET has no body.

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

Command helpers also carry **`rotateSession(opts?: { clear?: boolean })`** — the session-fixation defense for privilege changes. Call it on login (state moves to a fresh session id; a captured old id becomes worthless) and on logout with `{ clear: true }` (the old session's state is deleted and the browser starts anonymous). It applies after the handler returns: state persists under the new id and the response carries the new cookie. Requires a store with `renameSession` — all built-in stores have it. A session that arrives with a cookie and gains claims is moved to a fresh id by the framework itself, whether or not `rotateSession()` is called, so a sign-in that forgets it is still safe. Claims that change later leave the id alone. See the [authentication recipe](/recipes/authentication/).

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

Related exports: `ApiRouteDefinition`, `ApiRouteHelpers`, `BodyTooLargeError`, `ApiRouteResult`, `ApiRouteEnvelope`, `DefineQueryRouteConfig`, `Directive`.

## defineDataRoute

```ts
function defineDataRoute(config: DefineDataRouteConfig): QueryRouteDefinition

interface DefineDataRouteConfig {
  machines?: MachineDef[]   // 3.1+
  reads?: MachineDef[]      // deprecated: the old name of machines, removed in 4.0
  handler: (request: RouteRequest, helpers: QueryRouteHelpers) => QueryRouteResult | Promise<QueryRouteResult>
  revision?: () => string | number | Promise<string | number>
}
```

Defines a read-only **data route**, exported as `GET`. The handler receives `helpers.machines` (read proxies keyed by machine name and typed off `machines`, the same shape a page render context uses) and no `dispatch`. A plain return value is served as JSON; a string takes its `Content-Type` from the URL's extension; a raw `Response` passes through verbatim. Synthesized responses carry a strong `ETag` and answer `If-None-Match` with 304. `revision` is a cheap fingerprint of everything the body depends on: when set, the `ETag` derives from it and a matching `If-None-Match` is answered 304 without running the handler. There is no `method` field (the export is `GET`) and no `maxBodyBytes` (a GET has no body). Exported under any other name, discovery rejects it. See the [API routes guide](/guides/api-routes/#data-get-routes). `helpers.pass()` says the request is not this route's to answer: it stops the handler and the next route that matches the path is tried.

```ts title="routes/cart.json.ts"
import { defineDataRoute } from '@statorjs/stator/server'
import Cart from '../machines/cart.ts'

export const GET = defineDataRoute({
  machines: [Cart],
  handler: (_request, { machines }) => ({ items: machines.CartMachine.items }),
})
```

Related exports: `QueryRouteDefinition`, `QueryRouteHelpers`, `QueryRouteResult`.

## app.dispatch

```ts
function dispatchShared(store: MachineStore, machine: MachineDef, event: EventOf<typeof machine>, opts?: { as?: unknown }): Promise<SendResult<RefusalOf<typeof machine>>>
// SendResult<Code>: { committed: boolean; refusal?: { code: Code; message?: string; issues?: RefusalIssue[] } }
```

Server-originated dispatch to a **shared-lifecycle** machine — the entry point for webhooks, cron jobs, and out-of-band work. No HTTP request, no session: it sends the event, persists any touched `persist: true` shared machines, and fans the change out to every live SSE connection whose route reads a touched machine. Typed like client dispatch (imported def, checked event union). Returns `{ committed, refusal? }` — a guard-dropped event commits nothing, which is how a webhook receiver tells a processed event from a dropped duplicate, and `refusal` is present when the guard gave a reason with `refuse()`. Its `code` is typed by the machine's [`refusals`](/reference/machine/#refusing-with-a-reason) vocabulary (`string` when it declares none). Throws if the machine is session-lifecycle or unknown.

Prefer the bound method `app.dispatch(machine, event)` — on both `StatorApp` and [`DevApp`](/reference/dev-and-build/) — over the standalone form: the standalone form needs the `store`, which the dev server doesn't expose (and in dev the method also runs in the right module instance, so SSE fan-out reaches live connections).

To a guard that reads [`sender()`](/reference/machine/#reading-who-sent-the-event) the event is the system's. `{ as: claims }` sends it for the person those claims describe, so the guard's rule for people applies.

## Session stores

```ts
interface Store {
  get(sessionId: string, machineName: string): Promise<unknown | null>
  set(sessionId, machineName, snapshot, opts?: { ttlSeconds?: number }): Promise<void>
  has(sessionId: string, machineName: string): Promise<boolean>
  deleteSession(sessionId: string): Promise<void>
  renameSession?(oldSessionId: string, newSessionId: string): Promise<void>
  expiresAt?(sessionId: string): Promise<number | null>
  sessionIds?(): AsyncIterable<string>
}
```

The persistence boundary for session-scoped machine state. TTL is **per-session, not per-entry**: any `set` refreshes the whole session's expiry, so an active checkout keeps the cart alive too. `renameSession` is optional on custom adapters, but `rotateSession` throws without it (and `CachedStore` requires it on its backing store to expose it). `expiresAt` is optional too: it answers when a session's data expires in epoch milliseconds, `Infinity` for no expiry and `null` for a session the store holds nothing for, and a live connection reads it to close when its session expires. Implementations:

- **`InMemoryStore`** — the default. Lazy expiry, gone on restart. Fine for dev.
- **`RedisStore`** — one Redis hash per session, machine names as fields; `HSET` + `EXPIRE` pipelined so the session TTL refreshes atomically. Takes a `redis://`/`rediss://` URL or ioredis options. Exposes `close()` and the raw client.
- **`CachedStore`** — a write-through, read-cached decorator over any backing `Store`. Bounded LRU (`maxEntries`, default 10 000) with a memory TTL capped at the backing TTL (`memoryTtlSeconds`, default 300). Single-replica only. Options type: `CachedStoreOptions`.

## App stores

```ts
interface SharedStore {
  loadAppMachine(name: string): Promise<unknown | null>
  saveAppMachine(name: string, snapshot: unknown): Promise<void>
  deleteAppMachine(name: string): Promise<void>   // an instance that reached a final state
}
```

The sibling boundary for **shared-lifecycle** machines that opt in with `persist: true`: one blob per machine name, no TTL, no session key. `InMemorySharedStore` is the restart-wipe default; `RedisSharedStore` makes app state durable. Two replicas persisting the same shared machine will drift — single-writer is assumed.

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

The shapes that cross the server/client boundary, re-exported for API routes and custom tooling: `Patch`, `PatchTarget`, `SlotTarget`, `ElementTarget`, `WireEnvelope`. Slot targets address `data-slot` positions; element targets address `data-stator-id` identities. The keyed-list ops (`insert`/`remove`/`move`) index element children sequentially — each op assumes the previous ops in the batch have been applied.

## Images

```ts
interface ImageTransformer {
  probe(bytes: Uint8Array): Promise<{ width: number | null; height: number | null }>
  transform(input: Uint8Array, opts: { width?: number; height?: number; format: 'jpeg' | 'png' | 'webp' | 'avif' }): Promise<Uint8Array>
}
function sharpTransformer(): ImageTransformer   // the default implementation
function probeImage(bytes: Uint8Array, transformer?: ImageTransformer): Promise<{ width: number | null; height: number | null }>
```

The transformer seam behind the [image endpoint](/guides/styling-and-assets/#images): pure bytes-in/bytes-out, so the default (sharp, lazy-imported — image-free apps never load it) can be swapped via `images.transformer` in config. The framework owns everything around the adapter — path resolution, the variant disk cache, conditional GET. `probeImage` is for upload handlers: probe intrinsic dimensions **once at write time** and store them beside the file path; renders are synchronous and never do image IO, which is why [`<Image>`](/reference/components/#image--picture) requires dimensions from data. EXIF orientation is normalized on both sides of the seam: `probeImage` reports *display* dimensions for transposing orientations, and the default transformer bakes the rotation into every variant's pixels — stored dims and served bytes agree by construction.

## logger

```ts
const logger: Logger                       // pino
function scopedLogger(scope: string): Logger
```

The framework's pino logger, exported for application use. Pretty colored output in dev (when `pino-pretty` is installed), JSON in production. Level defaults to `warn` from `createApp`/production (errors and warnings only — successful per-request and per-connection lines log at `debug`) and `info` from the dev server; precedence is `LOG_LEVEL` env > `stator.config.ts`'s `logging.level` > default. `scopedLogger('checkout')` returns a child tagged with a `scope` field for filtering.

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

- **`defineMiddleware`** — the app's `middleware.ts` default export. Framework security defaults run first, then these handlers, then the route.
- **`dangerouslyDefineMiddleware`** — the same, without the security defaults (a greppable opt-out; skips only security, never framework plumbing).
- **`crossSiteGuard`** — the default cross-site (CSRF) write guard, exported so a `dangerously…` app can re-add it. On by default; reads `trustedOrigins` from the context.
- **`cors`** — cross-origin *read* policy. `origins` defaults to `trustedOrigins`.
- **`securityHeaders`** — opt-in baseline headers (nosniff always; frame/referrer by default; HSTS/CSP opt-in).
- **`stator(c)`** — read resolved config (`origin`, `trustedOrigins`, `cors`, `sameSite`) inside a middleware.

## activeConnectionCount

```ts
function activeConnectionCount(): number
```

How many live pages currently hold an SSE channel to this process. A dashboard machine's natural read — the desksmith admin page shows it beside the cart totals.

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

Which sessions have a live page open right now. `boot.ts` receives it on its context and a `StatorApp` carries it as `app.presence`. There is one entry per session, route and params: two tabs on the same page are one entry with `connections: 2`, and the query string is not part of the key. The list is read from the live connections on every call, so a closed connection is simply absent from the next read.

- Only `live: true` pages hold a connection, so only they are present. A hidden tab releases its connection after 30 seconds, so "connected" means the page is in front of someone, or was within about 30 seconds.
- An entry does not say which session it is for. Two sessions on the same page are two entries.
- It reads this process's connections only, like fan-out.

See [Startup & background work](/recipes/startup-and-background-work/#work-only-for-what-someone-is-watching) for the poll that uses it.

## Ending another session

```ts
import { defineFlow, endSessions } from '@statorjs/stator/server'

// flows/accounts.ts
export const cutOff = defineFlow({
  from: Accounts,
  event: 'SUSPENDED',
  send: (suspended) => endSessions<Staff>({ staffId: suspended.staffId }),
})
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
- A custom store lists its sessions with `sessionIds()`, an async iterable of ids that the framework walks a few at a time. A store without it cannot be searched. Each session named is still refused and deleted when it is next used, and one that is never used again expires as usual.
- A request already being handled for the session finishes with the claims it started with. A timer or an effect of its machines that settles afterwards is dropped.
- It closes this process's connections only, like fan-out.

## Runtime subpath

`@statorjs/stator/server/runtime` carries the plumbing the framework itself runs on — exported because compiled `.stator` output, the dev server and the build import it across the package boundary, not because your app should need it. It is the **Toolchain** tier of the [stability policy](/reference/overview/#stability-policy): these may change in a minor, and the import path says so. Since 3.0 they are reachable only here; `/server` carries the Stable surface alone.

- `MachineStore` — the machine registry + actor manager behind `StatorApp.store`.
- `findPollLoops` (+ `PollLoopFinding`) — the dev-plane lint that detects self-rescheduling poll loops on session machines; the dev server runs it at boot and logs findings.
- `discoverMachines` / `discoverRoutes` / `discoverMiddleware` / `discoverBoot` (+ `DiscoveryResult`, `DiscoveredRoute`) — filesystem discovery `createApp` runs.
- `buildHonoApp` (+ `HttpConfig`) — assembles the Hono app from routes and a store.
- `renderRoute` (+ `RenderResult`) / `runQueryRoute` — render one page route, or run one data route, for one session.
- `recompute` — re-evaluates bindings after a dispatch and emits wire patches.
- `withDispatchContext` / `getDispatchContext` / `recordTouch` (+ `DispatchContext`) — the ambient context a dispatch runs under.
- `scheduleSessionEffects` / `wireAppEffects` / `runBoot` — host-side effect and boot scheduling.
- `createInstanceProxy` / `defForProxy` (+ `InstanceHandle`) — the machine instance proxies `read()` resolves against.
- Render context: `createRenderState`, `runInRender`, `getCurrentRenderState`, `requireCurrentRenderState`, `registerBinding`, `unregisterBindingsForScope`, `allocElementId`, `allocSlotId`, `pushListScope`, `popListScope`, `createEventDescriptor`, `isEventDescriptor` (+ `Binding`, `BindingKind`, `ElementId`, `EventDescriptor`, `MachineName`, `RenderState`, `SessionId`, `SlotId`) — slot/binding bookkeeping during render.
- Sessions: `getOrCreateSessionId`, `SESSION_COOKIE`, `setSessionSameSite`, `SessionRuntime`.
- SSE registry: `registerConnection`, `unregisterConnection`, `fanOut` (+ `Connection`).
- Machine code hashing: `codeHashOf`, `codeInputsOf`; the dev inspector's `buildInspectPayload` (+ `InspectPayload`, `InspectRoute`, `InspectRouteMethod`); images: `resolveImagesConfig` (+ `ResolvedImagesConfig`), `DEFAULT_IMAGE_WIDTHS`.
- Brand guards: `isStatorMachine`, `isStatorRoute`, `isStatorApiRoute`, `isStatorQueryRoute`, `isMiddlewareDefinition`, `isBootDefinition`.
